import assert from "node:assert/strict";
import test from "node:test";
import {
  jiraAuthorizationUrl,
  jiraAccessibleResources,
  jiraCloudId,
  jiraExchangeToken,
} from "../../server/domains/ticketing/jira-oauth";

test("Jira OAuth authorization uses the official endpoint and bound state", () => {
  const url = new URL(
    jiraAuthorizationUrl({
      clientId: "client",
      redirectUri: "https://forgia.example/api/jira/callback",
      state: "a".repeat(64),
    }),
  );
  assert.equal(url.origin, "https://auth.atlassian.com");
  assert.equal(url.pathname, "/authorize");
  assert.equal(url.searchParams.get("state"), "a".repeat(64));
  assert.match(url.searchParams.get("scope")!, /offline_access/);
  assert.throws(() =>
    jiraAuthorizationUrl({
      clientId: "client",
      redirectUri: "https://forgia.example/callback",
      state: "weak",
    }),
  );
});

test("Jira OAuth discovers accessible sites without exposing errors", async () => {
  const resource = {
    id: "2a73508c-c986-49a7-8fa4-d002322ffec2",
    url: "https://demo.atlassian.net",
    scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
  };
  const request: typeof fetch = async (url, options) => {
    assert.equal(
      url,
      "https://api.atlassian.com/oauth/token/accessible-resources",
    );
    assert.deepEqual(options?.headers, {
      authorization: "Bearer token",
      accept: "application/json",
    });
    return Response.json([resource]);
  };
  assert.deepEqual(await jiraAccessibleResources("token", request), [resource]);
  await assert.rejects(
    jiraAccessibleResources(
      "token",
      async () => new Response("secret", { status: 403 }),
    ),
    { message: "jira-oauth-resources-failed" },
  );
});

test("Jira OAuth refresh sends the current token and returns the rotated one", async () => {
  let payload: Record<string, string> = {};
  const request: typeof fetch = async (url, options) => {
    assert.equal(url, "https://auth.atlassian.com/oauth/token");
    assert.equal(options?.redirect, "error");
    payload = JSON.parse(String(options?.body));
    return Response.json({
      access_token: "access",
      refresh_token: "rotated",
      expires_in: 3600,
    });
  };
  assert.deepEqual(
    await jiraExchangeToken(
      {
        clientId: "client",
        clientSecret: "secret",
        grant: "refresh_token",
        refreshToken: "old",
      },
      request,
    ),
    { access: "access", refresh: "rotated", expiresIn: 3600 },
  );
  assert.equal(payload.refresh_token, "old");
  await assert.rejects(
    jiraExchangeToken(
      {
        clientId: "client",
        clientSecret: "secret",
        grant: "refresh_token",
        refreshToken: "old",
      },
      async () => new Response("secret", { status: 400 }),
    ),
    { message: "jira-oauth-token-failed" },
  );
});

test("Jira OAuth resource must match the configured site and required scopes", () => {
  const site = {
    id: "2a73508c-c986-49a7-8fa4-d002322ffec2",
    url: "https://demo.atlassian.net",
    scopes: ["read:jira-work", "write:jira-work", "read:jira-user"],
  };
  assert.equal(jiraCloudId([site], site.url), site.id);
  assert.throws(() => jiraCloudId([site], "https://other.atlassian.net"));
  assert.throws(() => jiraCloudId([{ ...site, scopes: [] }], site.url));
  assert.throws(() => jiraCloudId([site, site], site.url));
  assert.throws(() =>
    jiraCloudId([site], "https://demo.atlassian.net.evil.test"),
  );
});
