import { chromium } from "playwright";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const USER_DATA_DIR = path.join(__dirname,  ".browser-session");

/**
 * Launches a persistent Chromium context. The first time you run `npm run login`,
 * you log into LinkedIn manually in the opened window. Playwright saves cookies/
 * localStorage into .browser-session, so future runs stay logged in without you
 * ever putting a password in code or config.
 */
export async function getContext({ headless = false } = {}) {
  const context = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless,
    viewport: { width: 1280, height: 900 },
  });
  return context;
}

export async function isLoggedIn(page) {
  await page.goto("https://www.linkedin.com/feed/", { waitUntil: "domcontentloaded" });
  return !page.url().includes("/login");
}
