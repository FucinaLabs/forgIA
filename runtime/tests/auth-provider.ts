import { createAuthService as create, memoryRuntime } from "../auth.ts";
// Real Pi runtime/store, synthetic provider auth: no calls to an account service.
export const fake = async (...args: Parameters<typeof memoryRuntime>) => {
  const context = await memoryRuntime(...args);
  const provider = context.runtime.getProvider(args[0] || "openai-codex")!;
  context.runtime.registerNativeProvider({
    ...provider,
    refreshModels: undefined,
    auth: {
      oauth: {
        name: "Fixture OAuth",
        isSubscription: true,
        async login(interaction) {
          interaction.notify({
            type: "device_code",
            userCode: "TEST-CODE",
            verificationUri: "https://example.test/authorize",
          });
          const answer = await interaction.prompt({
            type: "text",
            message: "Fixture confirmation",
          });
          if (answer !== "confirm") throw new Error("denied");
          return {
            type: "oauth",
            access: "fixture-access",
            refresh: "fixture-refresh",
            expires: Date.now() + 3600000,
          };
        },
        async refresh(value) {
          return {
            ...value,
            access: "rotated-access",
            refresh: "rotated-refresh",
            expires: Date.now() + 3600000,
          };
        },
        async toAuth(value) {
          return { apiKey: value.access };
        },
      },
    },
  });
  return context;
};

export const createAuthService = () => create(fake);
