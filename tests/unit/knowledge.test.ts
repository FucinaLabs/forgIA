import assert from "node:assert/strict";
import test from "node:test";
import {
  knowledgeByteLength,
  MAX_KNOWLEDGE_CONTENT_BYTES,
  organizationKnowledgeInputSchema,
  organizationKnowledgePatchSchema,
  projectKnowledgeInputSchema,
  projectKnowledgePatchSchema,
} from "../../shared/schemas/knowledge";

test("knowledge schemas validate bounds, UTF-8 byte limits, and strict fields", () => {
  assert.equal(knowledgeByteLength("abc"), 3);
  assert.equal(knowledgeByteLength("è"), 2);

  const valid = projectKnowledgeInputSchema.parse({
    title: "  Architettura  ",
    content: "  Regole di progetto  ",
  });
  assert.equal(valid.title, "Architettura");
  assert.equal(valid.category, "other");
  assert.equal(valid.content, "Regole di progetto");
  assert.equal(valid.enabled, true);

  assert.equal(
    projectKnowledgeInputSchema.safeParse({
      title: "   ",
      content: "Testo",
    }).success,
    false,
  );

  assert.equal(
    projectKnowledgeInputSchema.safeParse({
      title: "a".repeat(161),
      content: "Testo",
    }).success,
    false,
  );

  assert.equal(
    projectKnowledgeInputSchema.safeParse({
      title: "Ok",
      content: "x".repeat(MAX_KNOWLEDGE_CONTENT_BYTES),
    }).success,
    true,
  );

  assert.equal(
    projectKnowledgeInputSchema.safeParse({
      title: "Ok",
      content: "x".repeat(MAX_KNOWLEDGE_CONTENT_BYTES + 1),
    }).success,
    false,
  );

  assert.equal(
    projectKnowledgeInputSchema.safeParse({
      title: "Ok",
      content: "Testo",
      extra: true,
    }).success,
    false,
  );

  assert.equal(projectKnowledgePatchSchema.safeParse({}).success, false);
  assert.equal(
    projectKnowledgePatchSchema.safeParse({ enabled: false }).success,
    true,
  );
  assert.equal(
    projectKnowledgePatchSchema.safeParse({
      content: "x".repeat(MAX_KNOWLEDGE_CONTENT_BYTES + 1),
    }).success,
    false,
  );

  const organizationDocument = organizationKnowledgeInputSchema.parse({
    title: "Organization rules",
    content: "Shared conventions",
  });
  assert.equal(organizationDocument.enabled, true);
  assert.equal(
    organizationKnowledgePatchSchema.safeParse({ enabled: false }).success,
    true,
  );
});
