import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { Readable } from "node:stream";
import { ServerResponse, type IncomingMessage } from "node:http";
import { createEvent } from "h3";
import { readBoundedBody } from "../../server/lib/security";
import { resolveTurnAttachments } from "../../server/domains/interviews/attachments";
import {
  INTERVIEW_ATTACHMENT_LIMITS as limits,
  validateAttachmentSelection,
} from "../../shared/interviews/attachments";
import { gitlabProvider } from "../../server/domains/ticketing/providers/gitlab";
import { githubProvider } from "../../server/domains/ticketing/providers/github";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
test("Attachment selection rejects unsupported data and aggregate overflows before creation", () => {
  assert.equal(validateAttachmentSelection(png, "image.png", [], true), null);
  assert.ok(validateAttachmentSelection(png, "image.png", [], false));
  assert.ok(
    validateAttachmentSelection(
      png,
      "image.png",
      Array.from({ length: 5 }, () => ({ kind: "image", sizeBytes: 8 })),
      true,
    ),
  );
  assert.ok(
    validateAttachmentSelection(
      png,
      "image.png",
      [{ kind: "image", sizeBytes: limits.maxTotalImageBytes }],
      true,
    ),
  );
  assert.ok(
    validateAttachmentSelection(
      png,
      "image.png",
      Array.from({ length: 10 }, () => ({ kind: "link", sizeBytes: 0 })),
      true,
    ),
  );
  assert.ok(
    validateAttachmentSelection(
      new TextEncoder().encode("not an image"),
      "image.png",
      [],
      true,
    ),
  );
  assert.ok(
    validateAttachmentSelection(
      new Uint8Array(limits.maxTextBytes + 1).fill(65),
      "large.txt",
      [],
      true,
    ),
  );
});

test("Text attachment reaches the runtime with its final requirements intact", async () => {
  const text = "a".repeat(20000) + "\nFINAL REQUIREMENT";
  const resolved = await resolveTurnAttachments([
    {
      id: "synthetic",
      kind: "text",
      name: "spec.txt",
      mimeType: "text/plain",
      url: null,
      content: null,
      textContent: text,
    },
  ]);
  assert.equal(resolved?.documents[0]?.content, text);
});

test("Chunked bodies are bounded before multipart parsing", async () => {
  function event(chunks: Buffer[]) {
    const request = Readable.from(chunks) as IncomingMessage;
    request.method = "POST";
    request.url = "/";
    request.headers = { "transfer-encoding": "chunked" };
    return createEvent(request, new ServerResponse(request));
  }
  assert.equal(
    (await readBoundedBody(event([Buffer.alloc(24), Buffer.alloc(24)]), 48))
      .length,
    48,
  );
  await assert.rejects(
    readBoundedBody(event([Buffer.alloc(24), Buffer.alloc(25)]), 48),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 413,
  );
});

test("GitLab finds recent human comments beyond a page of system notes", async () => {
  const pages: number[] = [];
  const fetch = mock.method(globalThis, "fetch", async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname === "/api/v4/user") return Response.json({ id: 1 });
    if (url.pathname === "/api/v4/projects/71")
      return Response.json({
        id: 71,
        name_with_namespace: "Fixture",
        path_with_namespace: "fixture/project",
      });
    if (url.pathname === "/api/v4/projects/71/issues/1")
      return Response.json({
        iid: 1,
        project_id: 71,
        title: "Fixture",
        state: "opened",
        assignees: [{ id: 1 }],
        updated_at: "2026-01-01",
      });
    assert.equal(url.pathname, "/api/v4/projects/71/issues/1/notes");
    assert.equal(url.searchParams.get("sort"), "desc");
    const page = Number(url.searchParams.get("page"));
    pages.push(page);
    return Response.json(
      page === 1
        ? Array.from({ length: 30 }, () => ({ system: true, body: "system" }))
        : [
            { body: "latest clarification" },
            { body: " " },
            { body: "earlier clarification" },
          ],
    );
  });
  try {
    const ticket = await gitlabProvider.detail(
      {
        url: "https://fixture.invalid",
        key: "synthetic",
        externalProject: "71",
      },
      "1",
      { includeComments: true },
    );
    assert.deepEqual(pages, [1, 2]);
    assert.deepEqual(
      ticket.comments?.map((item) => item.body),
      ["earlier clarification", "latest clarification"],
    );
  } finally {
    fetch.mock.restore();
  }
});

test("GitHub reads the last comments page without following an upstream host", async () => {
  const pages: number[] = [];
  const fetch = mock.method(globalThis, "fetch", async (raw: string) => {
    const url = new URL(raw);
    assert.equal(url.origin, "https://api.github.com");
    if (url.pathname === "/user")
      return Response.json({ id: 1, login: "fixture" });
    if (url.pathname === "/repos/fixture/project")
      return Response.json({ id: 2, full_name: "fixture/project" });
    if (url.pathname === "/repos/fixture/project/issues/1")
      return Response.json({
        number: 1,
        title: "Fixture",
        state: "open",
        assignees: [{ id: 1 }],
        repository_url: "https://api.github.com/repos/fixture/project",
        updated_at: "2026-01-01",
      });
    assert.equal(url.pathname, "/repos/fixture/project/issues/1/comments");
    const page = Number(url.searchParams.get("page"));
    pages.push(page);
    const items = Array.from({ length: page === 2 ? 10 : 100 }, (_, index) => ({
      body: `Comment ${(page - 1) * 100 + index + 1}`,
    }));
    return Response.json(items, {
      headers:
        page === 1
          ? { link: '<https://untrusted.invalid/comments?page=2>; rel="last"' }
          : {},
    });
  });
  try {
    const ticket = await githubProvider.detail(
      {
        url: "https://github.com",
        key: "synthetic",
        externalProject: "fixture/project",
      },
      "1",
      { includeComments: true },
    );
    assert.deepEqual(pages, [1, 2]);
    assert.equal(ticket.comments?.[0]?.body, "Comment 91");
    assert.equal(ticket.comments?.at(-1)?.body, "Comment 110");
  } finally {
    fetch.mock.restore();
  }
});
