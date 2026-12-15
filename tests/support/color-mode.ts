import type { Page } from "@playwright/test";

// Visual fixtures exercise both modes without adding a theme control to the product.
// Use the existing reactive preference so draft-continuity assertions remain meaningful.
export async function setColorMode(page: Page, mode: "light" | "dark") {
  await page.waitForFunction(() => {
    const element = document.querySelector("#__nuxt") as
      | (Element & {
          __vue_app__?: {
            config: { globalProperties: { $nuxt?: { $colorMode?: unknown } } };
          };
        })
      | null;
    return Boolean(
      element?.__vue_app__?.config.globalProperties.$nuxt?.$colorMode,
    );
  });
  await page.evaluate((preference) => {
    const element = document.querySelector("#__nuxt") as Element & {
      __vue_app__: {
        config: {
          globalProperties: { $nuxt: { $colorMode: { preference: string } } };
        };
      };
    };
    element.__vue_app__.config.globalProperties.$nuxt.$colorMode.preference =
      preference;
  }, mode);
  await page.locator(`html.${mode}`).waitFor();
}
