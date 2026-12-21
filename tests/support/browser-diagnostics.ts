import {
  collectBrowserCoverage,
  flushBrowserCoverage,
} from "./browser-coverage";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "@playwright/test";

type FailurePredicate = (url: string, status: number) => boolean;

export interface BrowserDiagnostics {
  attach: (context: BrowserContext) => Promise<void>;
  allowFailure: <T>(
    predicate: FailurePredicate,
    run: () => Promise<T>,
  ) => Promise<T>;
  assertClean: () => Promise<void>;
}

const RESOURCE_ERROR_RE =
  /^Failed to load resource: the server responded with a status of (\d{3})\b/;
const WARNING_RE = /hydration|\[Vue warn\]|\[nuxt\]/i;

function isApiUrl(rawUrl: string, base: string): boolean {
  if (!rawUrl.startsWith(base)) return false;
  try {
    return new URL(rawUrl).pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

export function createBrowserDiagnostics(base: string): BrowserDiagnostics {
  const errors: string[] = [];
  const expectedFailures: FailurePredicate[] = [];
  const contexts = new Set<BrowserContext>();
  const monitored = new WeakSet<Page>();

  const isExpected = (url: string, status: number): boolean =>
    expectedFailures.some((predicate) => predicate(url, status));

  const attachPage = (page: Page) => {
    if (monitored.has(page)) return;
    monitored.add(page);

    page.on("pageerror", (error) => {
      errors.push(`[pageerror] ${page.url()}: ${error.message}`);
    });

    page.on("response", (response) => {
      const url = response.url();
      if (!url.startsWith(base)) return;
      const status = response.status();
      if (status >= 500 && !isExpected(url, status)) {
        errors.push(`[http ${status}] ${url}`);
      } else if (
        status === 404 &&
        !isApiUrl(url, base) &&
        !isExpected(url, status)
      ) {
        errors.push(`[asset 404] ${url}`);
      }
    });

    page.on("console", (message) => {
      const type = message.type();
      const text = message.text();
      if (type === "error") {
        const match = RESOURCE_ERROR_RE.exec(text);
        if (match) {
          const code = Number(match[1]);
          const locUrl = message.location().url || "";
          if (
            (code >= 400 && code < 500 && isApiUrl(locUrl, base)) ||
            isExpected(locUrl || page.url(), code)
          ) {
            return;
          }
        }
        errors.push(`[console.error] ${page.url()}: ${text}`);
      } else if (type === "warning" && WARNING_RE.test(text)) {
        errors.push(`[console.warn] ${page.url()}: ${text}`);
      }
    });
  };

  return {
    async attach(context: BrowserContext) {
      contexts.add(context);
      await collectBrowserCoverage(context, base);
      for (const page of context.pages()) attachPage(page);
      context.on("page", attachPage);
    },
    async allowFailure<T>(
      predicate: FailurePredicate,
      run: () => Promise<T>,
    ): Promise<T> {
      expectedFailures.push(predicate);
      try {
        return await run();
      } finally {
        const index = expectedFailures.lastIndexOf(predicate);
        if (index !== -1) expectedFailures.splice(index, 1);
      }
    },
    async assertClean() {
      for (const context of contexts) await flushBrowserCoverage(context);
      assert.deepEqual(errors, []);
    },
  };
}
