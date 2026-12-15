import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { verifyTranslations } from "../support/localization.ts";
import { verifyThemes } from "../support/themes.ts";
import { verifySelectItems } from "../support/select-items.ts";
import { pageSizes, pageSizeSchema } from "../../shared/schemas/pagination.ts";
import { ticketSearchSchema } from "../../shared/schemas/ticketing.ts";
import { roleAssignmentsSchema } from "../../shared/schemas/assignments.ts";
import { interviewProposalSchema } from "../../shared/schemas/interviews.ts";
import { interviewLinkAttachmentSchema } from "../../shared/schemas/saved-interviews.ts";
import {
  detectImageMime,
  validateTextAttachment,
  extractLinkText,
} from "../../server/domains/interviews/attachments.ts";

test(
  "English catalog, placeholders and interface messages",
  verifyTranslations,
);
test(
  "Theme contrasts, browser preferences and palette round trips",
  verifyThemes,
);
test(
  "Localized select ordering preserves input and grouping",
  verifySelectItems,
);
test("Role assignment contracts reject ambiguity and unbounded input", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const valid = {
    version: "a".repeat(64),
    installationAdmin: false,
    companyAdmin: false,
    clientIds: [],
    projectAdminIds: [id],
    projectParticipantIds: [],
  };
  assert.equal(roleAssignmentsSchema.safeParse(valid).success, true);
  for (const invalid of [
    { ...valid, projectParticipantIds: [id] },
    { ...valid, clientIds: [id, id] },
    {
      ...valid,
      clientIds: Array.from(
        { length: 201 },
        (_, index) =>
          `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      ),
    },
    { ...valid, clientIds: ["not-a-uuid"] },
    { ...valid, version: "stale" },
    { ...valid, capabilities: ["clients.create"] },
  ])
    assert.equal(roleAssignmentsSchema.safeParse(invalid).success, false);
});

test("Pagination uses the same bounded choices for all API consumers", () => {
  for (const size of pageSizes) {
    assert.equal(pageSizeSchema.parse(String(size)), size);
    assert.equal(
      ticketSearchSchema.parse({ pageSize: String(size) }).pageSize,
      size,
    );
  }
  for (const size of [0, -1, 21, 10000, 1.5, "invalid"]) {
    assert.equal(pageSizeSchema.safeParse(size).success, false);
    assert.equal(
      ticketSearchSchema.safeParse({ pageSize: size }).success,
      false,
    );
  }
  assert.equal(ticketSearchSchema.parse({}).pageSize, 20);
});

test("Previous rows are retained only within the same authorized list scope", async () => {
  const { sameListScope } = await import("../../app/utils/list-placeholder.ts");
  const original = [
    "clients",
    "company-a:person-a",
    "list",
    { state: "active", clientId: "client-a", q: "old", page: 1 },
  ];
  assert.equal(
    sameListScope(original, [
      ...original.slice(0, 3),
      { state: "active", clientId: "client-a", q: "new", page: 2 },
    ]),
    true,
  );
  for (const candidate of [
    ["clients", "company-b:person-a", "list", original[3]],
    ["clients", "company-a:person-b", "list", original[3]],
    ["projects", original[1], "list", original[3]],
    [...original.slice(0, 3), { state: "deleted", clientId: "client-a" }],
    [...original.slice(0, 3), { state: "active", clientId: "client-b" }],
    [
      ...original.slice(0, 3),
      { state: "active", clientId: "client-a", ticketingSystemId: "system-b" },
    ],
  ])
    assert.equal(sameListScope(original, candidate), false);
  assert.equal(sameListScope(undefined, original), false);
});

test("Mounted requests stay pinned to their company even when identity changes", async (t) => {
  const names = ["useRequestFetch", "useState"];
  const previous = new Map(names.map((name) => [name, globalThis[name]]));
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  });
  const identity = {
    value: { organizationId: "company-a", user: { id: "person-a" } },
  };
  const calls = [];
  globalThis.useState = () => identity;
  globalThis.useRequestFetch = () => async (url, options) =>
    calls.push({ url, options });
  const { useOrganizationFetch, useOrganizationScope } =
    await import("../../app/composables/useOrganizationFetch.ts");
  const first = useOrganizationFetch();
  const firstKey = useOrganizationScope();
  identity.value = { organizationId: "company-b", user: { id: "person-b" } };
  const second = useOrganizationFetch();
  await first("/api/clients", {
    method: "POST",
    headers: {
      "x-forgia-company": "untrusted-override",
      "x-custom": "fixture",
    },
  });
  await second("/api/clients");
  assert.equal(calls[0].options.headers.get("x-forgia-company"), null);
  assert.equal(
    calls[0].options.headers.get("x-forgia-organization"),
    "company-a",
  );
  assert.equal(
    calls[1].options.headers.get("x-forgia-organization"),
    "company-b",
  );
  assert.equal(calls[0].options.headers.get("x-custom"), "fixture");
  assert.equal(firstKey, "company-a:person-a");
  assert.equal(useOrganizationScope(), "company-b:person-b");
});

test("Direct dependencies are pinned and match the lockfile; Docker uses the verified Node version", async () => {
  const load = async (path) =>
    readFile(new URL(`../../${path}`, import.meta.url), "utf8");
  const manifest = JSON.parse(await load("package.json"));
  const lock = JSON.parse(await load("package-lock.json"));
  for (const group of ["dependencies", "devDependencies"]) {
    assert.deepEqual(manifest[group], lock.packages[""][group]);
    for (const [name, version] of Object.entries(manifest[group]))
      assert.match(
        version,
        /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/,
        `${name} must have an exact version`,
      );
  }
  const nodeVersion = (await load(".nvmrc")).trim();
  const dockerVersions = [
    ...(await load("Dockerfile")).matchAll(/^FROM node:([^\s-]+)/gm),
  ].map((match) => match[1]);
  assert.ok(dockerVersions.length);
  for (const version of dockerVersions) assert.equal(version, nodeVersion);
});

test("Interview proposal schema accepts optional openQuestions within bounds", () => {
  const base = {
    title: "Titolo",
    description: "Descrizione",
    criteria: ["Criterio 1"],
  };
  assert.equal(interviewProposalSchema.safeParse(base).success, true);
  assert.deepEqual(
    interviewProposalSchema.parse({
      ...base,
      openQuestions: ["  Verifica con cliente  ", "Ruolo autorizzato?"],
    }).openQuestions,
    ["Verifica con cliente", "Ruolo autorizzato?"],
  );
  assert.equal(
    interviewProposalSchema.safeParse({ ...base, openQuestions: ["   "] })
      .success,
    false,
  );
  assert.equal(
    interviewProposalSchema.safeParse({
      ...base,
      openQuestions: Array.from({ length: 21 }, (_, i) => `Punto ${i + 1}`),
    }).success,
    false,
  );
  assert.equal(
    interviewProposalSchema.safeParse({
      ...base,
      additionalTickets: [
        {
          title: "Ticket 2",
          description: "Dettagli secondo ticket",
          criteria: ["Criterio 2"],
          openQuestions: ["Punto aperto 2"],
        },
      ],
    }).success,
    true,
  );
  assert.equal(
    interviewProposalSchema.safeParse({
      ...base,
      additionalTickets: Array.from({ length: 10 }, (_, i) => ({
        title: `Ticket ${i + 2}`,
        description: "Dettagli",
        criteria: ["Criterio"],
      })),
    }).success,
    false,
  );
});

test("Interview attachments validate magic bytes, text files, links and HTML extraction", () => {
  assert.equal(
    detectImageMime(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ),
    "image/png",
  );
  assert.equal(
    detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    "image/jpeg",
  );
  assert.equal(
    detectImageMime(Buffer.from("RIFF1234WEBP", "ascii")),
    "image/webp",
  );
  assert.equal(
    detectImageMime(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    null,
  );
  assert.equal(
    validateTextAttachment(
      Buffer.from("GET /api/health 200\n", "utf8"),
      "app.log",
    )?.mimeType,
    "text/plain",
  );
  assert.equal(
    validateTextAttachment(Buffer.from([0x41, 0x00, 0x42]), "bad.txt"),
    null,
  );
  assert.equal(
    validateTextAttachment(Buffer.from("%PDF-1.7", "utf8"), "doc.pdf"),
    null,
  );
  assert.equal(
    interviewLinkAttachmentSchema.safeParse({
      kind: "link",
      url: "https://forgia.localhost/spec",
    }).success,
    true,
  );
  assert.equal(
    interviewLinkAttachmentSchema.safeParse({
      kind: "link",
      url: "https://user:secret@example.com/spec",
    }).success,
    false,
  );
  const extracted = extractLinkText(
    "text/html; charset=utf-8",
    "<html><head><script>alert(1)</script><style>body{}</style></head><body><h1>Titolo</h1><p>Dettaglio &amp; testo</p></body></html>",
  );
  assert.equal(extracted.readable, true);
  assert.equal(extracted.text, "Titolo Dettaglio & testo");
});

test("URL filter helpers parse safe values, fall back cleanly and preserve unrelated query keys", async () => {
  const {
    readEnumParam,
    readStringParam,
    readIntParam,
    readPageSizeParam,
    mergeUrlQuery,
  } = await import("../../app/utils/url-filters.ts");
  const query = {
    section: "technical",
    badEnum: "unknown",
    q: "  errore   db  ",
    page: "3",
    badPage: "-5",
    pageSize: "50",
    badSize: "77",
    from: "client",
  };
  assert.equal(
    readEnumParam(query, "section", ["logs", "technical"], "logs"),
    "technical",
  );
  assert.equal(
    readEnumParam(query, "badEnum", ["logs", "technical"], "logs"),
    "logs",
  );
  assert.equal(readStringParam(query, "q"), "errore   db");
  assert.equal(readIntParam(query, "page", 1), 3);
  assert.equal(readIntParam(query, "badPage", 1), 1);
  assert.equal(readPageSizeParam(query, "pageSize", 20), 50);
  assert.equal(readPageSizeParam(query, "badSize", 20), 20);

  const merged = mergeUrlQuery(query, {
    section: "technical",
    q: undefined,
    kind: "handled",
  });
  assert.equal(merged.changed, true);
  assert.deepEqual(merged.next, {
    section: "technical",
    badEnum: "unknown",
    page: "3",
    badPage: "-5",
    pageSize: "50",
    badSize: "77",
    from: "client",
    kind: "handled",
  });
  assert.equal(
    mergeUrlQuery(
      { from: "client", section: "technical" },
      { section: "technical" },
    ).changed,
    false,
  );
});
