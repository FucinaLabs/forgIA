import { z } from "zod";
import { jiraFetch, jiraJson } from "./jira-http";

/** Fixed Atlassian endpoints; callers must bind and consume state for the current user. */
export function jiraAuthorizationUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const redirect = new URL(input.redirectUri);
  if (
    !input.clientId ||
    !/^[a-f0-9]{64}$/.test(input.state) ||
    (redirect.protocol !== "https:" &&
      !(
        redirect.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(redirect.hostname)
      )) ||
    redirect.username ||
    redirect.password ||
    redirect.hash ||
    redirect.search
  )
    throw new Error("jira-oauth-invalid-configuration");
  const url = new URL("https://auth.atlassian.com/authorize");
  url.search = new URLSearchParams({
    audience: "api.atlassian.com",
    client_id: input.clientId,
    scope: "read:jira-work write:jira-work read:jira-user offline_access",
    redirect_uri: redirect.href,
    state: input.state,
    response_type: "code",
    prompt: "consent",
  }).toString();
  return url.href;
}

const resourcesSchema = z.array(
  z.object({
    id: z.uuid(),
    url: z.string().url(),
    scopes: z.array(z.string()),
  }),
);

/** Read the sites the current token is allowed to access. */
export async function jiraAccessibleResources(
  accessToken: string,
  request: typeof fetch = jiraFetch,
) {
  try {
    const response = await request(
      "https://api.atlassian.com/oauth/token/accessible-resources",
      {
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      },
    );
    return await jiraJson(response, resourcesSchema, 65536);
  } catch {
    throw new Error("jira-oauth-resources-failed");
  }
}

const tokenSchema = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192),
  expires_in: z.number().int().positive().max(86400),
});

/** Token exchange errors intentionally exclude remote bodies and credentials. */
export async function jiraExchangeToken(
  input: {
    clientId: string;
    clientSecret: string;
  } & (
    | { grant: "authorization_code"; code: string; redirectUri: string }
    | { grant: "refresh_token"; refreshToken: string }
  ),
  request: typeof fetch = jiraFetch,
) {
  const body = {
    client_id: input.clientId,
    client_secret: input.clientSecret,
    grant_type: input.grant,
    ...(input.grant === "authorization_code"
      ? { code: input.code, redirect_uri: input.redirectUri }
      : { refresh_token: input.refreshToken }),
  };
  try {
    const response = await request("https://auth.atlassian.com/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    const token = await jiraJson(response, tokenSchema, 65536);
    return {
      access: token.access_token,
      refresh: token.refresh_token,
      expiresIn: token.expires_in,
    };
  } catch {
    throw new Error("jira-oauth-token-failed");
  }
}

/** Resolve only the configured site, never a URL supplied by the OAuth response. */
export function jiraCloudId(resources: unknown, configuredUrl: string): string {
  const site = new URL(configuredUrl);
  if (
    site.protocol !== "https:" ||
    site.username ||
    site.password ||
    site.port ||
    site.pathname !== "/" ||
    site.search ||
    site.hash ||
    !/^[a-z0-9-]+\.atlassian\.net$/i.test(site.hostname)
  )
    throw new Error("jira-site-invalid");
  const matches = resourcesSchema.parse(resources).filter((resource) => {
    const url = new URL(resource.url);
    return (
      url.origin === site.origin &&
      url.pathname === "/" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      ["read:jira-work", "write:jira-work", "read:jira-user"].every((scope) =>
        resource.scopes.includes(scope),
      )
    );
  });
  if (matches.length !== 1) throw new Error("jira-site-not-authorized");
  return matches[0]!.id;
}
