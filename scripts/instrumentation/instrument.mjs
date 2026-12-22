import { readFileSync, writeFileSync, globSync } from "node:fs";
import { join } from "node:path";
import { parse } from "vue/compiler-sfc";
import ts from "typescript";
import instrument from "istanbul-lib-instrument";

// Sequence expressions around compiler macros would change Vue's compilation.
// Skip those declarations, retaining the original line numbers for reporting.
function setupSource(block, filename) {
  let source = "\n".repeat(block.loc.start.line - 1) + block.content;
  const ast = ts.createSourceFile(
    filename + ".ts",
    source,
    ts.ScriptTarget.Latest,
  );
  for (const statement of [...ast.statements].reverse()) {
    const expression = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations[0].initializer
      : ts.isExpressionStatement(statement) && statement.expression;
    if (!expression || !ts.isCallExpression(expression)) continue;
    if (
      !/^(define(Props|Emits|Slots|Options|Model)|withDefaults)$/.test(
        expression.expression.getText(ast),
      )
    )
      continue;
    const pos = statement.getStart(ast);
    source =
      source.slice(0, pos) + "/* istanbul ignore next */ " + source.slice(pos);
  }
  return source;
}

export function instrumentTree(stage) {
  const baseline = {};
  const instrumenter = instrument.createInstrumenter({
    esModules: true,
    // Nuxt scans source for auto-imports before bundling.
    compact: false,
    parserPlugins: ["typescript"],
    coverageGlobalScope: "globalThis",
    coverageGlobalScopeFunc: false,
  });
  const files = globSync(
    ["{app,server,shared,runner,gateway}/**/*.{ts,vue}", "runtime/*.ts"],
    {
      cwd: stage,
      exclude: ["**/*.d.ts", "runtime/*fixture-provider.ts"],
    },
  );
  for (const file of files.sort()) {
    const path = join(stage, file);
    const original = readFileSync(path, "utf8");
    let source = original;
    let block;
    if (file.endsWith(".vue")) {
      const { descriptor, errors } = parse(original, { filename: file });
      if (errors.length) throw errors[0];
      if (descriptor.script && descriptor.scriptSetup)
        throw new Error("Mixed Vue scripts: " + file);
      block = descriptor.scriptSetup ?? descriptor.script;
      if (!block) continue;
      source = setupSource(block, file);
    }
    const code = instrumenter.instrumentSync(source, file);
    baseline[file] = instrumenter.lastFileCoverage();
    writeFileSync(
      path,
      block
        ? original.slice(0, block.loc.start.offset) +
            code +
            original.slice(block.loc.end.offset)
        : code,
    );
  }
  return baseline;
}
