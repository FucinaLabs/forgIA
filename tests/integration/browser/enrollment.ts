import assert from "node:assert/strict";
import type { APIRequestContext } from "@playwright/test";
import { totp } from "../../support/totp";
import { read, post } from "./resource-actions";
export const password = "Isolated account 445! test";
export async function enroll(api: APIRequestContext, email: string) {
  await post(api, "/api/auth/sign-in/email", { email, password });
  const result = await post(api, "/api/auth/two-factor/enable", {
    method: "totp",
    password,
  });
  await post(api, "/api/auth/two-factor/verify-totp", {
    code: totp(result.totpURI),
  });
  const identity = await read(api, "/api/identity");
  assert.equal(identity.user.email, email);
  return {
    uri: result.totpURI as string,
    codes: result.backupCodes as string[],
    actor: identity.user.id as string,
    company: identity.companyId as string,
  };
}
