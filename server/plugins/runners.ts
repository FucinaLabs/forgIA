import { authority } from "../domains/runners/authority";
import { timing } from "../domains/runners/config";
import { listenRunner } from "../domains/runners/server";
import { provisionBootstrap } from "../domains/runners/registry";
import { getRootDatabase } from "../lib/database";

export default defineNitroPlugin(async (nitro) => {
  if (timing.mode === "off") return;
  const ca = await authority("/var/lib/forgia/runner-ca", timing.host);
  async function maintain() {
    if (timing.mode === "self-hosted")
      await provisionBootstrap(
        "/var/lib/forgia/runner-bootstrap",
        ca.ca,
        `https://${timing.host}:${timing.port}`,
      );
    await getRootDatabase().query(
      "DELETE FROM public.forgia_runner_exchange WHERE created_at<now()-interval '1 day'",
    );
  }
  await maintain();
  const server = await listenRunner({
    ca,
    mode: timing.mode,
    port: timing.port,
  });
  const timer = setInterval(() => {
    void maintain().catch(() => undefined);
  }, 60000);
  timer.unref();
  nitro.hooks.hook("close", () => {
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
  });
});
