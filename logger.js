import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stringify } from "csv-stringify/sync";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.join(__dirname, "applications.csv");

// Only these statuses mean an application actually went out. Everything else
// is a "SKIPPED: ..." row, which must NOT count as applied — otherwise a job
// we bailed on (unrecognized question, modal timeout, etc.) gets blacklisted
// forever and never retried once the underlying issue is fixed.
const APPLIED_STATUSES = new Set(["submitted", "dry-run-complete"]);

function ensureHeader() {
  if (!fs.existsSync(LOG_PATH)) {
    const header = stringify([["timestamp", "jobTitle", "company", "jobUrl", "status"]]);
    fs.writeFileSync(LOG_PATH, header);
  }
}

/**
 * Minimal CSV parser. We can't just split on commas/newlines because the
 * status column contains quoted question text that may itself span multiple
 * lines (e.g. a fieldset's "Yes\nNo" label).
 */
function parseCsv(content) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Older log rows stored the full URL including per-load tracking params, so
// compare on the stable numeric job ID rather than the raw URL string.
function jobId(url) {
  const match = (url || "").match(/\/jobs\/view\/(\d+)/);
  return match ? match[1] : "";
}

export function hasAlreadyApplied(jobUrl) {
  ensureHeader();
  const id = jobId(jobUrl);
  if (!id) return false;

  const rows = parseCsv(fs.readFileSync(LOG_PATH, "utf-8"));
  return rows
    .slice(1) // skip header
    .some((row) => jobId(row[3]) === id && APPLIED_STATUSES.has((row[4] || "").trim()));
}

export function logApplication({ jobTitle, company, jobUrl, status }) {
  ensureHeader();
  const row = stringify([[new Date().toISOString(), jobTitle, company, jobUrl, status]]);
  fs.appendFileSync(LOG_PATH, row);
}
