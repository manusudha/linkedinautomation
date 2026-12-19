import { getContext } from "./browser.js";

// Run this once with `npm run login`. A real Chromium window opens —
// log in manually (handle 2FA, captcha, etc. yourself). Once you land on
// the feed, close the window; the session is saved for future headless runs.
async function main() {
  const context = await getContext({ headless: false });
  const page = await context.newPage();
  await page.goto("https://www.linkedin.com/login");

  console.log("Log in manually in the opened browser window.");
  console.log("Once you see your feed, you can close the window — session is saved.");

  // Keep the process alive until the user closes the browser
  await new Promise((resolve) => {
    context.on("close", resolve);
  });
}

main();
