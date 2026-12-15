import { ticketingLabels } from "../../shared/ticketing/providers";
import { actionLabels } from "../../shared/audit/actions";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { parse } from "vue/compiler-sfc";
import { baseParse } from "@vue/compiler-dom";
import {
  messages,
  messageKey,
  translateMessage,
} from "../../shared/i18n/messages";
import { globalCapabilityCatalog } from "../../shared/access/catalog";
import { projectCapabilityCatalog } from "../../shared/access/projects";
import { clientCapabilityCatalog } from "../../shared/access/clients";
import { systemRoleCatalog } from "../../shared/access/system-roles";
export function verifyTranslations() {
  for (const labels of Object.values(ticketingLabels))
    for (const label of Object.values(labels))
      assert.ok(messages[label], `Untranslated ticketing label: ${label}`);
  const keys = new Set<string>();
  for (const [source, english] of Object.entries(messages)) {
    assert.ok(english.trim(), `Empty translation: ${source}`);
    assert.ok(
      !keys.has(messageKey(source)),
      `Message key collision: ${source}`,
    );
    keys.add(messageKey(source));
    const placeholders = (value: string) =>
      [...new Set(value.match(/\{\w+\}/g) || [])].sort();
    assert.deepEqual(
      placeholders(english),
      placeholders(source),
      `Interpolation: ${source}`,
    );
  }
  for (const catalog of [
    globalCapabilityCatalog,
    projectCapabilityCatalog,
    clientCapabilityCatalog,
  ])
    for (const value of catalog)
      assert.ok(
        messages[value.label],
        `Untranslated capability: ${value.label}`,
      );
  for (const label of Object.values(actionLabels))
    assert.ok(messages[label], `Untranslated audit event: ${label}`);
  for (const role of systemRoleCatalog) {
    assert.ok(messages[role.name], `Untranslated system role: ${role.name}`);
    assert.ok(
      messages[role.description],
      `Untranslated system role description: ${role.id}`,
    );
  }
  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? walk(join(dir, entry.name))
        : [join(dir, entry.name)],
    );
  }
  function check(source: string) {
    const ast = ts.createSourceFile(
      "messages.ts",
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(ast) === "tx" &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      )
        assert.ok(
          messages[node.arguments[0].text],
          `Missing English message: ${node.arguments[0].text}`,
        );
      ts.forEachChild(node, visit);
    }
    visit(ast);
  }
  for (const file of walk("app").filter((file) => /\.(vue|ts)$/.test(file))) {
    const source = readFileSync(file, "utf8");
    if (file.endsWith(".ts")) {
      check(source);
      continue;
    }
    const { descriptor } = parse(source);
    check(descriptor.script?.content || "");
    check(descriptor.scriptSetup?.content || "");
    if (!descriptor.template) continue;
    function visit(
      node:
        | ReturnType<typeof baseParse>
        | {
            type: number;
            children?: unknown[];
            content?: { content: string };
            props?: { type: number; exp?: { content: string } }[];
          },
    ) {
      if (node.type === 5 && node.content) check(node.content.content);
      if (node.props)
        for (const prop of node.props)
          if (prop.type === 7 && prop.exp) check(prop.exp.content);
      if (node.children)
        for (const child of node.children)
          visit(child as Parameters<typeof visit>[0]);
    }
    visit(baseParse(descriptor.template.content));
  }
  assert.equal(
    translateMessage("en", "Invito a {instanceName} su ForgIA", {
      instanceName: "Azienda {link}",
    }),
    "Invitation to Azienda {link} on ForgIA",
  );
}
