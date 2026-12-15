import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { parse } from "vue/compiler-sfc";
import { baseParse } from "@vue/compiler-dom";
import ts from "typescript";
const runtimeStyles = new Set([
  "app/components/AppThemePreview.vue",
  "app/components/AppThemeSwatch.vue",
  "app/components/ticketing/ProviderLogo.vue",
]);
const visual =
  /^(?:[\w-]+:)*(?:\[|(?:p[xytrbl]?|m[xytrbl]?|gap(?:-[xy])?|space-[xy]|size|min-[wh]|max-[wh]|[wh])-(?:\d|\[)|text-(?!left$|right$|center$|start$|end$)|font-|bg-|rounded|shadow|border|ring|outline|tracking|opacity-|z-)/;
export function inspectDesignSource(file, source, known = new Set()) {
  const issues = [];
  const report = (rule, detail) => issues.push({ file, rule, detail });
  const core =
    file.startsWith("app/design-system/") || file === "app/app.config.ts";
  function classes(text) {
    if (core) return;
    for (const token of text.split(/\s+/).filter(Boolean)) {
      const base = token.split(":").at(-1);
      if (["min-w-0", "min-h-0", "w-full", "h-full"].includes(base)) continue;
      if (base?.startsWith("ds-")) {
        if (known.size && !known.has(base))
          report("unknown-design-role", token);
      } else if (visual.test(token)) report("local-visual-value", token);
    }
  }
  const bindings = new Map();
  const resolving = new Set();
  function expression(text, checkClasses = false) {
    const ast = ts.createSourceFile(
      file + ".ts",
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(n) {
      if (
        !checkClasses &&
        ts.isVariableDeclaration(n) &&
        ts.isIdentifier(n.name) &&
        n.initializer
      )
        bindings.set(n.name.text, n.initializer.getText(ast));
      if (checkClasses && ts.isTemplateExpression(n)) {
        classes(n.head.text);
        for (const span of n.templateSpans) classes(span.literal.text);
      }
      if (
        checkClasses &&
        ts.isIdentifier(n) &&
        bindings.has(n.text) &&
        !resolving.has(n.text)
      ) {
        resolving.add(n.text);
        expression("const value=" + bindings.get(n.text), true);
        resolving.delete(n.text);
      }
      if (
        !checkClasses &&
        ts.isPropertyAssignment(n) &&
        n.name.getText(ast) === "class"
      )
        expression("const value=" + n.initializer.getText(ast), true);

      if (
        checkClasses &&
        (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
      )
        classes(n.text);
      if (
        ts.isImportDeclaration(n) &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        /\.css$/.test(n.moduleSpecifier.text) &&
        !core
      )
        report("local-stylesheet", n.moduleSpecifier.text);
      if (
        ts.isImportDeclaration(n) &&
        ts.isStringLiteral(n.moduleSpecifier) &&
        core &&
        /(?:domains|server|components\/(?:clients|projects|interviews|integrations))/.test(
          n.moduleSpecifier.text,
        )
      )
        report("design-dependency-direction", n.moduleSpecifier.text);
      ts.forEachChild(n, visit);
    }
    visit(ast);
  }
  if (file.endsWith(".vue")) {
    const { descriptor, errors } = parse(source);
    if (errors.length) {
      report("invalid-vue", String(errors[0]));
      return issues;
    }
    if (descriptor.styles.length)
      report("local-stylesheet", "Styles belong in app/assets/design-system");
    for (const block of [descriptor.script, descriptor.scriptSetup])
      if (block) expression(block.content);
    if (descriptor.template) {
      let ast;
      try {
        ast = baseParse(descriptor.template.content);
      } catch (error) {
        report("invalid-template", error.message);
        return issues;
      }
      function visit(n) {
        if (n.type === 1) {
          if (n.tag === "table" && file !== "app/components/AppDataTable.vue")
            report("duplicate-table", "Use AppDataTable");
          for (const p of n.props) {
            if (p.type === 6 && p.name === "class")
              classes(p.value?.content || "");
            if (p.type === 6 && p.name === "style")
              report("inline-aesthetics", "Static inline style");
            if (p.type === 7 && p.arg?.content === "class")
              expression("const value=" + p.exp?.content, true);
            if (
              p.type === 7 &&
              p.arg?.content === "style" &&
              !runtimeStyles.has(file)
            )
              report(
                "inline-aesthetics",
                "Runtime styles require an exact documented adapter",
              );
            if (
              p.type === 7 &&
              p.arg?.content === "ui" &&
              !/^(?:designUi\.|fixed \? designUi\.)/.test(p.exp?.content || "")
            )
              report("local-component-override", "Use designUi variants");
          }
        }
        for (const child of n.children || []) visit(child);
      }
      visit(ast);
    }
  } else expression(source);
  return issues;
}
export async function designSystemIssues(root = process.cwd()) {
  const css =
    (await readFile(
      resolve(root, "app/assets/design-system/utilities.css"),
      "utf8",
    )) +
    (await readFile(
      resolve(root, "app/assets/design-system/components.css"),
      "utf8",
    ));
  const known = new Set(
    [...css.matchAll(/(?:@utility\s+|\.)(ds-[a-zA-Z0-9-]+)/g)].map((m) => m[1]),
  );
  let issues = [];
  async function walk(dir) {
    for (const item of await readdir(resolve(root, dir), {
      withFileTypes: true,
    })) {
      const file = dir + "/" + item.name;
      if (item.isDirectory()) await walk(file);
      else if (
        file.endsWith(".css") &&
        !["app/assets/main.css", "app/assets/tokens.css"].includes(file) &&
        !file.startsWith("app/assets/design-system/")
      )
        issues.push({
          file,
          rule: "local-stylesheet",
          detail: "Styles belong to the Design System",
        });
      else if (/\.(vue|ts)$/.test(file))
        issues.push(
          ...inspectDesignSource(
            file,
            await readFile(resolve(root, file), "utf8"),
            known,
          ),
        );
    }
  }
  await walk("app");
  return issues;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const issues = await designSystemIssues();
  for (const issue of issues)
    console.error(`${issue.file}: ${issue.rule}: ${issue.detail}`);
  console.log(`Design System: ${issues.length} violation(s)`);
  if (issues.length) process.exitCode = 1;
}
