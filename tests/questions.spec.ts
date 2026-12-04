import {
  test,
  expect,
  Page,
  Browser,
  Locator,
  Download,
} from "@playwright/test";
import ExcelJS from "exceljs";
import fs from "fs";
import path from "path";

// Question Bank module - test IDs match the testing plan (Module 6, QB).
// It runs on the DEVELOPMENT site (BASE_URL in .env). Screenshots go to evidence/questions/.
//
// Everything the tests make is a question whose lead-in starts with qa_qb_ and is deleted at the end (QB-99).
// The course qa_course (made by hand) must have an EMPTY Question Bank when the run starts.
// The faculty session comes from tests/auth.setup.ts (.auth/faculty.json). The student and the junior
// faculty use their own saved sessions (.auth/student.json, .auth/faculty3.json).
// The tests run one after another in file order, and several use the questions made by the earlier ones.
// Bulk Add sample files are in sample/peered-qb-scenarios/ (unzip peered-qb-scenarios.zip and peered-qb-scenarios-extra.zip there).
// The expected numbers for those files are listed in each sample folder's README.

const AUTH_FILE = ".auth/faculty.json";
const STUDENT_AUTH = ".auth/student.json";
const JUNIOR_AUTH = ".auth/faculty3.json";
const EVIDENCE_DIR = "evidence/questions";
const BASELINE_FILE = `${EVIDENCE_DIR}/baseline.json`;

const COURSE_URL = (
  process.env.RES_PATH ?? "/faculty/courses/6af55f1c1d34b3a65edffbee"
).split("?")[0];
const COURSE = "qa_course";
const PREFIX = "qa_qb_";
const MAIN = "qa_qb_main"; // the question made by QB-02 and used by later tests
const JUNIOR_EMAIL = process.env.TEST_FACULTY3_EMAIL ?? "";

test.use({ storageState: AUTH_FILE });
// One after another, no retries (a retry would create questions twice).
test.describe.configure({ retries: 0, timeout: 300_000 });

test.beforeAll(() => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
});

// ---------- Small helpers ----------

const say = (...a: unknown[]) => console.log("QB |", ...a);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function note(text: string) {
  console.log(`NOTE | ${text}`);
  test.info().annotations.push({ type: "note", description: text });
}

async function saveEvidence(page: Page, name: string) {
  await page.waitForTimeout(1200); // pages and pop-ups fade in and out
  await page.screenshot({ path: `${EVIDENCE_DIR}/${name}.png` });
}

// Sample files can be anywhere under sample/ (ours are in sample/peered-qb-samples/).
function sample(name: string): string {
  const walk = (dir: string): string | undefined => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const found = walk(p);
        if (found) return found;
      } else if (e.name === name) return p;
    }
  };
  const found = fs.existsSync("sample") ? walk("sample") : undefined;
  if (found) return found;
  throw new Error(
    `sample file not found under sample/ (put the unzipped peered-qb-scenarios folder there): ${name}`,
  );
}

// A small file made on the spot. Only the name (the ending) and the size matter.
function makeFile(name: string, bytes: number): string {
  const p = test.info().outputPath(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(bytes, 65));
  return p;
}

// The Quick Tour ("Skip") and the Watch Guide video ("Close guide") cover the page: close them.
async function dismissGuides(page: Page) {
  for (let i = 0; i < 6; i++) {
    let closed = false;
    for (const c of [
      page.getByRole("button", { name: /^skip$/i }),
      page.locator('[aria-label="Close guide"]'),
    ]) {
      const b = c.first();
      if (await b.isVisible().catch(() => false)) {
        await b.click().catch(() => {});
        await page.waitForTimeout(800);
        closed = true;
      }
    }
    if (!closed && i >= 2) return;
    if (!closed) await page.waitForTimeout(1000);
  }
}

async function guardGuides(page: Page) {
  await page.addLocatorHandler(
    page.locator('[aria-label="Close guide"]').first(),
    async (el) => {
      await el.click().catch(() => {});
    },
  );
  await page.addLocatorHandler(
    page.getByRole("button", { name: /^skip$/i }).first(),
    async (el) => {
      await el.click().catch(() => {});
    },
  );
}

test.beforeEach(async ({ page }) => {
  await guardGuides(page);
  // "Leave this page?" appears when a form with text is left: accept it and go on.
  page.on("dialog", (d) => d.accept().catch(() => {}));
});

const bodyText = (page: Page) => page.locator("body").innerText();

const lines = async (page: Page) =>
  new Set(
    (await bodyText(page))
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  );

// Runs an action and returns the lines of text that appeared after it (the site's messages).
async function act(page: Page, shot: string, action: () => Promise<unknown>) {
  const before = await lines(page);
  await action();
  const seen = new Set<string>();
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(350);
    if (i === 1)
      await page.screenshot({ path: `${EVIDENCE_DIR}/${shot}-message.png` });
    for (const l of await lines(page)) if (!before.has(l)) seen.add(l);
  }
  const found = [...seen].slice(0, 10);
  say(`${shot} | message: ${JSON.stringify(found)}`);
  return found.join(" | ");
}

const dialog = (page: Page) => page.getByRole("dialog").last();

async function closeDialogs(page: Page) {
  for (let i = 0; i < 4 && (await page.getByRole("dialog").count()) > 0; i++) {
    const x = dialog(page)
      .getByRole("button")
      .filter({ hasText: /^$/ })
      .first();
    await x.click({ timeout: 5000 }).catch(() => page.keyboard.press("Escape"));
    await page.waitForTimeout(700);
  }
}

async function buttonNames(scope: Locator): Promise<string[]> {
  return scope
    .locator("button, [role=button], [role=menuitem], a")
    .evaluateAll((els) =>
      els.map((e) => {
        const t = (e.textContent || "").trim().replace(/\s+/g, " ");
        const a = e.getAttribute("aria-label") || e.getAttribute("title") || "";
        const dis =
          (e as HTMLButtonElement).disabled ||
          e.getAttribute("aria-disabled") === "true"
            ? " (DISABLED)"
            : "";
        return `${t.slice(0, 40)}${a ? ` [${a}]` : ""}${dis}` || "(no name)";
      }),
    );
}

async function loginAs(page: Page, email: string, password: string) {
  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page.getByRole("textbox", { name: "Email address" }).fill(email);
  await page.getByRole("textbox", { name: "Password" }).fill(password);
  await page.getByRole("button", { name: "Sign In" }).click();
  const skip = page.getByRole("button", { name: "Skip" });
  await skip
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => skip.click())
    .catch(() => {});
  await page.waitForURL((u) => !/\/login$|^\/$/.test(u.pathname), {
    timeout: 40_000,
  });
}

async function openAs(
  browser: Browser,
  authFile: string,
  home: string,
  creds?: { email: string; password: string },
) {
  const context = await browser.newContext({
    baseURL: process.env.BASE_URL,
    storageState: authFile,
  });
  const page = await context.newPage();
  await guardGuides(page);
  page.on("dialog", (d) => d.accept().catch(() => {}));
  await page.goto(home);
  // a saved session is only good for about 15 minutes: if the site sends the page to the login page
  // (it can take a few seconds), log in again
  let onLogin = false;
  for (let i = 0; i < 12 && !onLogin; i++) {
    await page.waitForTimeout(1500);
    onLogin = /\/login/.test(page.url());
  }
  if (creds && onLogin) {
    note("the saved session of this user had expired: logging in again");
    await loginAs(page, creds.email, creds.password);
    await page.goto(home);
    await page.waitForTimeout(3000);
    if (/\/login/.test(page.url()))
      note("after logging in again the page still shows the login page");
  }
  await dismissGuides(page);
  return { context, page };
}

// ---------- Login lost: log in again instead of waiting on the login page ----------

let relogins = 0;

// Logs in again as the faculty and saves the session. Used when the site sends the test to the login page.
async function relogin(page: Page) {
  relogins++;
  if (relogins > 3)
    throw new Error(
      "the faculty session was lost 4 times: stopping (did somebody log in or out with the same account?)",
    );
  note(
    `the faculty session was lost (the site sent the test to the login page): logging in again (time ${relogins})`,
  );
  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(process.env.TEST_EMAIL!);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(process.env.TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign In" }).click();
  const skip = page.getByRole("button", { name: "Skip" });
  await skip
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => skip.click())
    .catch(() => {});
  await expect(page).toHaveURL(/\/faculty\/dashboard/, { timeout: 40_000 });
  await page.context().storageState({ path: AUTH_FILE });
}

// Waits for `ready` to show. If the site sends the page to the login page instead, it logs in again and
// returns false (the caller opens the page once more). A plain time-out returns true: the caller's own check reports it.
async function readyOrRelogin(
  page: Page,
  ready: Locator,
  timeout = 40_000,
): Promise<boolean> {
  const state = await Promise.race([
    ready
      .waitFor({ timeout })
      .then(() => "ready")
      .catch(() => "timeout"),
    page
      .waitForURL(/\/login/, { timeout })
      .then(() => "login")
      .catch(() => "timeout"),
  ]);
  if (state === "login") {
    await relogin(page);
    return false;
  }
  return true;
}

// ---------- The Question Bank tab ----------

const gridRows = (page: Page) => page.locator(".MuiDataGrid-row");
const rowOf = (page: Page, text: string) =>
  gridRows(page).filter({ hasText: text }).first();
// With many questions the list has several pages (10 per page): the search box finds one question for sure.
async function searchRow(page: Page, text: string) {
  const search = page.getByPlaceholder("Search by question...");
  if (await search.isVisible().catch(() => false)) {
    await search.fill(text);
    await page.waitForTimeout(2500);
  }
  return rowOf(page, text);
}

// The development site is slow: wait until the Question Bank is really there (list or empty message).
async function openBank(page: Page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(COURSE_URL);
    const ready = await readyOrRelogin(
      page,
      page.getByText("Question Bank", { exact: true }).first(),
    );
    if (
      ready &&
      (await page
        .getByText("Question Bank", { exact: true })
        .first()
        .isVisible()
        .catch(() => false))
    )
      break;
  }
  await expect(
    page.getByText("Question Bank", { exact: true }).first(),
  ).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(1500);
  await dismissGuides(page);
  await page.getByRole("tab", { name: "Question Bank" }).click();
  await expect(
    page
      .getByText("No Questions Found!")
      .or(page.locator(".MuiDataGrid-row").first()),
  ).toBeVisible({ timeout: 30_000 });
  await dismissGuides(page);
}

// How many questions the bank list says it holds (reads "1-10 of 12"; the empty message means 0).
async function bankTotal(page: Page): Promise<number> {
  let last = -1;
  for (let i = 0; i < 15; i++) {
    const t = clean(await bodyText(page));
    const badge = t.match(/(?:^|\s)(\d+) Questions?\b/);
    if (t.includes("No Questions Found!")) return 0;
    const m = t.match(/\d+[–-]\d+ of (\d+)/);
    if (m && Number(m[1]) > 0) {
      last = Number(m[1]);
      // the list and the badge in the header must agree (a half-loaded page can show something else)
      if (!badge || Number(badge[1]) === last) return last;
    }
    await page.waitForTimeout(1000);
  }
  if (last >= 0) return last;
  const t = clean(await bodyText(page));
  const badge = t.match(/(?:^|\s)(\d+) Questions?\b/);
  return badge ? Number(badge[1]) : gridRows(page).count();
}

// A bulk import goes on after the window closes: wait until the total reaches `target` (up to `maxSecs`).
async function waitTotal(
  page: Page,
  target: number,
  maxSecs = 240,
): Promise<number> {
  let total = 0;
  for (let t = 0; t <= maxSecs; t += 20) {
    await openBank(page);
    total = await bankTotal(page);
    if (total >= target) return total;
    await page.waitForTimeout(20_000);
  }
  return total;
}

// Opens the Actions menu and presses one item.
async function bankAction(page: Page, item: RegExp) {
  await page.getByRole("button", { name: "Actions" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("menuitem", { name: item }).click();
  await page.waitForTimeout(1500);
  await dismissGuides(page);
}

async function openAddForm(page: Page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await openBank(page);
    await bankAction(page, /^Add Question/);
    const ok = await page
      .getByText("Add Bank Question")
      .first()
      .waitFor({ timeout: 25_000 })
      .then(() => true)
      .catch(() => false);
    if (ok) return;
  }
  await expect(page.getByText("Add Bank Question").first()).toBeVisible({
    timeout: 20_000,
  });
}

type Q = {
  vignette?: string;
  lead?: string;
  options?: string[];
  correct?: number; // 0 = A, 1 = B ...
  explanation?: string;
};

const optBoxes = (page: Page) =>
  page.locator('textarea[name^="mcqs.0.options."]');

// Fills the Add Question form (only the parts that are given).
async function fillForm(page: Page, q: Q) {
  if (q.vignette !== undefined)
    await page
      .getByRole("textbox", { name: /clinical scenario/ })
      .fill(q.vignette);
  if (q.lead !== undefined)
    await page.getByRole("textbox", { name: /actual question/ }).fill(q.lead);
  const opts = q.options ?? [];
  while ((await optBoxes(page).count()) < opts.length) {
    await page
      .getByRole("button", { name: /add option/i })
      .first()
      .click();
    await page.waitForTimeout(400);
  }
  for (const [i, t] of opts.entries()) await optBoxes(page).nth(i).fill(t);
  if (q.correct !== undefined)
    await page
      .locator("div")
      .filter({ hasText: new RegExp(`^${"ABCDEF"[q.correct]}$`) })
      .first()
      .click();
  if (q.explanation !== undefined)
    await page
      .getByRole("textbox", { name: /clear explanation/ })
      .fill(q.explanation);
}

const GOOD = (lead: string): Q => ({
  vignette: `${lead} scenario`,
  lead,
  options: ["one", "two", "three", "four"],
  correct: 2,
  explanation: `${lead} explanation`,
});

// Presses Save and waits for the "Question Feedback" pop-up (the save takes 5-8 s, sometimes much longer).
async function saveQuestion(
  page: Page,
  shot: string,
  dbl = false,
  waitSecs = 60,
) {
  const t0 = Date.now();
  const save = page.getByRole("button", { name: "Save", exact: true });
  if (dbl) await save.dblclick();
  else await save.click();
  const fb = page.getByRole("heading", { name: "Question Feedback" });
  const ok = await fb
    .waitFor({ state: "visible", timeout: waitSecs * 1000 })
    .then(() => true)
    .catch(() => false);
  const secs = Math.round((Date.now() - t0) / 1000);
  say(`${shot} | saved: ${ok}, took ${secs} s`);
  if (!ok) {
    const stuck = (await bodyText(page)).includes("Saving");
    say(`${shot} | no pop-up; the page still shows "Saving...": ${stuck}`);
    note(
      `${shot}: no Question Feedback pop-up in ${waitSecs} s; the page ${stuck ? 'still shows "Saving..." (no error, no time-out)' : "shows no 'Saving...'"}`,
    );
  }
  await saveEvidence(page, shot);
  if (ok) {
    await fb
      .getByRole("button")
      .click()
      .catch(() => {});
    await page.waitForTimeout(1000);
  }
  return { ok, secs };
}

// Presses Save on a form that should be REFUSED: returns the messages and whether a feedback pop-up came.
async function refusedSave(page: Page, shot: string) {
  const msg = await act(page, shot, () =>
    page.getByRole("button", { name: "Save", exact: true }).click(),
  );
  // a slow save can show its pop-up late: look for up to 20 s
  let popup = false;
  for (let i = 0; i < 10 && !popup; i++) {
    await page.waitForTimeout(2000);
    popup = await page
      .getByRole("heading", { name: "Question Feedback" })
      .isVisible()
      .catch(() => false);
  }
  await saveEvidence(page, shot);
  if (popup)
    await page
      .getByRole("heading", { name: "Question Feedback" })
      .getByRole("button")
      .click()
      .catch(() => {});
  return { msg, popup };
}

// Makes one question. If the save gives no pop-up in 60 s it tries once more and says so.
async function createQuestion(page: Page, q: Q, shot: string) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    await openAddForm(page);
    await fillForm(page, q);
    const r = await saveQuestion(page, `${shot}${attempt > 1 ? "-retry" : ""}`);
    if (r.ok) return r;
    note(
      `${shot}: the save of "${q.lead}" gave no Question Feedback pop-up in 60 s (attempt ${attempt})`,
    );
  }
  throw new Error(`could not save the question "${q.lead}" (two attempts)`);
}

// Makes sure the question qa_qb_main is in the bank (QB-02 makes it; if that save failed it is made here).
async function ensureMain(page: Page) {
  await openBank(page);
  if (
    await rowOf(page, MAIN)
      .isVisible()
      .catch(() => false)
  )
    return;
  note(`${MAIN} was not in the bank: it is made again`);
  await createQuestion(
    page,
    {
      ...GOOD(`${MAIN} lead-in`),
      vignette: `${MAIN} scenario`,
      explanation: `${MAIN} explanation`,
    },
    "QB-main-again",
  );
  await openBank(page);
}

// Deletes the first row that holds `text`. Returns the message the site showed.
async function deleteRow(page: Page, text: string, shot: string) {
  const row = rowOf(page, text);
  await row.getByLabel("Delete Question").click();
  await page.waitForTimeout(800);
  const d = dialog(page);
  say(`${shot} | delete question:`, JSON.stringify(clean(await d.innerText())));
  return act(page, shot, () =>
    d.getByRole("button", { name: "Delete", exact: true }).click(),
  );
}

// The questions the faculty made. Questions made by a junior faculty cannot be deleted by anybody (see QB-16b),
// so the clean-up leaves them alone (it only takes rows that show the faculty's own name).
const OWNER = "Dr. Asad";
// (Since 19 Nov 2026 the faculty can delete questions of other people too, so the clean-up takes every qa_qb_ row.)
const ownTestRow = (page: Page) =>
  gridRows(page).filter({ hasText: PREFIX }).first();

// Records the answers of the server to changes (DELETE / PUT / PATCH / POST) that were refused (status 400 or more).
function watchRefusals(page: Page): string[] {
  const seen: string[] = [];
  page.on("response", async (r) => {
    if (
      r.status() < 400 ||
      !["DELETE", "PUT", "PATCH", "POST"].includes(r.request().method())
    )
      return;
    const body = (await r.text().catch(() => ""))
      .replace(/\s+/g, " ")
      .slice(0, 200);
    seen.push(
      `${r.status()} ${r.request().method()} ${r.url().replace(/^https?:\/\/[^/]+/, "")} ${body}`,
    );
  });
  return seen;
}
// a message that gives the reason (the server says: "You can only change your own questions")
const EXPLAINS =
  /\bown\b|only|permission|not allowed|not authori[sz]ed|forbidden|cannot|can't/i;

// The first row that was made by somebody else (a junior faculty or another senior faculty): it does not show the faculty's name.
async function otherPersonsRow(page: Page): Promise<Locator | null> {
  const n = await gridRows(page).count();
  for (let i = 0; i < n; i++) {
    const r = gridRows(page).nth(i);
    if (!(await r.innerText()).includes(OWNER)) return r;
  }
  return null;
}

// Deletes every question of the faculty whose lead-in starts with qa_qb_ (leftovers of an earlier run, or this run's own).
async function deleteTestQuestions(page: Page) {
  await openBank(page);
  let stuck = 0;
  for (let round = 0; round < 80; round++) {
    const row = ownTestRow(page);
    if (!(await row.isVisible().catch(() => false))) {
      await page.reload();
      await openBank(page);
      if (
        !(await ownTestRow(page)
          .isVisible()
          .catch(() => false))
      )
        return;
      continue;
    }
    const total = await bankTotal(page);
    await row.getByLabel("Delete Question").click();
    await page.waitForTimeout(800);
    await dialog(page)
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await page.waitForTimeout(3000);
    // if the number does not go down twice in a row, delete is not working: stop instead of looping
    if ((await bankTotal(page)) >= total) {
      if (++stuck >= 2) {
        note(
          "the clean-up stopped: the delete of a qa_qb_ question did not work twice in a row",
        );
        return;
      }
    } else stuck = 0;
  }
}

// The numbers shown on the course page and the dashboard.
async function courseNumbers(page: Page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(COURSE_URL);
    if (await readyOrRelogin(page, page.getByText("Bank Questions").first()))
      break;
  }
  await expect(page.getByText("Bank Questions").first()).toBeVisible({
    timeout: 40_000,
  });
  await dismissGuides(page);
  const t = clean(await bodyText(page));
  const n = (re: RegExp) => {
    const m = t.match(re);
    return m ? Number(m[1]) : NaN;
  };
  return {
    badge: n(/(\d+) Questions Manage Members/),
    bankTile: n(/Bank Questions\s*(\d+)/),
    totalTile: n(/Total Questions\s*(\d+)/),
  };
}

async function dashboardMcqs(page: Page): Promise<number> {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto("/faculty/dashboard");
    if (await readyOrRelogin(page, page.getByText("Faculty Dashboard"))) break;
  }
  await expect(page.getByText("Faculty Dashboard")).toBeVisible({
    timeout: 40_000,
  });
  await dismissGuides(page);
  await expect
    .poll(async () => /Total MCQs\s+\d+/.test(await bodyText(page)), {
      timeout: 30_000,
    })
    .toBe(true);
  return Number((await bodyText(page)).match(/Total MCQs\s+(\d+)/)![1]);
}

// ---------- Bulk Add helpers ----------
// The template (BulkAddMcqsTemplate.xlsx) has one header row: Cognition, Vignette, Lead,
// Explanation & References, Correct, A, B, C, D, E, F. Whether "Correct" holds the option TEXT
// (the export writes it that way) or a LETTER is found out by QB-10 and kept in bulk-format.json.
const BULK_HEAD = [
  "Cognition",
  "Vignette",
  "Lead",
  "Explanation & References",
  "Correct",
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
];
type CorrectAs = "text" | "letter";
const FORMAT_FILE = `${EVIDENCE_DIR}/bulk-format.json`;
const readFormat = (): CorrectAs =>
  fs.existsSync(FORMAT_FILE)
    ? JSON.parse(fs.readFileSync(FORMAT_FILE, "utf8")).correctAs
    : "text";

const OPTS = ["alpha", "bravo", "charlie", "delta"];
function bulkRow(
  lead: string,
  as: CorrectAs,
  o: { correct?: string; explanation?: string; opts?: string[] } = {},
): string[] {
  const opts = o.opts ?? OPTS;
  const correct = o.correct ?? (as === "text" ? opts[2] : "C");
  return [
    "C1",
    `${lead} scenario`,
    lead,
    o.explanation ?? `${lead} explanation`,
    correct,
    ...opts,
    "",
    "",
  ]
    .slice(0, 11)
    .map((c, i) => (i >= 5 && i <= 8 ? (opts[i - 5] ?? "") : c));
}
function bulkRows(prefix: string, count: number, as: CorrectAs): string[][] {
  return Array.from({ length: count }, (_, i) =>
    bulkRow(`${prefix}${String(i + 1).padStart(2, "0")} question`, as),
  );
}
const csvCell = (c: string) =>
  /[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c;
function makeCsv(name: string, head: string[], rows: string[][]): string {
  const p = test.info().outputPath(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(
    p,
    [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n"),
  );
  return p;
}
async function makeXlsx(name: string, rows: string[][]): Promise<string> {
  const p = test.info().outputPath(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Template");
  ws.addRow(BULK_HEAD);
  rows.forEach((r) => ws.addRow(r));
  await wb.xlsx.writeFile(p);
  return p;
}

// Bulk Add Questions: opens the window, chooses the file, reads "Valid (n)" / "Invalid (n)" (and the reasons
// on the Invalid tab), and presses "Save Question" when it is enabled. Returns what the site said.
async function bulkUpload(
  page: Page,
  file: string,
  shot: string,
  describe = false,
  save = true,
) {
  await openBank(page);
  await bankAction(page, /Bulk Add/);
  const d = dialog(page);
  await expect(d).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(800);
  if (describe)
    say(
      `${shot} | the window before a file is chosen:`,
      JSON.stringify(clean(await d.innerText()).slice(0, 1800)),
    );
  const msg = await act(page, shot, () =>
    d.locator("input[type=file]").setInputFiles(file),
  );
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${EVIDENCE_DIR}/${shot}-chosen.png` });
  const joined = (await buttonNames(d)).join(" | ");
  const num = (re: RegExp) => {
    const m = joined.match(re);
    return m ? Number(m[1]) : null;
  };
  const valid = num(/Valid \((\d+)\)/);
  const invalid = num(/Invalid \((\d+)\)/);
  say(
    `${shot} | buttons: ${joined} | valid ${valid}, invalid ${invalid}; message: ${JSON.stringify(msg)}`,
  );
  let invalidText = "";
  if (invalid) {
    await d
      .getByText(/^Invalid/)
      .first()
      .click()
      .catch(() => {});
    await page.waitForTimeout(1200);
    invalidText = clean(await d.innerText().catch(() => ""));
    say(`${shot} | Invalid tab: ${JSON.stringify(invalidText.slice(0, 900))}`);
    await page.screenshot({ path: `${EVIDENCE_DIR}/${shot}-invalid.png` });
    await d
      .getByText(/^Valid/)
      .first()
      .click()
      .catch(() => {});
    await page.waitForTimeout(800);
  }
  let saved = false;
  const go = d.getByRole("button", { name: /Save Question/ });
  if (
    save &&
    (await go.isVisible().catch(() => false)) &&
    (await go.isEnabled().catch(() => false))
  ) {
    await act(page, `${shot}-save`, () => go.click());
    // the import adds one question after the other (about 5 s each): wait up to 4 minutes
    for (
      let i = 0;
      i < 120 &&
      (await dialog(page)
        .isVisible()
        .catch(() => false));
      i++
    )
      await page.waitForTimeout(2000);
    saved = true;
    // The window closes at once and the import goes on in the background ("Adding 0/5 To Question Bank...").
    // The site then shows "Questions Added Successfully": wait for that message (cold start: minutes).
    const t1 = Date.now();
    const done = await page
      .getByText(/Questions? Added Successfully/i)
      .first()
      .waitFor({ state: "visible", timeout: 180_000 + (valid ?? 0) * 12_000 })
      .then(() => true)
      .catch(() => false);
    say(
      `${shot} | confirmation "Questions Added Successfully": ${done ? "seen" : "NOT seen"} after ${Math.round((Date.now() - t1) / 1000)} s`,
    );
    if (!done)
      note(
        `${shot}: the import gave no "Questions Added Successfully" message in time (the list is checked anyway)`,
      );
  } else
    say(`${shot} | "Save Question" is not available (disabled or missing)`);
  const still = await dialog(page)
    .isVisible()
    .catch(() => false);
  const winText = still
    ? clean(
        await dialog(page)
          .innerText()
          .catch(() => ""),
      )
    : "";
  await saveEvidence(page, `${shot}-after`);
  await closeDialogs(page);
  return { valid, invalid, invalidText, msg, saved, winText };
}

// ---------- junior faculty: add / remove him in qa_course ----------

async function setJunior(page: Page, on: boolean) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(COURSE_URL);
    if (await readyOrRelogin(page, page.getByText(/Student Activity:/).first()))
      break;
  }
  await dismissGuides(page);
  await page
    .locator("button, a, [role=tab]")
    .filter({ hasText: /^Overview$/ })
    .first()
    .click()
    .catch(() => {});
  await expect(page.getByText(/Student Activity:/).first()).toBeVisible({
    timeout: 30_000,
  });
  await dismissGuides(page);
  await page.getByRole("button", { name: "Manage faculty" }).click();
  const d = dialog(page);
  await expect(d.getByText("Manage Faculty")).toBeVisible();
  await page.waitForTimeout(1200);
  await d.getByPlaceholder(/Search by name/).fill(JUNIOR_EMAIL);
  await page.waitForTimeout(1200);
  await expect(d.getByRole("row")).toHaveCount(2);
  const tick = d
    .getByRole("row")
    .nth(1)
    .locator("input[type=checkbox]")
    .first();
  if (on) await tick.check({ force: true });
  else await tick.uncheck({ force: true });
  await act(page, `junior-${on ? "added" : "removed"}`, () =>
    d.getByRole("button", { name: "Update" }).click(),
  );
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 20_000 });
}

// ======================= Tests =======================

test("QB-00: clean start (delete any qa_qb_ leftover, note the starting numbers)", async ({
  page,
}) => {
  test.setTimeout(900_000);
  await deleteTestQuestions(page);
  await openBank(page);
  const total = await bankTotal(page);
  const mcqs = await dashboardMcqs(page);
  fs.writeFileSync(BASELINE_FILE, JSON.stringify({ total, mcqs }));
  say(
    "starting numbers: questions in the bank",
    total,
    "| dashboard Total MCQs",
    mcqs,
  );
  // After a quiet hour the site's sorting service has to wake up, and the first save is very slow (minutes).
  // One throw-away question wakes it, so the later tests measure the normal speed. The wait is written down.
  await openAddForm(page);
  await fillForm(page, GOOD(`${PREFIX}warmup`));
  const w = await saveQuestion(page, "QB-00-warmup", false, 300);
  say(
    `QB-00 | warm-up: the first save after a quiet period took ${w.secs} s (saved: ${w.ok})`,
  );
  if (!w.ok || w.secs > 20)
    note(
      `Cold start (by design, as the developer says): the first save after a quiet period ${w.ok ? `took ${w.secs} s` : "gave no answer in 300 s"}; later saves take about 3 s`,
    );
  await deleteTestQuestions(page);
  await openBank(page);
  await saveEvidence(page, "QB-00");
});

test("QB-01: an empty bank shows the empty message and Export is greyed out", async ({
  page,
}) => {
  await openBank(page);
  const base = JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"));
  test.skip(
    base.total !== 0,
    "the bank of qa_course is not empty at the start",
  );
  await expect(page.getByText("No Questions Found!")).toBeVisible();
  const search = page.getByPlaceholder("Search by question...");
  say("QB-01 | search box disabled:", await search.isDisabled());
  await page.getByRole("button", { name: "Actions" }).click();
  await page.waitForTimeout(600);
  const items = await page.getByRole("menuitem").evaluateAll((els) =>
    els.map((e) => ({
      t: (e.textContent || "").trim(),
      d:
        e.getAttribute("aria-disabled") === "true" ||
        e.hasAttribute("data-disabled"),
    })),
  );
  say("QB-01 | Actions menu:", JSON.stringify(items));
  await saveEvidence(page, "QB-01");
  const exportItem = items.find((i) => /^Export/.test(i.t));
  expect(exportItem, "there is an Export Questions item").toBeTruthy();
  expect(exportItem!.d, "Export Questions is greyed out").toBe(true);
  expect(items.find((i) => /^Add Question/.test(i.t))?.d).toBe(false);
});

test("QB-02: add a question with every field; it shows in the list with author and time", async ({
  page,
}) => {
  const before = await (async () => {
    await openBank(page);
    return bankTotal(page);
  })();
  await openAddForm(page);
  await fillForm(page, {
    vignette: `${MAIN} scenario`,
    lead: `${MAIN} lead-in`,
    options: ["qa_qb_one", "qa_qb_two", "qa_qb_three", "qa_qb_four"],
    correct: 2,
    explanation: `${MAIN} explanation`,
  });
  await saveEvidence(page, "QB-02-form");
  const r = await saveQuestion(page, "QB-02-saved");
  // The first save of a run is often very slow (60 s and more) or never answers. That is reported, then the
  // question is made again so that the other checks (and the tests after this one) still have it.
  if (!r.ok)
    note(
      `The first save was slow (cold start, by design): no pop-up after ${r.secs} s, so the question was saved again`,
    );
  if (!r.ok)
    await createQuestion(
      page,
      {
        ...GOOD(`${MAIN} lead-in`),
        vignette: `${MAIN} scenario`,
        explanation: `${MAIN} explanation`,
      },
      "QB-02-again",
    );

  await openBank(page);
  const row = rowOf(page, MAIN);
  await expect(row).toBeVisible({ timeout: 20_000 });
  const text = clean(await row.innerText());
  say("QB-02 | row:", JSON.stringify(text));
  await saveEvidence(page, "QB-02-list");
  expect(text, "the row shows the author").toMatch(/Dr\. Asad/);
  expect(text, "the row shows the time").toMatch(/just now|ago|\d{4}/i);
  expect(await bankTotal(page)).toBe(before + 1);
});

test("QB-02b (extra test): plain options are sorted alphabetically and the correct answer stays on its text", async ({
  page,
}) => {
  // correct answer = A ("qa_qb_zebra"); the other texts are NOT in alphabetical order
  const lead = `${PREFIX}order`;
  const typed = ["qa_qb_zebra", "qa_qb_apple", "qa_qb_mango", "qa_qb_cherry"];
  await createQuestion(
    page,
    { ...GOOD(lead), options: typed, correct: 0 },
    "QB-02b-saved",
  );
  await openBank(page);
  await rowOf(page, lead).getByLabel("Edit Question").click();
  await expect(page.getByText("Edit Bank Question")).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  const saved = await optBoxes(page).evaluateAll((els) =>
    els.map((e) => (e as HTMLTextAreaElement).value),
  );
  // the letters A-D: the one that looks different is the marked one
  const style = await page
    .locator("div")
    .filter({ hasText: /^[A-D]$/ })
    .evaluateAll((els) =>
      els.map((e) => {
        const cs = getComputedStyle(e);
        return `${cs.backgroundColor}|${cs.color}|${cs.borderColor}`;
      }),
    );
  await saveEvidence(page, "QB-02b-edit");
  say("QB-02b | typed order:", JSON.stringify(typed));
  say("QB-02b | saved order:", JSON.stringify(saved));
  say("QB-02b | letter styles:", JSON.stringify(style));
  const counts: Record<string, number> = {};
  style.forEach((s) => (counts[s] = (counts[s] ?? 0) + 1));
  const marked = style.findIndex((s) => counts[s] === 1);
  say("QB-02b | marked letter index (-1 = could not tell):", marked);
  const sorted = [...typed].sort((x, y) => x.localeCompare(y));
  note(
    JSON.stringify(typed) === JSON.stringify(saved)
      ? "plain options keep the typed order: they are not sorted"
      : `the options were re-ordered after saving: typed ${typed.join(", ")} -> saved ${saved.join(", ")}`,
  );
  if (marked >= 0)
    expect(
      saved[marked],
      "the marked correct answer points at another text than the one that was marked",
    ).toBe("qa_qb_zebra");
  else
    note(
      "could not tell from the page which letter is marked (look at the picture QB-02b-edit.png)",
    );
  // The developer: options are sorted, except when one of them is like "A & B" / "All of the above".
  // Before the fix of 23 Nov plain options were sorted (apple, cherry, mango, zebra); now they are not.
  expect
    .soft(
      saved,
      "plain options are no longer sorted alphabetically (the sorting stopped working)",
    )
    .toEqual(sorted);
});

test("QB-02d (extra test): options that refer to other options (A & B, None of the above) keep their meaning", async ({
  page,
}) => {
  // "A & B" means "the first and the second option": it only makes sense while those two stay on top
  const lead = `${PREFIX}refoptions`;
  const typed = ["one", "two", "A & B", "None of the above"];
  await createQuestion(
    page,
    { ...GOOD(lead), options: typed, correct: 2 },
    "QB-02d-saved",
  );
  await openBank(page);
  await rowOf(page, lead).getByLabel("Edit Question").click();
  await expect(page.getByText("Edit Bank Question")).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  const saved = await optBoxes(page).evaluateAll((els) =>
    els.map((e) => (e as HTMLTextAreaElement).value),
  );
  await saveEvidence(page, "QB-02d-edit");
  say(
    "QB-02d | typed:",
    JSON.stringify(typed),
    "| saved:",
    JSON.stringify(saved),
  );
  expect(
    saved,
    `the options were re-ordered: "A & B" now stands at position ${saved.indexOf("A & B") + 1} and no longer means the first two options`,
  ).toEqual(typed);
});

test("QB-02c (extra test): character limits (vignette 650, lead-in 200, explanation 1000, option 80)", async ({
  page,
}) => {
  await openAddForm(page);
  await page
    .getByRole("textbox", { name: /clinical scenario/ })
    .fill("v".repeat(700));
  await page
    .getByRole("textbox", { name: /actual question/ })
    .fill("l".repeat(250));
  await page
    .getByRole("textbox", { name: /clear explanation/ })
    .fill("e".repeat(1100));
  await optBoxes(page).nth(0).fill("o".repeat(100));
  const len = [
    (
      await page
        .getByRole("textbox", { name: /clinical scenario/ })
        .inputValue()
    ).length,
    (await page.getByRole("textbox", { name: /actual question/ }).inputValue())
      .length,
    (
      await page
        .getByRole("textbox", { name: /clear explanation/ })
        .inputValue()
    ).length,
    (await optBoxes(page).nth(0).inputValue()).length,
  ];
  say("QB-02c | lengths kept:", JSON.stringify(len));
  await saveEvidence(page, "QB-02c");
  expect(len).toEqual([650, 200, 1000, 80]);
  // A counter "n / limit" is expected in each box once it is nearly full: check that it is on the page.
  const t = clean(await bodyText(page));
  const counters = ["650 / 650", "200 / 200", "1000 / 1000", "80 / 80"].map(
    (c) => ({ c, seen: t.includes(c) }),
  );
  say("QB-02c | counters on the page:", JSON.stringify(counters));
  const missing = counters.filter((x) => !x.seen).map((x) => x.c);
  expect
    .soft(missing, "a box that is full shows no counter (n / limit)")
    .toEqual([]);
  if (missing.length === 0)
    note(
      "each box stops at its limit; a counter 'n / limit' shows only from 95 % of the limit, so the limit is not visible before the user gets close to it",
    );
  else
    note(
      "each box stops at its limit without a message (same as the 30-character folder name, F33)",
    );
});

test("QB-03: a question without a lead-in is refused", async ({ page }) => {
  await openBank(page);
  const before = await bankTotal(page);
  await openAddForm(page);
  await fillForm(page, { ...GOOD(PREFIX + "nolead"), lead: "" });
  const r = await refusedSave(page, "QB-03");
  expect(r.msg).toMatch(/Lead-In Is Required/i);
  expect(r.popup, "the question was saved without a lead-in").toBe(false);
  await openBank(page);
  expect(await bankTotal(page)).toBe(before);
});

test("QB-04: a question without a vignette is allowed", async ({ page }) => {
  await openBank(page);
  const before = await bankTotal(page);
  await createQuestion(
    page,
    { ...GOOD(`${PREFIX}novignette`), vignette: "" },
    "QB-04-saved",
  );
  await openBank(page);
  await expect(rowOf(page, `${PREFIX}novignette`)).toBeVisible();
  expect(await bankTotal(page)).toBe(before + 1);
  await saveEvidence(page, "QB-04-list");
});

test("QB-05a: no correct answer chosen is refused", async ({ page }) => {
  await openAddForm(page);
  await fillForm(page, { ...GOOD(PREFIX + "nocorrect"), correct: undefined });
  const r = await refusedSave(page, "QB-05a");
  expect(r.msg).toMatch(/Please Select One Correct Answer/i);
  expect(r.popup, "saved without a correct answer").toBe(false);
});

test("QB-05b: no explanation is refused", async ({ page }) => {
  await openAddForm(page);
  await fillForm(page, { ...GOOD(PREFIX + "noexpl"), explanation: "" });
  const r = await refusedSave(page, "QB-05b");
  expect(r.msg).toMatch(/Explanation & References is required/i);
  expect(r.popup, "saved without an explanation").toBe(false);
});

test("QB-05c: the correct answer is an empty option is refused", async ({
  page,
}) => {
  await openAddForm(page);
  // C is empty but marked as the correct one
  await fillForm(page, {
    ...GOOD(PREFIX + "emptycorrect"),
    options: ["one", "two", "", "four"],
    correct: 2,
  });
  const r = await refusedSave(page, "QB-05c");
  say("QB-05c | message:", r.msg);
  expect(r.popup, "saved with an empty option marked as correct").toBe(false);
  expect(r.msg.length, "the site gave no message").toBeGreaterThan(0);
});

test("QB-05d: fewer than four filled options is refused (the form always has four boxes)", async ({
  page,
}) => {
  await openAddForm(page);
  await fillForm(page, {
    ...GOOD(PREFIX + "oneoption"),
    options: ["only one", "", "", ""],
    correct: 0,
  });
  const r = await refusedSave(page, "QB-05d");
  say("QB-05d | message:", r.msg);
  expect(r.popup, "saved with a single option").toBe(false);
  expect(r.msg.length, "the site gave no message").toBeGreaterThan(0);
});

test("QB-05e: blank options (spaces only) are refused", async ({ page }) => {
  await openAddForm(page);
  await fillForm(page, {
    ...GOOD(PREFIX + "blankoptions"),
    options: ["one", "   ", "   ", "   "],
    correct: 0,
  });
  const r = await refusedSave(page, "QB-05e");
  say("QB-05e | message:", r.msg);
  expect(r.popup, "saved with options that hold only spaces").toBe(false);
});

test("QB-05f: two options with the same text are refused", async ({ page }) => {
  await openAddForm(page);
  await fillForm(page, {
    ...GOOD(PREFIX + "duplicateoptions"),
    options: ["same", "same", "three", "four"],
    correct: 2,
  });
  const r = await refusedSave(page, "QB-05f");
  say("QB-05f | message:", r.msg);
  expect(
    r.popup,
    "saved with two identical options (plan: validation message)",
  ).toBe(false);
});

test("QB-05g (extra test): the same lead-in twice (Bulk Add refuses a repeated lead-in; what does Add Question do?)", async ({
  page,
}) => {
  // Bulk Add marks a lead-in that is already in the bank "Duplicate (already exists)": does Add Question do the same?
  const lead = `${PREFIX}samelead`;
  await createQuestion(page, GOOD(lead), "QB-05g-first");
  await openAddForm(page);
  await fillForm(page, GOOD(lead));
  const r = await refusedSave(page, "QB-05g-second");
  say(
    "QB-05g | second question with the same lead-in: saved",
    r.popup,
    "| message:",
    r.msg,
  );
  if (r.popup)
    note(
      "FINDING (suggestion): Add Question saves a second question with exactly the same lead-in, while Bulk Add refuses such a row as 'Duplicate (already exists)'",
    );
  else
    note(
      "Add Question refuses a second question with the same lead-in: " + r.msg,
    );
  // clean up here: both rows (the clean-up at the end would do it too)
  await openBank(page);
  for (let i = 0; i < 2; i++) {
    if (
      !(await rowOf(page, lead)
        .isVisible()
        .catch(() => false))
    )
      break;
    await deleteRow(page, lead, `QB-05g-delete-${i + 1}`);
    await page.waitForTimeout(3000);
    await openBank(page);
  }
});

test("QB-06: add options (how many?) and remove the added ones", async ({
  page,
}) => {
  await openAddForm(page);
  const start = await optBoxes(page).count();
  const add = page.getByRole("button", { name: /add option/i }).first();
  let n = start;
  for (let i = 0; i < 12; i++) {
    if (!(await add.isVisible().catch(() => false))) break;
    if (await add.isDisabled().catch(() => false)) break;
    await add.click();
    await page.waitForTimeout(400);
    const now = await optBoxes(page).count();
    if (now === n) break;
    n = now;
  }
  say(
    `QB-06 | option boxes: started with ${start}, the most I could reach: ${n}`,
  );
  await saveEvidence(page, "QB-06-most-options");
  say(
    "QB-06 | letters on the form:",
    JSON.stringify(
      await page
        .locator("div")
        .filter({ hasText: /^[A-Z]$/ })
        .allInnerTexts(),
    ),
  );
  // the delete symbol sits at the top right of an ADDED option (only the last one, never the first four)
  const wrapOf = (i: number) =>
    optBoxes(page).nth(i).locator("xpath=ancestor::div[.//button][1]");
  const firstWrap = wrapOf(0);
  say(
    "QB-06 | buttons around option A:",
    await firstWrap.locator("button").count(),
  );
  const lastWrap = wrapOf(n - 1);
  const lastBtns = lastWrap.locator("button");
  const cnt = await lastBtns.count();
  say(`QB-06 | buttons around the last option: ${cnt}`);
  for (let i = 0; i < cnt; i++)
    say(
      `QB-06 | last option button ${i + 1}:`,
      (await lastBtns.nth(i).evaluate((e) => e.outerHTML)).slice(0, 300),
    );
  let removed = false;
  if (n > 4 && cnt >= 1) {
    const btn = lastBtns.last();
    const name =
      (await btn.getAttribute("aria-label")) || (await btn.innerText()) || "";
    note(
      `the delete symbol of an added option has ${name ? `the name "${name}"` : "NO accessible name (an icon without a label)"}`,
    );
    await btn.click().catch(() => {});
    await page.waitForTimeout(800);
    const after = await optBoxes(page).count();
    say(`QB-06 | after pressing it: ${after} boxes (was ${n})`);
    removed = after === n - 1;
    await saveEvidence(page, "QB-06-after-remove");
  }
  expect
    .soft(
      removed,
      "an added option could not be removed with its delete symbol",
    )
    .toBe(true);
  // a question with 5 options can be saved
  const lead = `${PREFIX}fiveoptions`;
  await openAddForm(page);
  await fillForm(page, {
    ...GOOD(lead),
    options: ["one", "two", "three", "four", "five"],
    correct: 4,
  });
  const r = await saveQuestion(page, "QB-06-five-saved");
  expect.soft(r.ok, "a question with five options was not saved").toBe(true);
});

test("QB-07: media upload (up to 2 files, 20 MB each, images or videos)", async ({
  page,
}) => {
  await openAddForm(page);
  const input = page.locator("input[type=file]").first();
  const counter = async () =>
    (clean(await bodyText(page)).match(/Upload \((\d+)\/(\d+)\)/) ?? [])[0] ??
    "(no counter)";
  say(
    "QB-07 | start:",
    await counter(),
    "| accept:",
    await input.getAttribute("accept"),
  );
  await input.setInputFiles("test-data/test-small.png");
  await page.waitForTimeout(2000);
  say("QB-07 | after 1 picture:", await counter());
  await input.setInputFiles("test-data/test-small.jpg");
  await page.waitForTimeout(2000);
  say("QB-07 | after a 2nd picture:", await counter());
  await saveEvidence(page, "QB-07-two-files");
  const msg3 = await act(page, "QB-07-third", () =>
    input.setInputFiles("test-data/test-small.png"),
  );
  say("QB-07 | after a 3rd picture:", await counter(), "| message:", msg3);
  expect
    .soft(await counter(), "a third file was accepted (limit is 2)")
    .toMatch(/\(2\/2\)/);
  if (msg3.length === 0)
    note(
      "FINDING (suggestion): a third file is ignored and the site says nothing (no message that only 2 are allowed)",
    );
  // a 25 MB picture: over the 20 MB limit
  await page.reload();
  await openAddForm(page);
  const input2 = page.locator("input[type=file]").first();
  const big = makeFile("qa_qb_25mb.png", 25 * 1024 * 1024);
  const msgBig = await act(page, "QB-07-25mb", () => input2.setInputFiles(big));
  const afterBig = await counter();
  say("QB-07 | 25 MB picture:", afterBig, "| message:", msgBig);
  expect
    .soft(afterBig, "a 25 MB file was accepted (limit is 20 MB)")
    .toMatch(/\(0\//);
  expect
    .soft(
      msgBig,
      'a 25 MB file gives no message like "... exceeds 20MB limit."',
    )
    .toMatch(/20\s*MB/i);
  // a text file: wrong type
  const msgTxt = await act(page, "QB-07-txt", () =>
    input2.setInputFiles("test-data/test-wrong-type.txt"),
  );
  const afterTxt = await counter();
  say("QB-07 | text file:", afterTxt, "| message:", msgTxt);
  if (!/\(0\//.test(afterTxt))
    note(
      `FINDING (suggestion): a .txt file is listed as "Unsupported" but it still takes one of the 2 media slots (${afterTxt})`,
    );
});

test("QB-07b (extra test): a .txt file marked 'Unsupported' is not saved with the question", async ({
  page,
}) => {
  const lead = `${PREFIX}media`;
  await openAddForm(page);
  await fillForm(page, GOOD(lead));
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("test-data/test-wrong-type.txt");
  await page.waitForTimeout(2000);
  const t = clean(await bodyText(page));
  say("QB-07b | media area:", t.match(/Upload \(\d\/\d\).{0,80}/)?.[0]);
  await saveEvidence(page, "QB-07b-form");
  const r = await refusedSave(page, "QB-07b");
  say("QB-07b | saved:", r.popup, "| message:", r.msg);
  if (r.popup)
    note(
      "FINDING (question for the developer): the question was saved although one file in the list is marked 'Unsupported'; is that file kept or dropped?",
    );
});

test("QB-08: AI Feedback gives feedback and the page keeps working", async ({
  page,
}) => {
  await openAddForm(page);
  await fillForm(page, GOOD(`${PREFIX}aifeedback`));
  const before = await lines(page);
  const t0 = Date.now();
  await page.getByRole("button", { name: "AI Feedback" }).click();
  // wait for something new on the page (up to 60 s)
  let added: string[] = [];
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(2000);
    added = [...(await lines(page))].filter((l) => !before.has(l));
    if (added.length > 0 && i >= 2) break;
  }
  say(
    `QB-08 | after ${Math.round((Date.now() - t0) / 1000)} s new text:`,
    JSON.stringify(added.slice(0, 15)),
  );
  await saveEvidence(page, "QB-08");
  expect(added.length, "AI Feedback showed nothing in 60 s").toBeGreaterThan(0);
  // nothing was saved by pressing AI Feedback
  await openBank(page);
  expect
    .soft(
      await rowOf(page, "aifeedback")
        .isVisible()
        .catch(() => false),
      "AI Feedback saved the question",
    )
    .toBe(false);
});

test("QB-09: edit a question, then delete it (with a confirmation)", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await ensureMain(page);
  const before = await bankTotal(page);
  // edit the main question
  await rowOf(page, MAIN).getByLabel("Edit Question").click();
  await expect(page.getByText("Edit Bank Question")).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  const lead = page.getByRole("textbox", { name: /actual question/ });
  await lead.fill(`${MAIN} lead-in EDITED`);
  await saveEvidence(page, "QB-09-edit-form");
  const t0 = Date.now();
  await act(page, "QB-09-update", () =>
    page.getByRole("button", { name: /^Update/ }).click(),
  );
  // the update takes a while: look at the list every 10 s for up to 90 s
  let shown = false;
  for (let i = 0; i < 9 && !shown; i++) {
    await page.waitForTimeout(10_000);
    await openBank(page);
    shown = (await bodyText(page)).includes("EDITED");
  }
  say(
    `QB-09 | the edited name ${shown ? "showed in the list" : "did NOT show"} (waited ${Math.round((Date.now() - t0) / 1000)} s)`,
  );
  await saveEvidence(page, "QB-09-list-after-edit");
  expect(shown, "the edited lead-in is not in the list after 90 s").toBe(true);
  expect(await bankTotal(page)).toBe(before);

  // delete: first close the confirmation with the X (the question must stay), then really delete
  await rowOf(page, "EDITED").getByLabel("Delete Question").click();
  await page.waitForTimeout(800);
  await closeDialogs(page);
  await expect(rowOf(page, "EDITED")).toBeVisible();
  const msg = await deleteRow(page, "EDITED", "QB-09-delete");
  expect(msg).toMatch(/Question Deleted Successfully/i);
  await openBank(page);
  await expect(page.getByText("EDITED")).toHaveCount(0);
  await expect
    .poll(
      async () => {
        await openBank(page);
        return bankTotal(page);
      },
      { timeout: 60_000, intervals: [5000] },
    )
    .toBe(before - 1);
  await saveEvidence(page, "QB-09-after-delete");
});

test("QB-09b (extra test): the question page (Bookmark, Add Tag, Prev / Next) and Manual Review", async ({
  page,
}) => {
  // a question for this test
  await createQuestion(page, GOOD(`${PREFIX}page`), "QB-09b-created");
  await openBank(page);
  const link = rowOf(page, `${PREFIX}page`).locator('[data-field="leadin"]');
  await link.click();
  await page.waitForTimeout(3000);
  await dismissGuides(page);
  say("QB-09b | question page:", page.url());
  const text = clean(await bodyText(page));
  await saveEvidence(page, "QB-09b-question-page");
  expect(page.url()).toMatch(/question-bank\//);
  expect(text).toContain(`${PREFIX}page scenario`);
  expect(text).toContain("No reviews yet");
  await page.getByRole("button", { name: "Actions" }).click();
  const items = await page.getByRole("menuitem").allInnerTexts();
  say("QB-09b | Actions menu:", JSON.stringify(items));
  await saveEvidence(page, "QB-09b-actions");
  await page.keyboard.press("Escape");
  expect.soft(items.join(" ")).toMatch(/Add Tag/);
  expect.soft(items.join(" ")).toMatch(/Edit Question/);
  // Bookmark: on, then off again
  const bm = page.getByRole("button", { name: /bookmark/i }).first();
  const label1 = await bm.getAttribute("aria-label");
  await bm.click();
  await page.waitForTimeout(1500);
  const label2 = await page
    .getByRole("button", { name: /bookmark/i })
    .first()
    .getAttribute("aria-label");
  say(`QB-09b | bookmark label: "${label1}" -> "${label2}"`);
  expect.soft(label2).not.toBe(label1);
  await page
    .getByRole("button", { name: /bookmark/i })
    .first()
    .click();
  await page.waitForTimeout(1500);
  // Manual Review page
  await openBank(page);
  await rowOf(page, `${PREFIX}page`).getByLabel("Manual Review").click();
  await page.waitForTimeout(3000);
  await dismissGuides(page);
  const mr = clean(await bodyText(page));
  say(
    "QB-09b | manual review page:",
    page.url(),
    JSON.stringify(mr.slice(0, 500)),
  );
  await saveEvidence(page, "QB-09b-manual-review");
  expect(page.url()).toMatch(/manual-review/);
  expect(mr).toContain("Manual Review");
  expect(mr).toContain(`${PREFIX}page scenario`);
  const save = page.getByRole("button", { name: "Save Review" });
  say(
    "QB-09b | Save Review disabled before a flaw is picked:",
    await save.isDisabled(),
  );
  // Prev / Next with several questions in the bank
  const urlBefore = page.url();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.waitForTimeout(2500);
  say(
    "QB-09b | after Next on the manual review page:",
    page.url(),
    "| changed:",
    page.url() !== urlBefore,
  );
});

test("QB-10: Bulk Add with a valid .csv, .xlsx and .docx file", async ({
  page,
}) => {
  test.setTimeout(900_000);
  await openBank(page);
  // the template button
  await bankAction(page, /Bulk Add/);
  const tpl = dialog(page).getByRole("button", { name: /template/i });
  say(
    "QB-10 | Download Template button visible:",
    await tpl.isVisible().catch(() => false),
  );
  if (await tpl.isVisible().catch(() => false)) {
    const dl = page
      .waitForEvent("download", { timeout: 30_000 })
      .catch(() => null);
    await tpl.click();
    const d = await dl;
    say(
      "QB-10 | template download:",
      d ? d.suggestedFilename() : "nothing arrived in 30 s",
    );
  }
  await closeDialogs(page);

  const check = async (label: string, file: string, expected: number) => {
    await openBank(page);
    const before = await bankTotal(page);
    const r = await bulkUpload(page, file, `QB-10-${label}`, label === "docx");
    const after = await waitTotal(
      page,
      before + (r.saved ? (r.valid ?? 0) : 0),
      150,
    );
    say(
      `QB-10 | ${label}: valid ${r.valid}, invalid ${r.invalid}, saved ${r.saved}, bank ${before} -> ${after}`,
    );
    await saveEvidence(page, `QB-10-${label}-list`);
    expect
      .soft(
        r.valid,
        `${label}: valid rows (expected ${expected}); reasons: ${r.invalidText.slice(0, 300)}`,
      )
      .toBe(expected);
    expect
      .soft(after - before, `${label}: questions added to the bank`)
      .toBe(r.saved ? (r.valid ?? 0) : 0);
    return { r, added: after - before };
  };

  // Is the Correct column the option text or the letter? Try the text first (the export writes it so).
  const text = await check(
    "csv-text",
    makeCsv("qa_bulk_text.csv", BULK_HEAD, bulkRows("qa_qb_bulkt_", 3, "text")),
    3,
  );
  const letter = await check(
    "csv-letter",
    makeCsv(
      "qa_bulk_letter.csv",
      BULK_HEAD,
      bulkRows("qa_qb_bulkl_", 3, "letter"),
    ),
    0,
  );
  expect
    .soft(letter.r.invalidText, "csv-letter: the Invalid tab gives a reason")
    .toMatch(/not found in options/i);
  if (
    letter.r.invalidText.length &&
    !/No valid Questions found/i.test(letter.r.msg + letter.r.invalidText)
  )
    note("the first screen does not say why");
  const as: CorrectAs =
    text.r.valid === 3 ? "text" : letter.r.valid === 3 ? "letter" : "text";
  fs.writeFileSync(FORMAT_FILE, JSON.stringify({ correctAs: as }));
  note(
    `Bulk Add: the Correct column is accepted as ${text.r.valid === 3 ? "the option TEXT" : ""}${text.r.valid === 3 && letter.r.valid === 3 ? " and also as " : ""}${letter.r.valid === 3 ? "a LETTER" : ""}`,
  );

  await check(
    "xlsx",
    await makeXlsx("qa_bulk.xlsx", bulkRows("qa_qb_bulkx_", 3, as)),
    3,
  );
  // Word format: "Numbered questions (1. 2. 3.) with lettered options (A. B. C.). Mark the correct answer in red."
  // The files are in sample/peered-qb-scenarios/ (see its README.txt).
  const wordCases = [
    {
      f: "05_valid_docx_made_in_word_3_questions.docx",
      what: "made in real Word (numbered list, options nested, answer in red)",
      total: 3,
      save: true,
    },
    {
      f: "30_docx_typed_numbers_made_by_script.docx",
      what: "numbers typed by hand (1. 2. 3.), options not nested",
      total: 2,
      save: false,
    },
    {
      f: "34_docx_5_questions_one_not_indented.docx",
      what: "5 questions, question 3 not built as a list",
      total: 5,
      save: false,
    },
  ];
  for (const [i, c] of wordCases.entries()) {
    await openBank(page);
    const before = await bankTotal(page);
    const r = await bulkUpload(
      page,
      sample(c.f),
      `QB-10-${c.f}`,
      i === 0,
      c.save,
    );
    const after = c.save
      ? await waitTotal(page, before + (r.valid ?? 0), 150)
      : before;
    const seen = (r.valid ?? 0) + (r.invalid ?? 0);
    say(
      `QB-10 | ${c.f} (${c.what}): valid ${r.valid}, invalid ${r.invalid}, saved ${r.saved}, bank ${before} -> ${after}; message ${JSON.stringify(r.msg)}`,
    );
    if (i === 0) {
      expect.soft(r.valid, `${c.f}: valid questions`).toBe(c.total);
      expect
        .soft(after - before, `${c.f}: questions added to the bank`)
        .toBe(r.saved ? (r.valid ?? 0) : 0);
    } else {
      // every question of the file must be either valid or listed as invalid; none may disappear
      expect
        .soft(
          seen,
          `Word file (${c.what}): the file has ${c.total} questions but the window accounts for ${seen} (valid ${r.valid}, invalid ${r.invalid}); ${r.msg}`,
        )
        .toBe(c.total);
    }
  }
});

test("QB-11: Bulk Add with bad rows, a missing column, an empty file, headers only, a wrong type", async ({
  page,
}) => {
  test.setTimeout(900_000);
  const as = readFormat();
  const head = BULK_HEAD;
  const noCorrect = head.filter((h) => h !== "Correct");
  const cases: { file: string; what: string; valid: number }[] = [
    {
      file: makeCsv("qa_bulk_bad_rows.csv", head, [
        bulkRow("qa_qb_bad_ok question", as),
        bulkRow("", as), // no lead-in
        bulkRow("qa_qb_bad_nocorrect question", as, {
          correct: "nothing like an option",
        }),
        bulkRow("qa_qb_bad_oneopt question", as, {
          opts: ["only one", "", "", ""],
        }),
      ]),
      what: "1 good row, 3 bad rows reported",
      valid: 1,
    },
    {
      // Add Question requires the explanation (red star); Bulk Add does not ask for it.
      file: makeCsv("qa_bulk_no_explanation.csv", head, [
        bulkRow("qa_qb_noexpl question", as, { explanation: "" }),
      ]),
      what: "a row without the explanation (required in Add Question)",
      valid: 0,
    },
    {
      file: makeCsv("qa_bulk_missing_column.csv", noCorrect, [
        bulkRow("qa_qb_nocol question", as).filter((_, i) => i !== 4),
      ]),
      what: "the column Correct is missing",
      valid: 0,
    },
    { file: makeFile("qa_bulk_empty.csv", 0), what: "empty file", valid: 0 },
    {
      file: makeCsv("qa_bulk_headers_only.csv", head, []),
      what: "headers only",
      valid: 0,
    },
    {
      file: makeFile("qa_bulk_wrong_type.txt", 40),
      what: "wrong type (.txt)",
      valid: 0,
    },
  ];
  for (const c of cases) {
    await openBank(page);
    const before = await bankTotal(page);
    const r = await bulkUpload(page, c.file, `QB-11-${path.basename(c.file)}`);
    const after = await waitTotal(
      page,
      before + (r.saved ? (r.valid ?? 0) : 0),
      150,
    );
    say(
      `QB-11 | ${c.what}: valid ${r.valid}, invalid ${r.invalid}, added ${after - before}; message ${JSON.stringify(r.msg)}; window ${JSON.stringify(r.winText.slice(0, 300))}`,
    );
    expect.soft(r.valid ?? 0, `${c.what}: valid rows`).toBe(c.valid);
    expect.soft(after - before, `${c.what}: questions added`).toBe(c.valid);
    expect
      .soft(
        r.msg.length +
          r.winText.length +
          r.invalidText.length +
          (r.invalid ?? 0),
        `${c.what}: the site said nothing about the file`,
      )
      .toBeGreaterThan(0);
  }
});

// Every Bulk Add sample file, one by one. Nothing is saved (so there is nothing to clean up).
// The expected numbers for each file are in the sample README.
type Scn = {
  f: string;
  valid?: number;
  invalid?: number;
  toast?: RegExp; // a message the site must show instead of the Valid / Invalid tabs
  reason?: RegExp; // must appear on the Invalid tab
  finding?: { re: RegExp; where: "reason" | "window"; text: string }; // written down when it matches
  observe?: string; // always written down
  mustShow?: string; // text that has to appear unchanged in the Valid tab
};
const SCENARIOS: Scn[] = [
  { f: "01_valid_csv_all_columns.csv", valid: 4, invalid: 0 },
  { f: "03_valid_xlsx_template_5_questions.xlsx", valid: 5, invalid: 0 },
  { f: "04_valid_xls_old_excel_format.xls", valid: 5, invalid: 0 },
  {
    f: "10_csv_letter_in_correct.csv",
    valid: 0,
    invalid: 1,
    reason: /not found in options/i,
  },
  {
    f: "11_csv_one_good_three_bad_rows.csv",
    valid: 1,
    invalid: 3,
    reason:
      /(?=.*Missing lead)(?=.*not found in options)(?=.*At least 4 options)/i,
  },
  {
    f: "13_csv_missing_correct_column.csv",
    toast: /Missing columns?:?\s*correct/i,
  },
  { f: "14_csv_headers_only.csv", toast: /No data found/i },
  { f: "15_csv_empty_zero_bytes.csv", toast: /No data found/i },
  { f: "16_wrong_type.txt", toast: /Invalid file type/i },
  {
    f: "17_csv_two_options_with_same_text.csv",
    valid: 0,
    invalid: 1,
    reason: /Duplicate options/i,
  },
  {
    f: "18_csv_same_question_twice.csv",
    valid: 1,
    invalid: 1,
    reason: /repeated in file/i,
  },
  {
    f: "19_csv_text_over_the_limits.csv",
    valid: 1,
    invalid: 0,
    observe:
      "FINDING (suggestion): Bulk Add accepts a lead-in of 220, a vignette of 700, an explanation of 1100 and an option of 90 characters; the Add Question form stops at 200 / 650 / 1000 / 80",
  },
  {
    f: "20_csv_special_characters.csv",
    valid: 1,
    invalid: 0,
    mustShow: "café",
  },
  { f: "22_csv_lowercase_headers.csv", valid: 1, invalid: 0 },
  { f: "23_csv_extra_unknown_column.csv", valid: 1, invalid: 0 },
  {
    f: "24_csv_correct_differs_by_case_and_spaces.csv",
    valid: 0,
    invalid: 1,
    reason: /not found in options/i,
    observe:
      "observation: Correct must match the option letter for letter (capital letters count); spaces around the text are ignored",
  },
  { f: "26_csv_201_rows_over_the_200_limit.csv", toast: /Too many questions/i },
  { f: "27_csv_six_options_a_to_f.csv", valid: 1, invalid: 0 },
  {
    f: "28_csv_only_three_options.csv",
    valid: 0,
    invalid: 1,
    reason: /At least 4 options/i,
  },
  // Word files
  {
    f: "31_docx_flat_options_not_nested.docx",
    valid: 0,
    invalid: 2,
    reason: /Missing correct/i,
  },
  {
    f: "32_docx_no_red_answer.docx",
    valid: 0,
    invalid: 3,
    reason: /Missing correct/i,
  },
  {
    f: "33_docx_two_red_answers_in_one_question.docx",
    valid: 2,
    invalid: 1,
    finding: {
      re: /Missing correct/i,
      where: "reason",
      text: "FINDING (Low): a question with two red answers is listed Invalid with the reason 'Missing correct', which is the wrong reason (it has two correct answers)",
    },
  },
  {
    f: "35_docx_answer_in_bold_not_red.docx",
    valid: 3,
    invalid: 0,
    observe:
      "observation: a Word answer in BOLD is accepted as the correct answer (the window only talks about red)",
  },
  {
    f: "36_docx_answer_in_blue_not_red.docx",
    valid: 3,
    invalid: 0,
    observe:
      "observation: a Word answer in BLUE is accepted as the correct answer (any colour except black and white works, not only red)",
  },
  { f: "37_docx_script_made_real_list_red_answer.docx", valid: 3, invalid: 0 },
];

test("QB-11b (extra test): every Bulk Add sample file, one by one (nothing is saved)", async ({
  page,
}) => {
  test.setTimeout(3_000_000);
  // QB-10 saved the Word file 05 (questions qa_qb_word_1 .. 3). Files 32 and 33 use the same lead-ins, so every row would be
  // reported as a duplicate instead of showing its own reason: delete those three first.
  await openBank(page);
  const canSearch = await page
    .getByPlaceholder("Search by question...")
    .isEnabled()
    .catch(() => false); // greyed out when the bank is empty
  for (let i = 0; canSearch && i < 5; i++) {
    const row = await searchRow(page, "qa_qb_word_");
    if (!(await row.isVisible().catch(() => false))) break;
    await row.getByLabel("Delete Question").click();
    await page.waitForTimeout(800);
    await dialog(page)
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await page.waitForTimeout(3500);
  }
  for (const c of SCENARIOS) {
    let file = "";
    try {
      file = sample(c.f);
    } catch {
      expect
        .soft(
          false,
          `${c.f}: the sample file was not found under sample/ (unzip peered-qb-scenarios.zip and peered-qb-scenarios-extra.zip there)`,
        )
        .toBe(true);
      continue;
    }
    const r = await bulkUpload(
      page,
      file,
      `QB-11b-${c.f.slice(0, 2)}`,
      false,
      false,
    );
    say(
      `QB-11b | ${c.f}: valid ${r.valid}, invalid ${r.invalid}; message ${JSON.stringify(r.msg)}; reasons ${JSON.stringify(r.invalidText.slice(0, 300))}`,
    );
    if (c.toast) {
      expect
        .soft(
          r.msg + " " + r.winText,
          `${c.f}: expected a message like ${c.toast}`,
        )
        .toMatch(c.toast);
      expect
        .soft(r.valid, `${c.f}: the Valid / Invalid tabs should not be shown`)
        .toBeNull();
    }
    if (c.valid !== undefined)
      expect.soft(r.valid ?? 0, `${c.f}: valid rows`).toBe(c.valid);
    if (c.invalid !== undefined)
      expect.soft(r.invalid ?? 0, `${c.f}: invalid rows`).toBe(c.invalid);
    if (c.reason)
      expect
        .soft(r.invalidText, `${c.f}: reason on the Invalid tab`)
        .toMatch(c.reason);
    if (c.mustShow) {
      const shown =
        r.msg.includes(c.mustShow) || r.winText.includes(c.mustShow);
      expect
        .soft(
          shown,
          `${c.f}: the text "${c.mustShow}" (accent / Urdu / emoji in a CSV file) is shown garbled in the Valid tab`,
        )
        .toBe(true);
    }
    if (c.finding && c.finding.re.test(r.invalidText)) note(c.finding.text);
    if (c.observe) note(c.observe);
  }
  // the 11.5 MB file: the window says "Max 10MB"; write down what the site does
  try {
    const big = sample("21_csv_over_10MB.csv");
    const r = await bulkUpload(page, big, "QB-11b-21", false, false);
    say(
      "QB-11b | 21_csv_over_10MB.csv: valid",
      r.valid,
      "invalid",
      r.invalid,
      "message",
      JSON.stringify(r.msg),
    );
    expect
      .soft(
        r.msg.length + r.winText.length + (r.valid ?? 0) + (r.invalid ?? 0),
        "the 11.5 MB file: the site said nothing",
      )
      .toBeGreaterThan(0);
    // the refusal comes some seconds after the file is chosen: "File Is Too Large To Process. Please Split It Into Smaller Batches..."
    // the message may already have been caught by bulkUpload (it disappears after a few seconds)
    const refused =
      /too large to process/i.test(r.msg + " " + r.winText) ||
      (await page
        .getByText(/too large to process/i)
        .first()
        .waitFor({ state: "visible", timeout: 90_000 })
        .then(() => true)
        .catch(() => false));
    say(
      "QB-11b | 21_csv_over_10MB.csv: the 'too large' message came:",
      refused,
    );
    expect
      .soft(
        refused,
        "the 11.5 MB file: no 'File is too large to process' message came",
      )
      .toBe(true);
    note(
      `11.5 MB file (window says Max 10MB): refused with a message: ${refused}; valid ${r.valid}, invalid ${r.invalid}`,
    );
  } catch (e) {
    note(
      `21_csv_over_10MB.csv was not run: ${(e as Error).message.slice(0, 120)}`,
    );
  }
});

test("QB-11c (extra test): the same file twice: the second time every lead-in is a duplicate", async ({
  page,
}) => {
  test.setTimeout(900_000);
  const file = sample("02_valid_csv_minimal_columns.csv"); // 3 questions: qa_qb_bulk_1 .. 3
  await openBank(page);
  const before = await bankTotal(page);
  const first = await bulkUpload(page, file, "QB-11c-first");
  const mid = await waitTotal(page, before + (first.valid ?? 0), 150);
  say("QB-11c | first upload: valid", first.valid, "bank", before, "->", mid);
  expect.soft(first.valid, "first upload: valid rows").toBe(3);
  expect.soft(mid - before, "first upload: questions added").toBe(3);
  const second = await bulkUpload(page, file, "QB-11c-second", false, false);
  say(
    "QB-11c | second upload: valid",
    second.valid,
    "invalid",
    second.invalid,
    "| reasons",
    JSON.stringify(second.invalidText.slice(0, 300)),
  );
  expect
    .soft(
      second.valid ?? 0,
      "second upload: valid rows (all three lead-ins are already in the bank)",
    )
    .toBe(0);
  expect.soft(second.invalid, "second upload: invalid rows").toBe(3);
  expect
    .soft(second.invalidText, "second upload: reason on the Invalid tab")
    .toMatch(/already exists/i);
});

test("QB-12: Export Questions gives a file that matches the bank", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await ensureMain(page);
  const total = await bankTotal(page);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.waitForTimeout(600);
  const dlp: Promise<Download | null> = page
    .waitForEvent("download", { timeout: 60_000 })
    .catch(() => null);
  const msg = await act(page, "QB-12", () =>
    page.getByRole("menuitem", { name: /^Export/ }).click(),
  );
  const d = await dlp;
  expect(d, `no file arrived in 60 s. Messages: ${msg}`).not.toBeNull();
  const p = test.info().outputPath(d!.suggestedFilename());
  await d!.saveAs(p);
  const size = fs.statSync(p).size;
  say(
    "QB-12 | file:",
    d!.suggestedFilename(),
    size,
    "bytes; bank holds",
    total,
  );
  let cells: string[] = [];
  let rowCount = 0;
  if (/\.xlsx$/i.test(p)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(p);
    wb.eachSheet((ws) => {
      ws.eachRow((r, n) => {
        if (n === 1) say("QB-12 | header:", JSON.stringify(r.values));
        else rowCount++;
        r.eachCell((c) => cells.push(String(c.value ?? "")));
      });
    });
  } else {
    const t = fs.readFileSync(p, "utf8");
    cells = [t];
    rowCount = t.split("\n").filter((l) => l.trim()).length - 1;
  }
  say("QB-12 | rows in the file:", rowCount);
  const all = cells.join(" | ");
  expect.soft(all, "the export holds the main question").toContain(MAIN);
  expect
    .soft(rowCount, "rows in the export against questions in the bank")
    .toBe(total);
});

test("QB-12b (extra test): a question with six options is exported with all six", async ({
  page,
}) => {
  test.setTimeout(420_000);
  const lead = `${PREFIX}sixoptions`;
  await createQuestion(
    page,
    {
      ...GOOD(lead),
      options: ["o1", "o2", "o3", "o4", "o5", "o6"],
      correct: 5,
    },
    "QB-12b-saved",
  );
  await openBank(page);
  await page.getByRole("button", { name: "Actions" }).click();
  await page.waitForTimeout(600);
  const dlp = page
    .waitForEvent("download", { timeout: 60_000 })
    .catch(() => null);
  await page.getByRole("menuitem", { name: /^Export/ }).click();
  const d = await dlp;
  expect(d, "no file arrived in 60 s").not.toBeNull();
  const p = test.info().outputPath(d!.suggestedFilename());
  await d!.saveAs(p);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(p);
  let header: unknown[] = [];
  let mine: unknown[] = [];
  wb.eachSheet((ws) =>
    ws.eachRow((r, n) => {
      if (n === 1) header = r.values as unknown[];
      if (String(r.getCell(5).value ?? "").includes(lead))
        mine = r.values as unknown[];
    }),
  );
  say("QB-12b | header:", JSON.stringify(header));
  say("QB-12b | the row of the six-option question:", JSON.stringify(mine));
  expect
    .soft(JSON.stringify(mine), "the sixth option is missing from the export")
    .toContain("o6");
  expect
    .soft(JSON.stringify(header), "the export has no column F")
    .toContain('"F"');
});

test("QB-13: search, select all, sorting and paging", async ({ page }) => {
  test.setTimeout(600_000);
  // 12 more questions, so there are two pages (10 per page)
  const csv = makeCsv(
    "qa_bulk_page.csv",
    BULK_HEAD,
    bulkRows("qa_qb_page_", 12, readFormat()),
  );
  await openBank(page);
  const before = await bankTotal(page);
  await bulkUpload(page, csv, "QB-13-bulk12");
  const total = await waitTotal(page, before + 12);
  say("QB-13 | total now:", total, "(was", before + ")");
  expect(total, "the 12 questions were not imported").toBe(before + 12);
  // paging
  const pageText = clean(await bodyText(page));
  say("QB-13 | paging line:", pageText.match(/Rows per page.{0,40}/)?.[0]);
  expect(await gridRows(page).count(), "rows on page 1").toBe(10);
  await page.getByLabel("Go to next page").click();
  await page.waitForTimeout(1500);
  const rows2 = await gridRows(page).count();
  say("QB-13 | rows on page 2:", rows2);
  expect(rows2, "rows on page 2").toBe(Math.min(10, total - 10));
  await saveEvidence(page, "QB-13-page2");
  await page.getByLabel("Go to previous page").click();
  await page.waitForTimeout(1000);
  // search
  const search = page.getByPlaceholder("Search by question...");
  await search.fill("qa_qb_page_07");
  await page.waitForTimeout(2500);
  say(
    "QB-13 | search 'qa_qb_page_07' gave rows:",
    await gridRows(page).count(),
  );
  await saveEvidence(page, "QB-13-search");
  expect.soft(await gridRows(page).count()).toBe(1);
  await search.fill("QA_QB_PAGE_07");
  await page.waitForTimeout(2500);
  expect
    .soft(await gridRows(page).count(), "search with capital letters")
    .toBe(1);
  await search.fill("zzz_no_such_question_zzz");
  await page.waitForTimeout(2500);
  const none = clean(await bodyText(page)).match(
    /No Results Found.{0,60}/,
  )?.[0];
  say("QB-13 | no match message:", none);
  await saveEvidence(page, "QB-13-search-none");
  expect.soft(none, "no 'No Results Found' message").toBeTruthy();
  await search.fill("");
  await page.waitForTimeout(2000);
  // select all (looks at what it says; presses nothing that deletes)
  const all = page.locator('input[type="checkbox"]').first();
  await all.check({ force: true });
  await page.waitForTimeout(1000);
  const sel = clean(await bodyText(page)).match(/\d+ rows? selected/)?.[0];
  say("QB-13 | after Select all:", sel);
  await saveEvidence(page, "QB-13-select-all");
  expect.soft(sel).toBeTruthy();
  await all.uncheck({ force: true });
  // sort by the Question column, both ways
  const head = page
    .locator(".MuiDataGrid-columnHeader")
    .filter({ hasText: /^Question$/ })
    .first();
  const names = async () =>
    (await gridRows(page).locator('[data-field="leadin"]').allInnerTexts()).map(
      (s) => s.trim(),
    );
  const byAz = (a: string, b: string) =>
    a.localeCompare(b, "en", { sensitivity: "base" });
  // Click the header three times. After every click the arrow on the header (aria-sort) says what the site
  // means ("ascending", "descending" or none) and the rows must follow it.
  for (let click = 1; click <= 3; click++) {
    await head.click();
    await page.waitForTimeout(1500);
    const dir = (await head.getAttribute("aria-sort")) ?? "none";
    const rows = await names();
    const az = JSON.stringify(rows) === JSON.stringify([...rows].sort(byAz));
    const za =
      JSON.stringify(rows) ===
      JSON.stringify([...rows].sort((x, y) => byAz(y, x)));
    say(
      `QB-13 | Question header, click ${click}: arrow "${dir}" | rows A to Z: ${az}, Z to A: ${za} | first rows ${JSON.stringify(rows.slice(0, 3))}`,
    );
    await saveEvidence(page, `QB-13-sorted-${click}`);
    if (dir === "ascending")
      expect
        .soft(
          az,
          `click ${click}: the arrow says ascending but the rows are not A to Z`,
        )
        .toBe(true);
    if (dir === "descending")
      expect
        .soft(
          za,
          `click ${click}: the arrow says descending but the rows are not Z to A`,
        )
        .toBe(true);
  }
  // the site remembers the sorting: leave the list unsorted for the tests that come after this one
  for (
    let i = 0;
    i < 3 && ((await head.getAttribute("aria-sort")) ?? "none") !== "none";
    i++
  ) {
    await head.click();
    await page.waitForTimeout(1000);
  }
});

test("QB-14: the counts agree (list, tab badge, header badge, overview tiles, dashboard)", async ({
  page,
}) => {
  await openBank(page);
  const total = await bankTotal(page);
  const tabBadge = Number(
    (clean(await bodyText(page)).match(/Question Bank (\d+) Watch Guide/) ??
      [])[1],
  );
  const c = { ...(await courseNumbers(page)), tabBadge };
  const base = JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"));
  const mcqs = await dashboardMcqs(page);
  say(
    "QB-14 | list:",
    total,
    "| course page:",
    JSON.stringify(c),
    "| dashboard Total MCQs:",
    mcqs,
    "(was",
    base.mcqs + ")",
  );
  await saveEvidence(page, "QB-14-dashboard");
  expect.soft(c.badge, "header badge").toBe(total);
  expect.soft(c.tabBadge, "number on the Question Bank tab").toBe(total);
  expect.soft(c.bankTile, "Bank Questions tile").toBe(total);
  expect.soft(c.totalTile, "Total Questions tile").toBe(total);
  expect
    .soft(mcqs, "dashboard Total MCQs")
    .toBe(base.mcqs + total - base.total);
  note('the header badge reads "N Questions" also when N is 1 (wording)');
});

test("QB-15 (extra test): a double-click on Save makes one question", async ({
  page,
}) => {
  await openBank(page);
  const before = await bankTotal(page);
  await openAddForm(page);
  await fillForm(page, GOOD(`${PREFIX}doubleclick`));
  await saveQuestion(page, "QB-15", true);
  await page.waitForTimeout(8000);
  await openBank(page);
  const total = await bankTotal(page);
  await page
    .getByPlaceholder("Search by question...")
    .fill(`${PREFIX}doubleclick`);
  await page.waitForTimeout(3000);
  const hits = await gridRows(page).count();
  say(
    "QB-15 | questions named qa_qb_doubleclick:",
    hits,
    "| total",
    total,
    "(was",
    before + ")",
  );
  expect(
    total - before,
    "a double-click saved the question more than once",
  ).toBe(1);
  expect(hits, "a double-click saved the question more than once").toBe(1);
});

test("QB-16 (extra test): a junior faculty and the Question Bank", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  test.skip(
    !JUNIOR_EMAIL || !fs.existsSync(JUNIOR_AUTH),
    "TEST_FACULTY3_EMAIL or .auth/faculty3.json is missing",
  );
  await setJunior(page, true);
  const { context, page: j } = await openAs(
    browser,
    JUNIOR_AUTH,
    `${COURSE_URL}?tab=question-bank`,
    {
      email: JUNIOR_EMAIL,
      password: process.env.TEST_FACULTY3_PASSWORD ?? "",
    },
  );
  try {
    await j.waitForTimeout(5000);
    await dismissGuides(j);
    await j
      .getByRole("tab", { name: "Question Bank" })
      .click()
      .catch(() => {});
    await j.waitForTimeout(4000);
    say("QB-16 | the junior's address:", j.url());
    await saveEvidence(j, "QB-16-list");
    // his Actions menu: a junior faculty can add, bulk add and export (the developer's rule, seen by hand)
    await j
      .getByRole("button", { name: "Actions" })
      .click()
      .catch(() => {});
    await j.waitForTimeout(700);
    const items = await j
      .getByRole("menuitem")
      .evaluateAll((els) =>
        els.map((e) => ({
          t: (e.textContent || "").trim(),
          d:
            e.getAttribute("aria-disabled") === "true" ||
            e.hasAttribute("data-disabled"),
        })),
      );
    say("QB-16 | the junior's Actions menu:", JSON.stringify(items));
    await saveEvidence(j, "QB-16-actions");
    await j.keyboard.press("Escape");
    for (const w of [/^Add Question/, /^Bulk Add/, /^Export/])
      expect
        .soft(
          items.some((i) => w.test(i.t) && !i.d),
          `the junior's Actions menu has no working ${w}`,
        )
        .toBe(true);

    // the junior adds a question (it is deleted by QB-16c, and by the clean-up if a test stops before)
    await j.goto(`${COURSE_URL}/add-question`);
    await expect(j.getByText("Add Bank Question").first()).toBeVisible({
      timeout: 30_000,
    });
    await dismissGuides(j);
    await fillForm(j, GOOD(`${PREFIX}junior`));
    const r = await saveQuestion(j, "QB-16-junior-saved");
    expect(r.ok, "the junior could not save a question").toBe(true);

    // what the junior has on each row
    await j.goto(`${COURSE_URL}?tab=question-bank`);
    await j.waitForTimeout(6000);
    await dismissGuides(j);
    await j
      .getByRole("tab", { name: "Question Bank" })
      .click()
      .catch(() => {});
    await j.waitForTimeout(4000);
    const rows = gridRows(j);
    const n = await rows.count();
    const others = { rows: 0, manualReview: 0, edit: 0, delete: 0 };
    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      if (!(await row.innerText()).includes(OWNER)) continue; // only the faculty's questions
      others.rows++;
      others.manualReview += await row.getByLabel("Manual Review").count();
      others.edit += await row.getByLabel("Edit Question").count();
      others.delete += await row.getByLabel("Delete Question").count();
    }
    const usable = async (l: Locator) =>
      (await l.count()) > 0 &&
      (await l
        .first()
        .isVisible()
        .catch(() => false)) &&
      (await l
        .first()
        .isEnabled()
        .catch(() => false));
    const own = await searchRow(j, `${PREFIX}junior`);
    const ownTools = (await own.isVisible().catch(() => false))
      ? {
          manualReview: await own.getByLabel("Manual Review").count(),
          edit: await own.getByLabel("Edit Question").count(),
          delete: await own.getByLabel("Delete Question").count(),
          editUsable: await usable(own.getByLabel("Edit Question")),
          deleteUsable: await usable(own.getByLabel("Delete Question")),
        }
      : null;
    say(
      "QB-16 | the faculty's rows, seen by the junior:",
      JSON.stringify(others),
    );
    say("QB-16 | his own question:", JSON.stringify(ownTools));
    await saveEvidence(j, "QB-16-rows");
    note(
      `junior faculty: on the faculty's questions he has Manual Review ${others.manualReview}, Edit ${others.edit}, Delete ${others.delete}; on his own question ${JSON.stringify(ownTools)}`,
    );
    expect
      .soft(
        others.edit + others.delete,
        "the junior sees Edit / Delete on the faculty's questions",
      )
      .toBe(0);
    // The row tick-boxes (Select all, Delete Selected) are expected only for the course owner / manager.
    const boxes = await j
      .locator(".MuiDataGrid-columnHeaderCheckbox, .MuiDataGrid-cellCheckbox")
      .count();
    say("QB-16 | tick-boxes seen by the junior:", boxes);
    expect
      .soft(
        boxes,
        "the junior sees row tick-boxes (Select all / Delete Selected are for the course owner or manager)",
      )
      .toBe(0);
    expect.soft(ownTools, "his own question is not in the list").not.toBeNull();
    // A missing button is a FINDING (a suggestion), not a bug: it is only written down.
    if (ownTools && !ownTools.editUsable && !ownTools.deleteUsable)
      note(
        "FINDING (suggestion): a junior faculty has no Edit and no Delete on the question he made himself, so he cannot correct or remove it",
      );
  } finally {
    await context.close();
    await setJunior(page, false);
  }
});

const HISTORY =
  "History: on 19 Nov 2026 this was a bug found by hand: the HOD was offered Edit/Delete on questions of other people " +
  "and the server refused (403 'You can only change your own questions') while the screen only said 'something went wrong'. " +
  "The developer fixed it the same day. This test is the retest.";

test("QB-16b (extra test): the faculty can edit a question made by a junior faculty (retest of a fixed bug)", async ({
  page,
}) => {
  const refused = watchRefusals(page);
  await openBank(page);
  const row = await searchRow(page, `${PREFIX}junior`);
  await expect(
    row,
    "the question made by the junior is not in the bank (QB-16 makes it)",
  ).toBeVisible();
  expect(
    await row.getByLabel("Edit Question").count(),
    "no Edit icon on the junior's question",
  ).toBeGreaterThan(0);
  await row.getByLabel("Edit Question").click();
  await expect(page.getByText("Edit Bank Question")).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  await page
    .getByRole("textbox", { name: /actual question/ })
    .fill(`${PREFIX}junior EDITED`);
  const msg = await act(page, "QB-16b", () =>
    page.getByRole("button", { name: /^Update/ }).click(),
  );
  await page.waitForTimeout(6000);
  say(
    "QB-16b | message:",
    JSON.stringify(msg),
    "| refused by the server:",
    JSON.stringify(refused),
  );
  await saveEvidence(page, "QB-16b-after");
  note(HISTORY);
  expect(refused, "the server refused the edit").toEqual([]);
  expect(msg).toMatch(/Question Updated Successfully/i);
});

test("QB-16c (extra test): the faculty can delete a question made by a junior faculty (retest of a fixed bug)", async ({
  page,
}) => {
  const refused = watchRefusals(page);
  await openBank(page);
  const before = await bankTotal(page);
  const row = await searchRow(page, `${PREFIX}junior`);
  await expect(
    row,
    "the question made by the junior is not in the bank",
  ).toBeVisible();
  expect(
    await row.getByLabel("Delete Question").count(),
    "no Delete icon on the junior's question",
  ).toBeGreaterThan(0);
  await row.getByLabel("Delete Question").click();
  await page.waitForTimeout(800);
  const d = dialog(page);
  say("QB-16c | delete question:", JSON.stringify(clean(await d.innerText())));
  const msg = await act(page, "QB-16c", () =>
    d.getByRole("button", { name: "Delete", exact: true }).click(),
  );
  await page.waitForTimeout(3000);
  await closeDialogs(page);
  await openBank(page);
  const after = await bankTotal(page);
  say(
    `QB-16c | message: ${JSON.stringify(msg)}; refused: ${JSON.stringify(refused)}; bank ${before} -> ${after}`,
  );
  await saveEvidence(page, "QB-16c-after");
  note(HISTORY);
  expect(refused, "the server refused the delete").toEqual([]);
  expect(msg).toMatch(/Question Deleted Successfully/i);
  expect(after).toBe(before - 1);
});

test("QB-17 (extra test): a student has no access to the Question Bank", async ({
  page,
  browser,
}) => {
  await openBank(page);
  const { context, page: s } = await openAs(
    browser,
    STUDENT_AUTH,
    "/student/course-gate",
    {
      email: process.env.TEST_STUDENT_EMAIL ?? "",
      password: process.env.TEST_STUDENT_PASSWORD ?? "",
    },
  );
  try {
    for (const [what, url] of [
      ["the Question Bank address", `${COURSE_URL}?tab=question-bank`],
      ["the Add Question address", `${COURSE_URL}/add-question`],
    ] as const) {
      await s.goto(url);
      await s.waitForTimeout(5000);
      const t = clean(await bodyText(s));
      say(`QB-17 | ${what}: ended on ${s.url()}`);
      await saveEvidence(s, `QB-17-${what.includes("Add") ? "add" : "bank"}`);
      expect
        .soft(s.url(), `${what}: the student is on a faculty page`)
        .not.toMatch(/\/faculty\//);
      expect
        .soft(t, `${what}: the student sees the bank`)
        .not.toContain("Add Bank Question");
      expect
        .soft(t, `${what}: the student sees the question list`)
        .not.toContain("qa_qb_");
    }
  } finally {
    await context.close();
  }
});

// ---------- Clean-up ----------

test("QB-99: delete everything the tests made; the numbers are back to the start", async ({
  page,
}) => {
  test.setTimeout(1_200_000);
  await deleteTestQuestions(page);
  await openBank(page);
  const total = await bankTotal(page);
  const mcqs = await dashboardMcqs(page);
  const start = JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"));
  say(
    "QB-99 | bank now",
    total,
    "(start",
    start.total + ") | dashboard Total MCQs",
    mcqs,
    "(start",
    start.mcqs + ")",
  );
  await openBank(page);
  await saveEvidence(page, "QB-99");
  expect(total).toBe(start.total);
  expect
    .soft(mcqs, "dashboard Total MCQs is back to the start")
    .toBe(start.mcqs);
  note("only qa_qb_ questions were deleted");
});
