// Only mounted by the pool laboratory. Keep the real HTTP entry points and
// Pi runtime. Replace the OAuth provider and (only for the URL probe) model.
import { registerHooks } from "node:module";
registerHooks({
  resolve(specifier, context, next) {
    if (
      context.parentURL?.endsWith("/coordinator.ts") &&
      specifier === "./auth.ts"
    )
      return next("./tests/auth-provider.ts", context);
    if (
      context.parentURL?.endsWith("/worker.ts") &&
      specifier === "./fixture-provider.ts"
    )
      return next("./tests/page-provider.mjs", context);
    return next(specifier, context);
  },
});
