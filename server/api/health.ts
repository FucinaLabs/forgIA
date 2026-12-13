export default defineEventHandler((event) => {
  assertMethod(event, "GET", true);
  setResponseHeader(event, "Cache-Control", "no-store");

  return { status: "ok" };
});
