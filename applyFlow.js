// Coarse ranking used only to compare two education levels against each
// other (e.g. "does having a Bachelor's satisfy a question asking about
// Associate's?"). Matched by substring, case-insensitive. If a level can't
// be matched to anything here, educationRank() returns null and callers
// must treat that as "unknown" rather than guessing.
const EDUCATION_RANKS = [
  ["high school", 1],
  ["ged", 1],
  ["associate", 2],
  ["bachelor", 3],
  ["undergraduate", 3],
  ["master", 4],
  ["postgraduate", 4],
  ["doctor", 5],
  ["phd", 5],
  ["doctorate", 5],
];

function educationRank(text) {
  const lower = (text || "").toLowerCase();
  for (const [key, rank] of EDUCATION_RANKS) {
    if (lower.includes(key)) return rank;
  }
  return null;
}

// Returns "yes" / "no" for a Yes/No question we're confident about
// answering automatically, or null to fall through to the usual bail-out.
// `questionText` is already lowercased.
//
// Deliberately NOT an LLM call: an AI guessing at answers to real screening
// questions is exactly what this tool's safety model exists to avoid — it
// has no way to know facts about you that aren't in your resume (visa
// status, commute tolerance, salary floor...), and a wrong answer goes to a
// real employer under your name. Instead, `answers.yesNoRules` in
// config.json is a plain, auditable list of { keywords, answer } you (or
// whoever's maintaining this) can extend any time a new recurring question
// shows up, with no code changes needed. Education is handled separately
// below since it needs rank comparison rather than a fixed answer.
function desiredYesNoAnswer(questionText, answers) {
  const educationMatch = questionText.match(/level of education:\s*(.+?)\??$/);
  if (educationMatch && answers.highestEducationLevel) {
    const askedRank = educationRank(educationMatch[1]);
    const ownRank = educationRank(answers.highestEducationLevel);
    if (askedRank !== null && ownRank !== null) {
      return ownRank >= askedRank ? "yes" : "no";
    }
  }

  for (const rule of answers.yesNoRules || []) {
    const keywords = rule.keywords || [];
    if (keywords.length > 0 && keywords.every((kw) => questionText.includes(kw.toLowerCase()))) {
      return rule.answer?.toLowerCase() === "no" ? "no" : "yes";
    }
  }

  return null;
}

/**
 * Attempts to complete a LinkedIn "Easy Apply" flow for the job currently open
 * in `page`. Returns { success, reason }.
 *
 * Safety behavior: if the modal shows a question we don't have a configured
 * answer for, we STOP and return success:false rather than guessing — you
 * don't want a bot inventing answers to "Why do you want this role?" or
 * legal/visa questions. See desiredYesNoAnswer() above for the specific
 * Yes/No questions we do answer automatically (relocation, and education
 * level when it can be confidently ranked) — everything else still falls
 * through to the bail-out.
 */
export async function attemptEasyApply(page, { answers, resumePath, dryRun }) {
  // Match on aria-label first: LinkedIn's own markup uses
  // aria-label="Easy Apply to this job", while the legacy .jobs-apply-button
  // class no longer exists in the current (hashed-class) DOM.
  //
  // IMPORTANT: a job page renders *several* Easy Apply buttons (the one in the
  // top card plus a duplicate in the sticky scroll header), and typically only
  // one is visible at a time. Taking .first() blindly can latch onto a hidden
  // duplicate and time out waiting for it to become visible — which reported
  // "no-easy-apply-button" on pages that plainly had one. So: find all
  // candidates, then pick the first that's actually visible.
  // NOTE: LinkedIn renders this control as an <a> anchor, not a <button> —
  // matching on the tag name finds nothing. Match on aria-label
  // ("Easy Apply to this job") regardless of element type instead.
  //
  // Deliberately avoid a bare :has-text("Easy Apply") fallback: the "More
  // jobs" cards further down the page each contain the literal text
  // "Easy Apply", so a text match can select a different job's card and
  // navigate away from the job we're applying to.
  const applyCandidates = page.locator(
    '[aria-label*="Easy Apply to this job" i], [aria-label*="Easy Apply" i], button.jobs-apply-button'
  );

  const findVisibleApplyButton = async () => {
    const count = await applyCandidates.count().catch(() => 0);
    for (let i = 0; i < count; i++) {
      const candidate = applyCandidates.nth(i);
      if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    return null;
  };

  // The page renders progressively, so give it a couple of chances rather
  // than deciding on the first instant.
  let applyButton = null;
  for (let attempt = 0; attempt < 5 && !applyButton; attempt++) {
    applyButton = await findVisibleApplyButton();
    if (!applyButton) await page.waitForTimeout(1500);
  }

  if (!applyButton) {
    return { success: false, reason: "no-easy-apply-button" };
  }

  await applyButton.click();
  await page.waitForTimeout(1500);

  // The dialog element appears immediately but is initially just a loading
  // spinner with no form content. Checking for inputs/buttons at that moment
  // finds an empty modal and gives up ("modal-did-not-complete"), so wait for
  // a real footer button to render before inspecting anything.
  const waitForModalContent = async () => {
    await page
      .locator('[data-testid="dialog"]')
      .locator("button:has-text('Next'), button:has-text('Review'), button:has-text('Submit application')")
      .first()
      .waitFor({ state: "visible", timeout: 15000 })
      .catch(() => {});
  };
  await waitForModalContent();

  // Step through the modal's multi-page form.
  // LinkedIn renders this modal with auto-generated, hashed CSS classes
  // (e.g. "_7e9b05f0") that offer nothing stable to select on — but it does
  // consistently tag the dialog with data-testid="dialog", so we hook off
  // that instead of any class name.
  for (let step = 0; step < 10; step++) {
    const modal = page.locator('[data-testid="dialog"]');
    if (!(await modal.isVisible().catch(() => false))) break;

    // Resume upload, if this step asks for one. Uploading a file isn't a
    // destructive action, so we do this even in dryRun — only the final
    // Submit click is gated on dryRun below.
    const uploadInput = modal.locator("input[type='file']");
    if (await uploadInput.count()) {
      await uploadInput.first().setInputFiles(resumePath).catch(() => {});
    }

    // Text/number inputs — only fill if we recognize the label
    const textInputs = modal.locator("input[type='text'], input[type='number']");
    const inputCount = await textInputs.count();
    for (let i = 0; i < inputCount; i++) {
      const input = textInputs.nth(i);
      const { labelText, existingValue } = await input.evaluate((el) => {
        // LinkedIn's screening-question inputs put the visible question text
        // in a <p>, not a <label> — the associated text instead lives in
        // aria-label directly on the input. Fall back to a nearby <label>
        // for older-style fields that do use one.
        const label = el.closest("div")?.querySelector("label");
        let text = el.getAttribute("aria-label") || label?.innerText || "";

        // Some fields have neither: the question is a <p> sitting in an
        // ancestor container. Walk up a few levels looking for it, otherwise
        // the label reads as "" and the field looks unrecognizable.
        if (!text.trim()) {
          let node = el;
          for (let depth = 0; depth < 5 && !text.trim(); depth++) {
            node = node.parentElement;
            if (!node) break;
            const prev = node.previousElementSibling;
            if (prev?.textContent?.trim()) {
              text = prev.textContent;
            } else {
              const p = node.querySelector("p");
              if (p?.textContent?.trim()) text = p.textContent;
            }
          }
        }

        return { labelText: text.trim().toLowerCase(), existingValue: el.value ?? "" };
      });

      // LinkedIn pre-fills basic profile fields (name, phone, email) itself —
      // if it's already got a value in it, leave it alone rather than
      // treating it as an unrecognized question to bail on.
      if (existingValue.trim()) continue;

      // `answers.textRules` (config.json) is checked first and is the place
      // to add new recurring free-text questions — same self-serve pattern as
      // yesNoRules, no code changes needed. A rule matches when the question
      // contains *all* of its keywords. More specific rules should come first
      // (e.g. "current ctc" before a bare "experience" rule).
      let value = null;
      for (const rule of answers.textRules || []) {
        const keywords = rule.keywords || [];
        if (keywords.length > 0 && keywords.every((kw) => labelText.includes(kw.toLowerCase()))) {
          value = rule.value;
          break;
        }
      }

      if (value === null) {
        if (labelText.includes("experience")) value = answers.yearsOfExperience;
        else if (labelText.includes("notice")) value = answers.noticePeriodDays;
        else if (labelText.includes("sponsorship")) value = answers.requireSponsorship;
      }

      if (value === null || value === undefined) {
        return { success: false, reason: `unrecognized field: "${labelText}"` };
      }
      await input.fill(value);
    }

    // <select> dropdowns. These were previously ignored entirely, which is
    // worse than bailing: a required dropdown left unset silently fails the
    // form's validation, so clicking Next does nothing and the loop spins out
    // as a confusing "modal-did-not-complete" instead of naming the question.
    const selects = modal.locator("select");
    const selectCount = await selects.count();
    for (let i = 0; i < selectCount; i++) {
      const select = selects.nth(i);
      const { labelText, options, selectedText } = await select.evaluate((el) => {
        const label = el.closest("div")?.querySelector("label");
        let text = el.getAttribute("aria-label") || label?.innerText || "";
        if (!text.trim()) {
          let node = el;
          for (let depth = 0; depth < 5 && !text.trim(); depth++) {
            node = node.parentElement;
            if (!node) break;
            const prev = node.previousElementSibling;
            if (prev?.textContent?.trim()) text = prev.textContent;
          }
        }
        return {
          labelText: text.trim().toLowerCase(),
          options: Array.from(el.options).map((o) => o.text.trim()),
          selectedText: el.options[el.selectedIndex]?.text?.trim() ?? "",
        };
      });

      // Already answered (or LinkedIn pre-filled it, e.g. phone country code).
      const isPlaceholder = /^(select an option|select|choose)/i.test(selectedText) || selectedText === "";
      if (!isPlaceholder) continue;

      const realOptions = options.filter((o) => !/^(select an option|select|choose)/i.test(o) && o !== "");

      let choice = null;
      const yesNo = desiredYesNoAnswer(labelText, answers);
      if (yesNo) {
        choice = realOptions.find((o) => o.toLowerCase() === yesNo);
      }
      if (!choice) {
        for (const rule of answers.textRules || []) {
          const keywords = rule.keywords || [];
          if (keywords.length > 0 && keywords.every((kw) => labelText.includes(kw.toLowerCase()))) {
            choice = realOptions.find((o) => o.toLowerCase().includes(String(rule.value).toLowerCase()));
            break;
          }
        }
      }
      // Education level dropdowns, same rank logic as the radio version.
      if (!choice && answers.highestEducationLevel) {
        const ownRank = educationRank(answers.highestEducationLevel);
        const ranked = realOptions.map((o) => ({ text: o, rank: educationRank(o) }));
        if (ownRank !== null && ranked.length > 0 && ranked.every((o) => o.rank !== null)) {
          choice =
            ranked.find((o) => o.rank === ownRank)?.text ??
            ranked.filter((o) => o.rank <= ownRank).sort((a, b) => b.rank - a.rank)[0]?.text;
        }
      }

      if (!choice) {
        return { success: false, reason: `unrecognized dropdown: "${labelText}"` };
      }
      await select.selectOption({ label: choice }).catch(() => {});
    }

    // Radio/select question groups we don't recognize also halt the flow —
    // *unless* the group already has a selection. LinkedIn itself defaults
    // some fieldsets to a sensible value (e.g. the Resume step pre-selects
    // whichever file you just uploaded), and leaving an existing selection
    // alone is different from us guessing an answer. We only bail when a
    // fieldset has nothing selected and we don't know what belongs there.
    const fieldsets = modal.locator("fieldset");
    const fieldsetCount = await fieldsets.count();
    for (let i = 0; i < fieldsetCount; i++) {
      const fieldset = fieldsets.nth(i);
      const fieldsetText = await fieldset.innerText().catch(() => "");
      if (fieldsetText.toLowerCase().includes("experience")) continue;

      // LinkedIn puts the question text in a <p> immediately before the
      // <fieldset> (fieldset.innerText() only captures the Yes/No option
      // labels, not the question itself).
      const questionText = await fieldset
        .evaluate((el) => el.previousElementSibling?.textContent?.trim().toLowerCase() ?? "")
        .catch(() => "");

      // Some education questions aren't Yes/No but a pick-one list of levels
      // ("High School / Diploma or Associate's / Bachelor's / Master's / PhD").
      // Select the option matching your configured level; if there's no exact
      // match, take the highest option that doesn't overstate it.
      const optionsForRank = fieldset.locator('div[role="radio"]');
      const rankOptionCount = await optionsForRank.count();
      if (rankOptionCount > 2 && answers.highestEducationLevel) {
        const ownRank = educationRank(answers.highestEducationLevel);
        const optionRanks = [];
        for (let j = 0; j < rankOptionCount; j++) {
          const optText = (await optionsForRank.nth(j).innerText().catch(() => "")).trim();
          optionRanks.push({ index: j, rank: educationRank(optText) });
        }
        const allRanked = optionRanks.every((o) => o.rank !== null);
        if (ownRank !== null && allRanked) {
          let choice = optionRanks.find((o) => o.rank === ownRank);
          if (!choice) {
            const below = optionRanks.filter((o) => o.rank <= ownRank);
            choice = below.sort((a, b) => b.rank - a.rank)[0];
          }
          if (choice) {
            await optionsForRank.nth(choice.index).click();
            continue;
          }
        }
      }

      const desired = desiredYesNoAnswer(questionText, answers);
      if (desired) {
        const options = fieldset.locator('div[role="radio"]');
        const optionCount = await options.count();
        let answered = false;
        for (let j = 0; j < optionCount; j++) {
          const optText = (await options.nth(j).innerText().catch(() => "")).trim().toLowerCase();
          if (optText === desired) {
            await options.nth(j).click();
            answered = true;
            break;
          }
        }
        if (answered) continue;
      }

      const hasSelection = await fieldset.locator("input:checked").count();
      if (hasSelection > 0) continue;

      // Report the question itself, not just its options — "Yes / No" alone
      // tells you nothing about what rule to add.
      const describe = (questionText || fieldsetText.replace(/\s+/g, " ")).slice(0, 120);
      return { success: false, reason: `unhandled question set: "${describe}"` };
    }

    const nextButton = modal.locator("button:has-text('Next'), button:has-text('Review')");
    const submitButton = modal.locator("button:has-text('Submit application')");

    if (await submitButton.isVisible().catch(() => false)) {
      // This is the one action dryRun actually blocks — everything above
      // (filling fields, uploading the resume, clicking Next/Review) runs
      // for real so you can verify the whole flow up to this point.
      if (!dryRun) await submitButton.click();
      await page.waitForTimeout(1000);
      return { success: true, reason: dryRun ? "dry-run-complete" : "submitted" };
    }

    if (await nextButton.isVisible().catch(() => false)) {
      await nextButton.click();
      await page.waitForTimeout(1200);
      // Each step re-renders through the same loading state as the first.
      await waitForModalContent();
    } else {
      break;
    }
  }

  return { success: false, reason: "modal-did-not-complete" };
}
