import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext } from "@playwright/test";

interface Counters {
  s: Record<string, number>;
  f: Record<string, number>;
  b: Record<string, number[]>;
}

interface InstrumentedWindow extends Window {
  __coverage__?: Record<string, Counters>;
  saveTestCounters: (snapshot: string) => Promise<void>;
  flushTestCounters: (persist?: boolean) => Promise<void>;
}

export async function collectBrowserCoverage(
  context: BrowserContext,
  base: string,
) {
  const dir = process.env.FORGIA_COVERAGE_DIR;
  if (!dir) return;
  await context.exposeBinding(
    "saveTestCounters",
    ({ frame }, snapshot: string) => {
      if (new URL(frame.url()).origin === base)
        writeFileSync(join(dir, "browser-" + randomUUID() + ".json"), snapshot);
    },
  );
  await context.addInitScript((origin) => {
    if (location.origin !== origin || window !== window.top) return;
    const target = window as unknown as InstrumentedWindow;
    // A Playwright binding may be torn down while a navigation is committing.
    // Carry only counters across a full reload in this isolated browser tab.
    const key = "test-coverage";
    const previous = sessionStorage.getItem(key);
    if (previous) {
      sessionStorage.removeItem(key);
      void target.saveTestCounters(previous);
    }
    target.flushTestCounters = async (persist = false) => {
      if (!target.__coverage__) return;
      const snapshot: Record<string, Counters> = {};
      for (const [file, { s, f, b }] of Object.entries(target.__coverage__))
        snapshot[file] = { s, f, b };
      const data = JSON.stringify(snapshot);
      if (persist) sessionStorage.setItem(key, data);
      else await target.saveTestCounters(data);
    };
    window.addEventListener(
      "pagehide",
      () => void target.flushTestCounters(true),
    );
  }, base);
}

export async function flushBrowserCoverage(context: BrowserContext) {
  if (!process.env.FORGIA_COVERAGE_DIR) return;
  for (const page of context.pages()) {
    await page.evaluate(() =>
      (window as unknown as InstrumentedWindow).flushTestCounters?.(),
    );
  }
}
