import { betterAuth } from "better-auth";
import { twoFactor } from "better-auth/plugins";
import { getConfig } from "./config";
import { getRootDatabase } from "./database";

let auth: ReturnType<typeof createAuth> | undefined;

function createAuth() {
  const config = getConfig();
  return betterAuth({
    appName: "ForgIA",
    baseURL: config.url,
    secret: config.secret,
    database: getRootDatabase(),
    trustedOrigins: [config.url],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 60 * 60 * 12,
      updateAge: 60 * 60,
      cookieCache: { enabled: false },
      additionalFields: {
        mfaVerified: {
          type: "boolean",
          defaultValue: false,
          input: false,
          returned: false,
        },
      },
    },
    user: {
      additionalFields: {
        isAdmin: { type: "boolean", defaultValue: false, input: false },
      },
    },
    plugins: [
      twoFactor({
        issuer: "ForgIA",
        backupCodeOptions: { storeBackupCodes: "encrypted" },
      }),
    ],
    advanced: {
      useSecureCookies: config.url.startsWith("https:"),
      ipAddress: { ipAddressHeaders: ["x-forgia-client-ip"] },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/two-factor/*": { window: 60, max: 10 },
      },
    },
    logger: { level: "error" },
  });
}

export function getAuth() {
  return (auth ??= createAuth());
}
