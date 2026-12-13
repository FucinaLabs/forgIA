export default defineEventHandler(() => {
  throw createError({
    statusCode: 404,
    message: "Endpoint API non disponibile.",
  });
});
