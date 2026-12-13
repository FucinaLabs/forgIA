export default defineNuxtPlugin(() => {
  const version = useRequestEvent()?.context.nodeVersion;
  if (typeof version === "string")
    useRuntimeConfig().public.nodeVersion = version;
});
