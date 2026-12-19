# linkedin-apply-bot

> [!WARNING]
> **Disclaimer — read before using.**
>
> - This project is for **educational and personal use only**. It is not
>   affiliated with, endorsed by, or connected to LinkedIn or Microsoft.
> - Automating interaction with LinkedIn **violates the
>   [LinkedIn User Agreement](https://www.linkedin.com/legal/user-agreement)**.
>   Your account may be rate-limited, restricted, or permanently banned.
>   **You use this tool entirely at your own risk.**
> - The bot submits real job applications **under your name**. You are solely
>   responsible for every application it sends and every answer it fills in.
>   Check that the answers in your config are true.
> - The software is provided **"as is", without warranty of any kind**. The
>   author(s) accept no liability for account loss, missed or incorrect
>   applications, or any other damage resulting from its use.
> - Do not use it to spam recruiters or to apply to jobs you are not
>   qualified for or interested in.

A Node.js + [Playwright](https://playwright.dev/) tool that semi-automates
LinkedIn **Easy Apply**: it searches for jobs, opens each Easy Apply listing,
uploads your resume, fills in screening questions from rules **you** define,
and logs every result to a CSV.

---

## Features

- Searches LinkedIn Jobs using your keywords, location, and date-posted filter
  (Easy Apply only).
- Scans several result pages and skips jobs it has already applied to.
- Uploads your resume and fills text, dropdown, and Yes/No questions from
  keyword rules in `config.json`.
- **Skips any job with a question it doesn't recognise.** It never guesses an
  answer.
- **Dry-run mode** goes through the whole flow but never clicks Submit.
- Uses random, human-paced delays and a per-run application cap.
- Logs every job to `applications.csv` with a timestamp and status.
- Your password never touches the code. You log in by hand once and the
  browser session is saved locally.

## Requirements

- [Node.js](https://nodejs.org/) 18 or newer
- A LinkedIn account
- Your resume as a PDF

## Installation

```bash
git clone https://github.com/<your-username>/linkedin-apply-bot.git
cd linkedin-apply-bot
npm install
npx playwright install chromium
```

## Configuration

1. **Create your config** from the template:

   ```bash
   cp config.example.json config.json
   ```

   `config.json` is git-ignored, so your personal answers stay on your machine.

2. **Add your resume:** copy your resume PDF into the project folder as
   `default-resume.pdf`, or set `resume.defaultPath` to point to it.

3. **Edit `config.json`:**

   | Key | What it does |
   | --- | --- |
   | `search.keywords` | Job search text, e.g. `"Frontend Developer React"` |
   | `search.location` | e.g. `"India"`, `"Bengaluru"`, `"Remote"` |
   | `search.easyApplyOnly` | Keep `true`. The bot only handles Easy Apply. |
   | `search.datePosted` | `"past-24h"`, `"past-week"`, or `"past-month"` |
   | `limits.maxApplicationsPerRun` | Maximum applications submitted per run |
   | `limits.searchPagesToScan` | Result pages to scan (about 25 jobs per page) |
   | `limits.minDelaySeconds` / `maxDelaySeconds` | Random wait after each application |
   | `resume.defaultPath` | Path to your resume PDF |
   | `dryRun` | `true` = never click Submit. **Leave it `true` until you trust the bot.** |
   | `answers.*` | Your answers to screening questions (see below) |

### Screening-question answers

Replace **every** `YOUR_...` placeholder in `config.example.json` with your
real answers.

- **`answers.highestEducationLevel`** answers LinkedIn's "Have you completed
  the following level of education: X?" question. The levels are ranked
  (high school < associate < bachelor's < master's < doctorate) against what
  the job asks for.
- **`answers.textRules`** is a list of `{ "keywords": [...], "value": "..." }`
  entries for free-text and number questions such as current CTC, expected
  CTC, notice period, or years of experience. A rule matches when the question
  contains **all** of its keywords. Put more specific rules first.
- **`answers.yesNoRules`** is a list of `{ "keywords": [...], "answer": "yes" | "no" }`
  entries for recurring Yes/No questions such as relocation, onsite work, or
  sponsorship.

Only add rules whose answers are true for you in every case. This is a
shortcut for answers you would always give, not a way to guess.

At the end of each run, the bot lists any questions it couldn't answer. Add
rules for the ones that keep coming up.

## Usage

### 1. Log in once

```bash
npm run login
```

A browser window opens. Log in to LinkedIn yourself and complete any 2FA or
captcha. When you see your feed, close the window. The session is saved in
`.browser-session/`.

> `.browser-session/` contains your LinkedIn login cookies. **Never commit or
> share it.** It is git-ignored by default.

### 2. Do a dry run

Make sure `"dryRun": true` is set in `config.json`, then run:

```bash
npm start
```

Watch the browser. The bot searches, opens each job, and fills the form up to
the Submit step, but does not submit. Check the console output and
`applications.csv`. Dry-run rows show the status `dry-run-complete`.

### 3. Run for real

Once you trust what you see, set `"dryRun": false` and run `npm start` again.

Example output:

```
Search page 1: 25 cards (25 unique so far)
Opening: Frontend Developer @ Example Corp
-> submitted
Waiting 14s before next job...
...
Done. Applications submitted this run: 12 (dryRun=false)
```

### 4. Review the log

`applications.csv` records each job's timestamp, title, company, URL, and
status (`submitted`, `dry-run-complete`, or `SKIPPED: <reason>`). Skipped jobs
are retried on later runs.

## Troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| `Not logged in. Run npm run login first.` | Your session expired. Run `npm run login` again. |
| `Search page 1: 0 cards` | LinkedIn changed the layout of the results page. Update the selectors in `search.js`. Also check that your search actually returns results in a normal browser. |
| `Skipped: no-easy-apply-button` | The job isn't Easy Apply, or the button selector changed. The bot saves `debug-noapply.{png,html,json}` so you can inspect the page. |
| `Skipped: unrecognized field ...` | Add a matching rule to `answers.textRules` or `answers.yesNoRules`. |
| Lots of skips or timeouts | LinkedIn changes its page structure often. Update the selectors in `applyFlow.js` or `search.js`. |

## Project structure

```
index.js            Main loop: search → open job → apply → log
search.js           Builds the search URL and scrapes job cards
applyFlow.js        Fills and submits the Easy Apply form
browser.js          Persistent Playwright browser session
login.js            One-time manual login helper
logger.js           applications.csv logging and duplicate check
config.example.json Template config (copy it to config.json)
```

## Responsible use

- Keep `limits` conservative. Sending lots of mismatched applications hurts
  your response rate and makes your account more likely to be flagged.
- Don't remove the "skip unknown questions" guard. Auto-answering open-ended,
  legal, or visa questions can submit false information to employers under
  your name.
- Check `applications.csv` after every run.
- The tool doesn't try to evade detection, and contributions that add
  detection-evasion features won't be accepted.

## Contributing

Issues and pull requests are welcome, especially selector updates when
LinkedIn changes its layout. Please don't commit your `config.json`,
`.browser-session/`, resume, or `applications.csv`.
