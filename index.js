import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getContext, isLoggedIn } from "./browser.js";
import { buildSearchUrl, collectJobCards } from "./search.js";
import { attemptEasyApply } from "./applyFlow.js";
import { hasAlreadyApplied, logApplication } from "./logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(fs.readFileSync(path.join(__dirname, "config.json"), "utf-8"));

function randomDelayMs() {
  const { minDelaySeconds, maxDelaySeconds } = config.limits;
  const seconds = minDelaySeconds + Math.random() * (maxDelaySeconds - minDelaySeconds);
  return Math.round(seconds * 1000);
}

async function main() {
  const context = await getContext({ headless: false });
  const page = await context.newPage();

  const loggedIn = await isLoggedIn(page);
  if (!loggedIn) {
    console.log("Not logged in. Run `npm run login` first.");
    await context.close();
    return;
  }

  // Collect jobs across several result pages (LinkedIn returns ~25 per page
  // via &start=N). One page alone doesn't hold enough jobs to make a
  // meaningful run once already-applied ones are filtered out.
  const pagesToScan = config.limits.searchPagesToScan ?? 3;
  const jobs = [];
  const seenUrls = new Set();

  for (let p = 0; p < pagesToScan; p++) {
    const searchUrl = `${buildSearchUrl(config.search)}&start=${p * 25}`;
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2500);

    const pageJobs = await collectJobCards(page);
    for (const job of pageJobs) {
      if (!seenUrls.has(job.url)) {
        seenUrls.add(job.url);
        jobs.push(job);
      }
    }
    console.log(`Search page ${p + 1}: ${pageJobs.length} cards (${jobs.length} unique so far)`);
    if (pageJobs.length === 0) break; // no more results
  }

  let applied = 0;
  let noApplyDebugCaptured = false;
  const unansweredQuestions = [];

  for (const job of jobs) {
    if (applied >= config.limits.maxApplicationsPerRun) {
      console.log("Reached max applications for this run. Stopping.");
      break;
    }
    if (hasAlreadyApplied(job.url)) {
      console.log(`Skipping (already applied): ${job.title} @ ${job.company}`);
      continue;
    }

    console.log(`\nOpening: ${job.title} @ ${job.company}`);
    await page.goto(job.url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2000);

    const result = await attemptEasyApply(page, {
      answers: config.answers,
      resumePath: path.join(__dirname, config.resume.defaultPath),
      dryRun: config.dryRun,
    });

    logApplication({
      jobTitle: job.title,
      company: job.company,
      jobUrl: job.url,
      status: result.success ? result.reason : `SKIPPED: ${result.reason}`,
    });

    console.log(result.success ? `-> ${result.reason}` : `-> Skipped: ${result.reason}`);

    // Capture evidence the first time we fail to find an Easy Apply button on
    // a page that (visually) has one, including a dump of every <button> and
    // any iframes — LinkedIn has been migrating parts of this page into
    // shadow DOM / iframes, which normal page.locator() calls can't reach.
    if (!result.success && result.reason === "no-easy-apply-button" && !noApplyDebugCaptured) {
      noApplyDebugCaptured = true;
      await page.screenshot({ path: "debug-noapply.png", fullPage: true }).catch(() => {});
      fs.writeFileSync("debug-noapply.html", await page.content().catch(() => ""));

      const diagnostics = await page.evaluate(() => {
        // Look at anything clickable, not just <button> — LinkedIn has
        // rendered Easy Apply as an <a> before, and a button-only scan
        // reports "not found" on a page that visibly has one.
        const buttons = Array.from(
          document.querySelectorAll('button, a, [role="button"], [aria-label]')
        ).map((b) => ({
          tag: b.tagName.toLowerCase(),
          text: (b.innerText || "").trim().slice(0, 60),
          ariaLabel: b.getAttribute("aria-label"),
          visible: !!(b.offsetWidth || b.offsetHeight || b.getClientRects().length),
        }));
        return {
          url: location.href,
          totalButtons: buttons.length,
          applyish: buttons.filter(
            (b) => /easy apply/i.test(b.text || "") || /easy apply/i.test(b.ariaLabel || "")
          ),
          iframes: Array.from(document.querySelectorAll("iframe")).map((f) => f.src || "(no src)"),
        };
      }).catch(() => null);

      fs.writeFileSync("debug-noapply.json", JSON.stringify(diagnostics, null, 2));
      console.log("Saved debug-noapply.{png,html,json} — Easy Apply button not found on this page.");
      console.log("Frames on page:", page.frames().length);
    }

    if (result.success) {
      applied++;
    } else {
      // Collect (don't stop on) questions we couldn't answer. Halting the
      // whole run on the first unknown question wastes every remaining job;
      // instead we skip this one, keep going, and print a summary at the end
      // so new recurring questions can be added to config.json in one pass.
      if (/unrecognized field|unhandled question set/.test(result.reason)) {
        unansweredQuestions.push(`${job.company}: ${result.reason}`);
      }
    }

    // Only applications need human-paced spacing; skips did nothing
    // observable to LinkedIn, so don't burn a minute of wall-clock on them.
    if (result.success) {
      const delay = randomDelayMs();
      console.log(`Waiting ${(delay / 1000).toFixed(0)}s before next job...`);
      await page.waitForTimeout(delay);
    }
  }

  console.log(`\nDone. Applications submitted this run: ${applied} (dryRun=${config.dryRun})`);

  if (unansweredQuestions.length > 0) {
    console.log(`\n${unansweredQuestions.length} job(s) skipped on questions with no configured answer:`);
    for (const q of unansweredQuestions) console.log(`  - ${q}`);
    console.log("\nAdd rules for any of these to `answers.textRules` / `answers.yesNoRules` in config.json.");
  }

  await context.close();
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
