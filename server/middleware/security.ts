import { getConfig } from "../lib/config";

export default defineEventHandler((event) => {
  setResponseHeaders(event, {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  if (!import.meta.dev) {
    setResponseHeader(
      event,
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    );
    if (getConfig().url.startsWith("https://")) {
      setResponseHeader(
        event,
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    }
  }
});
