import { builtinModules } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { resolve, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { parse } from "vue/compiler-sfc";
import { baseParse } from "@vue/compiler-dom";

const builtins = new Set(
  builtinModules.map((name) => name.replace(/^node:/, "")),
);
const primitiveOwners = {
  UInput: "AppInput.vue",
  USelect: "AppSelectMenu.vue",
  USelectMenu: "AppSelectMenu.vue",
  UTable: "AppDataTable.vue",
  UModal: "AppModal.vue",
};

// Parse syntax, not import-shaped strings or commented examples. Each diagnostic
// has a stable rule ID so fixtures and review reports use the same vocabulary.
export function inspectSource(file, source) {
  const issues = [];
  const report = (rule, detail) => issues.push({ file, rule, detail });
  const app = file.startsWith("app/");
  const shared = file.startsWith("shared/");
  const server = file.startsWith("server/");
  function dependency(specifier) {
    const node = specifier.startsWith("node:") || builtins.has(specifier);
    let target;
    if (specifier.startsWith("."))
      target = relative("/", resolve("/", dirname(file), specifier));
    else if (/^(~\/|@\/)/.test(specifier)) target = `app/${specifier.slice(2)}`;
    else if (/^(~~\/|@@\/)/.test(specifier)) target = specifier.slice(3);
    else if (specifier.startsWith("#shared/"))
      target = `shared/${specifier.slice(8)}`;
    else if (specifier.startsWith("#server/"))
      target = `server/${specifier.slice(8)}`;
    const packageName = specifier.startsWith("@")
      ? specifier.split("/").slice(0, 2).join("/")
      : specifier.split("/")[0];
    if (
      shared &&
      (node || (target ? !target.startsWith("shared/") : packageName !== "zod"))
    )
      report("shared-boundary", specifier);
    if (
      app &&
      (node ||
        target?.startsWith("server/") ||
        ["pg", "h3", "nitropack", "better-auth"].includes(packageName))
    )
      report("browser-boundary", specifier);
    if (
      server &&
      (target?.startsWith("app/") || ["vue", "@nuxt/ui"].includes(packageName))
    )
      report("server-boundary", specifier);
  }
  const bindings = new Map();
  const emptyString = (node) =>
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
    node.text === "";
  const propName = (name) =>
    ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null;
  function collectBindings(content) {
    const ast = ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    for (const stmt of ast.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
      for (const decl of stmt.declarationList.declarations)
        if (ts.isIdentifier(decl.name) && decl.initializer)
          bindings.set(decl.name.text, decl.initializer.getText(ast));
    }
  }
  function inspectSelectItems(expr, valueKey, resolving = new Set()) {
    const ast = ts.createSourceFile(
      file + ".select.ts",
      `const __items = (${expr});`,
      ts.ScriptTarget.Latest,
      true,
    );
    const checkElement = (el) => {
      if (ts.isParenthesizedExpression(el)) return checkElement(el.expression);
      if (ts.isConditionalExpression(el)) {
        checkElement(el.whenTrue);
        checkElement(el.whenFalse);
        return;
      }
      if (emptyString(el)) {
        report("select-empty-item-value", `Empty ${valueKey} in select items`);
        return;
      }
      if (!ts.isObjectLiteralExpression(el)) return;
      let isMeta = false;
      let hasEmptyValue = false;
      for (const prop of el.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = propName(prop.name);
        if (
          name === "type" &&
          (ts.isStringLiteral(prop.initializer) ||
            ts.isNoSubstitutionTemplateLiteral(prop.initializer)) &&
          ["label", "separator"].includes(prop.initializer.text)
        )
          isMeta = true;
        if (name === valueKey && emptyString(prop.initializer))
          hasEmptyValue = true;
      }
      if (!isMeta && hasEmptyValue)
        report("select-empty-item-value", `Empty ${valueKey} in select items`);
    };
    const visit = (node) => {
      if (
        ts.isIdentifier(node) &&
        bindings.has(node.text) &&
        !resolving.has(node.text)
      ) {
        resolving.add(node.text);
        inspectSelectItems(bindings.get(node.text), valueKey, resolving);
        resolving.delete(node.text);
      }
      if (ts.isArrayLiteralExpression(node))
        for (const el of node.elements) checkElement(el);
      ts.forEachChild(node, visit);
    };
    visit(ast);
  }
  function script(content) {
    const ast = ts.createSourceFile(
      file,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    // TypeScript directives are comments; ordinary strings must not trigger it.
    const scanner = ts.createScanner(
      ts.ScriptTarget.Latest,
      false,
      ts.LanguageVariant.Standard,
      content,
    );
    for (
      let token = scanner.scan();
      token !== ts.SyntaxKind.EndOfFileToken;
      token = scanner.scan()
    )
      if (
        [
          ts.SyntaxKind.SingleLineCommentTrivia,
          ts.SyntaxKind.MultiLineCommentTrivia,
        ].includes(token) &&
        /@ts-(ignore|nocheck)/.test(scanner.getTokenText())
      )
        report("type-suppression", scanner.getTokenText());
    function visit(node) {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        dependency(node.moduleSpecifier.text);
      if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        dependency(node.argument.literal.text);
      if (
        (app || shared) &&
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["process", "Buffer"].includes(node.expression.text)
      )
        report("node-globals", node.expression.text);
      if (
        (app || shared) &&
        ts.isNewExpression(node) &&
        node.expression.getText(ast) === "Function"
      )
        report("dynamic-code", "new Function");
      if (ts.isCallExpression(node)) {
        const name = node.expression.getText(ast);
        if (
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            name === "require") &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0])
        )
          dependency(node.arguments[0].text);
        if (
          app &&
          file.endsWith(".ts") &&
          ["ref", "reactive", "shallowRef"].includes(name)
        ) {
          let parent = node.parent;
          while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
          if (!parent)
            report(
              "ssr-module-state",
              "Create reactive state per component or Nuxt request",
            );
        }
        if (
          app &&
          name === "useToast" &&
          file !== "app/composables/useAppNotification.ts"
        )
          report("shared-notifications", name);
        if ((app || shared) && ["eval", "Function"].includes(name))
          report("dynamic-code", name);
      }
      if (node.kind === ts.SyntaxKind.AnyKeyword)
        report("explicit-any", "Use a validated contract or unknown");
      if (
        app &&
        ts.isNewExpression(node) &&
        node.expression.getText(ast) === "QueryClient"
      ) {
        let parent = node.parent;
        while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
        if (!parent)
          report(
            "ssr-query-singleton",
            "QueryClient must be created inside the Nuxt plugin",
          );
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  if (file.endsWith(".vue")) {
    const { descriptor, errors } = parse(source, { filename: file });
    if (errors.length) report("vue-parse", String(errors[0]));
    for (const block of [descriptor.script, descriptor.scriptSetup].filter(
      Boolean,
    )) {
      if (block.lang !== "ts")
        report("vue-typescript", "Vue scripts must use TypeScript");
      if (app) collectBindings(block.content);
      script(block.content);
    }
    if (descriptor.template) {
      const visit = (node) => {
        if (node.type === 1) {
          if (app && node.tag === "AppSelectMenu") {
            let itemsExpr = null;
            let valueKey = "value";
            for (const prop of node.props) {
              if (
                prop.type === 7 &&
                prop.name === "bind" &&
                prop.arg?.content === "items" &&
                prop.exp?.content
              )
                itemsExpr = prop.exp.content;
              if (
                prop.type === 6 &&
                prop.name === "value-key" &&
                prop.value?.content
              )
                valueKey = prop.value.content;
              if (
                prop.type === 7 &&
                prop.name === "bind" &&
                prop.arg?.content === "value-key" &&
                prop.exp?.content
              ) {
                const keyAst = ts.createSourceFile(
                  file + ".key.ts",
                  `const __k = (${prop.exp.content});`,
                  ts.ScriptTarget.Latest,
                  true,
                );
                const init =
                  keyAst.statements[0]?.declarationList?.declarations[0]
                    ?.initializer;
                if (
                  init &&
                  ts.isParenthesizedExpression(init) &&
                  (ts.isStringLiteral(init.expression) ||
                    ts.isNoSubstitutionTemplateLiteral(init.expression))
                )
                  valueKey = init.expression.text;
              }
            }
            if (itemsExpr) inspectSelectItems(itemsExpr, valueKey);
          }
          const owner = primitiveOwners[node.tag];
          if (owner && file !== `app/components/${owner}`)
            report("shared-controls", `${node.tag}: use ${owner}`);
          for (const prop of node.props) {
            if (prop.type === 7 && prop.name === "html")
              report(
                "unsafe-html",
                "Render text or a reviewed sanitizer instead",
              );
            if (prop.type === 7 && prop.exp) script(prop.exp.content);
          }
        }
        if (node.type === 5) script(node.content.content);
        for (const child of node.children || []) visit(child);
      };
      visit(baseParse(descriptor.template.content));
    }
  } else if (file.endsWith(".ts")) script(source);
  // Literal palette values belong to the shared theme, never feature components.
  if (
    app &&
    file !== "app/assets/tokens.css" &&
    file !== "app/assets/design-system/resolved.css" &&
    /#[\da-f]{3,8}\b|\b(?:bg|text|border)-(?:red|green|blue|orange|amber|emerald|slate|gray)-\d{2,3}\b/i.test(
      source,
    )
  )
    report("theme-tokens", "Use shared semantic tokens");
  return issues;
}

export async function inspectRepository(root) {
  async function walk(directory) {
    const entries = await readdir(resolve(root, directory), {
      withFileTypes: true,
    });
    return (
      await Promise.all(
        entries.map(async (entry) => {
          const file = `${directory}/${entry.name}`;
          if (entry.isDirectory()) return walk(file);
          return /\.(ts|vue|css)$/.test(file)
            ? inspectSource(file, await readFile(resolve(root, file), "utf8"))
            : [];
        }),
      )
    ).flat();
  }
  return (await Promise.all(["app", "server", "shared"].map(walk))).flat();
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const issues = await inspectRepository(
    fileURLToPath(new URL("../", import.meta.url)),
  );
  for (const issue of issues)
    console.error(`${issue.file} [${issue.rule}] ${issue.detail}`);
  console.log(`Architecture: ${issues.length} violation(s)`);
  process.exitCode = issues.length ? 1 : 0;
}
