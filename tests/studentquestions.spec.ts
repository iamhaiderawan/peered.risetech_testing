import { test, expect, Page, Browser, Locator } from "@playwright/test";
import ExcelJS from "exceljs";
import fs from "fs";

// Student Questions module - test IDs match the testing plan (Module 7, SQ).
// It runs on the DEVELOPMENT site (BASE_URL in .env). Screenshots go to evidence/student-questions/.
//
// A student writes a question in the course qa_course; the faculty sees it on the Student Questions tab.
// Everything the tests make is a question whose lead-in starts with qa_sq_ and is deleted at the end (SQ-99).
// The course qa_course must have NO student questions when the run starts (delete the ones made by hand first).
// The faculty session comes from tests/auth.setup.ts (.auth/faculty.json), the student and the junior faculty
// use their own saved sessions (.auth/student.json, .auth/faculty3.json).
// The student must be enrolled in qa_course and qa_course must be the course his "My Questions" page shows.
// The tests run one after another in file order and several use the questions made by the earlier ones.

const AUTH_FILE = ".auth/faculty.json";
const STUDENT_AUTH = ".auth/student.json";
const JUNIOR_AUTH = ".auth/faculty3.json";
const EVIDENCE_DIR = "evidence/student-questions";
const BASELINE_FILE = `${EVIDENCE_DIR}/baseline.json`;

const COURSE_URL = (
  process.env.RES_PATH ?? "/faculty/courses/6af55f1c1d34b3a65edffbee"
).split("?")[0];
const TAB_URL = `${COURSE_URL}?tab=student-questions`;
const COURSE = "qa_course";
const PREFIX = "qa_sq_";
const FIRST = "qa_sq_first"; // made from the dashboard (My Questions > Add Question)
const SECOND = "qa_sq_second"; // made from the top bar (Questions > Add Question)
const THIRD = "qa_sq_third"; // made for the junior faculty and the delete test
const STUDENT_EMAIL = process.env.TEST_STUDENT_EMAIL ?? "";
const STUDENT_PASSWORD = process.env.TEST_STUDENT_PASSWORD ?? "";
const SENIOR_AUTH = ".auth/senior.json";
const SENIOR_EMAIL = process.env.TEST_SENIOR_EMAIL ?? "";
const SENIOR_PASSWORD = process.env.TEST_SENIOR_PASSWORD ?? "";
const JUNIOR_EMAIL = process.env.TEST_FACULTY3_EMAIL ?? "";
const JUNIOR_PASSWORD = process.env.TEST_FACULTY3_PASSWORD ?? "";

test.use({ storageState: AUTH_FILE });
test.describe.configure({ retries: 0, timeout: 300_000 });

test.beforeAll(() => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
});

// ---------- Small helpers ----------

const say = (...a: unknown[]) => console.log("SQ |", ...a);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function note(text: string) {
  console.log(`NOTE | ${text}`);
  test.info().annotations.push({ type: "note", description: text });
}

async function saveEvidence(page: Page, name: string) {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${EVIDENCE_DIR}/${name}.png` });
}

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

// If the internet connection is lost while a page opens, wait and try again (up to about 3 minutes).
function patchGoto(page: Page) {
  const original = page.goto.bind(page);
  (page as unknown as { goto: typeof page.goto }).goto = async (
    url,
    options,
  ) => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await original(url, options);
      } catch (e) {
        const m = String(e);
        if (
          attempt >= 12 ||
          !/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_CONNECTION|ERR_TIMED_OUT/.test(
            m,
          )
        )
          throw e;
        console.log(
          `NOTE | no internet connection while opening a page: waiting 15 s (try ${attempt})`,
        );
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  };
}

async function guardGuides(page: Page) {
  patchGoto(page);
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

// Opens a second browser window with a saved session (student or junior faculty). A saved session is only good
// for about 15 minutes: if the site sends the page to the login page, it logs in again.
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
  }
  await dismissGuides(page);
  return { context, page };
}

let relogins = 0;
async function relogin(page: Page) {
  relogins++;
  if (relogins > 4)
    throw new Error("the faculty session was lost 5 times: stopping");
  note(`the faculty session was lost: logging in again (time ${relogins})`);
  await loginAs(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await expect(page).toHaveURL(/\/faculty\/dashboard/, { timeout: 40_000 });
  await page.context().storageState({ path: AUTH_FILE });
}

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

// ---------- Who is who (the HoD is the account of the other modules; the senior faculty is Umar Ahmad) ----------

type Who = { email: string; password: string };
const HOD: Who = {
  email: process.env.TEST_EMAIL ?? "",
  password: process.env.TEST_PASSWORD ?? "",
};
const SENIOR: Who = { email: SENIOR_EMAIL, password: SENIOR_PASSWORD };
const HAS_SENIOR =
  !!SENIOR_EMAIL && !!SENIOR_PASSWORD && fs.existsSync(SENIOR_AUTH);

// A saved login is good for about 15 minutes. The pages of the journey show the top bar before the site notices that the
// login is old, so the age of the saved login is checked first and a new login is made when it is older than 9 minutes.
const authFileOf = (who: Who) =>
  who.email && who.email === SENIOR.email ? SENIOR_AUTH : AUTH_FILE;
function sessionAgeMs(who: Who): number {
  try {
    return Date.now() - fs.statSync(authFileOf(who)).mtimeMs;
  } catch {
    return Infinity;
  }
}
async function freshLogin(p: Page, who: Who) {
  console.log(
    `NOTE | the saved login of ${who.email} is old: logging in again`,
  );
  await p.context().clearCookies();
  await p.goto("/");
  await p
    .evaluate(() => {
      try {
        localStorage.clear();
        sessionStorage.clear();
      } catch {
        /* nothing to clear */
      }
    })
    .catch(() => {});
  await loginAs(p, who.email, who.password);
  await p.context().storageState({ path: authFileOf(who) });
}

// Opens an address and waits until `ready` shows; if the site sends the page to the login page it logs in as `who`.
async function goReady(p: Page, url: string, ready: Locator, who: Who) {
  if (sessionAgeMs(who) > 9 * 60_000) await freshLogin(p, who);
  for (let a = 0; a < 3; a++) {
    await p.goto(url);
    const st = await Promise.race([
      ready
        .waitFor({ timeout: 40_000 })
        .then(() => "ready")
        .catch(() => "timeout"),
      p
        .waitForURL(/\/login/, { timeout: 40_000 })
        .then(() => "login")
        .catch(() => "timeout"),
    ]);
    if (st === "ready") break;
    if (st === "login") await loginAs(p, who.email, who.password);
  }
  await p.waitForTimeout(1500);
  await dismissGuides(p);
}

const rowBtns = (row: Locator) => row.locator("button, [role=button]");
const headers = (p: Page) =>
  p
    .locator(".MuiDataGrid-columnHeader, thead th")
    .allInnerTexts()
    .then((a) => a.map(clean))
    .catch(() => [] as string[]);
async function isOff(b: Locator) {
  return (
    (await b.isDisabled().catch(() => false)) ||
    (await b.getAttribute("aria-disabled").catch(() => "")) === "true"
  );
}
const STATUS = /Not Reviewed|Under Review|Revision Requested|Approved|Rejected/;
async function statusOf(row: Locator) {
  const m = clean(await row.innerText().catch(() => "")).match(STATUS);
  return m ? m[0] : "(none)";
}

// ---------- The faculty side: the Student Questions tab ----------

const listRows = (page: Page) => page.locator(".MuiDataGrid-row, tbody tr");
const rowOf = (page: Page, text: string) =>
  listRows(page).filter({ hasText: text }).first();
const searchBox = (page: Page) => page.getByPlaceholder(/Search by question/i);
const exportBtn = (page: Page) =>
  page.getByRole("button", { name: /^\s*export\s*$/i }).first();
const EMPTY = /no questions found/i;

async function openTab(page: Page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(TAB_URL);
    const ready = await readyOrRelogin(
      page,
      page.getByText("Student Questions", { exact: true }).first(),
    );
    if (ready) break;
  }
  await expect(
    page.getByText("Student Questions", { exact: true }).first(),
  ).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(1500);
  await dismissGuides(page);
  await expect(page.getByText(EMPTY).or(listRows(page).first())).toBeVisible({
    timeout: 30_000,
  });
  await dismissGuides(page);
}

async function findRow(page: Page, text: string) {
  const s = searchBox(page);
  if (await s.isEnabled().catch(() => false)) {
    await s.fill(text);
    await page.waitForTimeout(2500);
  }
  return rowOf(page, text);
}

// The number shown with the list ("1-10 of 3"), the rows on the page, or 0 for the empty message.
async function listTotal(page: Page): Promise<number> {
  await page.waitForTimeout(1500);
  const t = clean(await bodyText(page));
  if (EMPTY.test(t) && (await listRows(page).count()) === 0) return 0;
  const m = t.match(/\d+[–-]\d+ of (\d+)/);
  if (m) return Number(m[1]);
  return listRows(page).count();
}

// The numbers on the course page.
async function courseNumbers(page: Page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(COURSE_URL);
    if (
      !(await readyOrRelogin(page, page.getByRole("tab", { name: "Overview" })))
    )
      continue;
    await page
      .getByRole("tab", { name: "Overview" })
      .click()
      .catch(() => {});
    if (await readyOrRelogin(page, page.getByText("Bank Questions").first()))
      break;
  }
  await expect(page.getByText("Bank Questions").first()).toBeVisible({
    timeout: 40_000,
  });
  await dismissGuides(page);
  await page.waitForTimeout(1500);
  const t = clean(await bodyText(page));
  const n = (re: RegExp) => {
    const m = t.match(re);
    return m ? Number(m[1]) : NaN;
  };
  return {
    badge: n(/(\d+) Questions Manage Members/),
    studentTile: n(/Student Questions\s*(\d+)/),
    bankTile: n(/Bank Questions\s*(\d+)/),
    totalTile: n(/Total Questions\s*(\d+)/),
  };
}

// The faculty's own Question Bank tab (for the questions that "Add to bank" makes).
async function openBank(page: Page) {
  await page.goto(`${COURSE_URL}?tab=question-bank`);
  await readyOrRelogin(
    page,
    page.getByText("Question Bank", { exact: true }).first(),
  );
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  await expect(
    page.getByText(/no questions found/i).or(listRows(page).first()),
  ).toBeVisible({ timeout: 30_000 });
}

async function deleteRowsWithPrefix(
  page: Page,
  where: "tab" | "bank" | "dept",
) {
  for (let round = 0; round < 60; round++) {
    let row: Locator;
    if (where === "dept") {
      await goReady(
        page,
        "/faculty/departmental-bank",
        page.getByText("Departmental Bank", { exact: true }).first(),
        HOD,
      );
      await expect(
        page.getByText(EMPTY).or(listRows(page).first()),
      ).toBeVisible({ timeout: 30_000 });
      const sb = searchBox(page);
      if (await sb.isEnabled().catch(() => false)) {
        await sb.fill(PREFIX);
        await page.waitForTimeout(2500);
      }
      row = rowOf(page, PREFIX);
    } else {
      if (where === "tab") await openTab(page);
      else await openBank(page);
      row = rowOf(page, PREFIX);
    }
    if (!(await row.isVisible().catch(() => false))) return;
    const del =
      where === "dept"
        ? rowBtns(row).last()
        : row.getByLabel(/delete/i).first();
    if (!(await del.isVisible().catch(() => false))) {
      note(
        `the clean-up found a ${PREFIX} row without a delete button (${where})`,
      );
      return;
    }
    await del.click();
    await page.waitForTimeout(800);
    await dialog(page)
      .getByRole("button", { name: "Delete", exact: true })
      .click()
      .catch(() => {});
    await page.waitForTimeout(3500);
  }
}

// ---------- The student side ----------

type Q = {
  vignette?: string;
  lead?: string;
  options?: string[];
  correct?: number; // 0 = A, 1 = B ...
  explanation?: string;
};

const optBoxes = (page: Page) =>
  page.locator('textarea[name^="mcqs.0.options."]');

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

const SUCCESS =
  /added successfully|question added|saved successfully|submitted/i;

// Presses Save on the student's form. A save is good when the "Question Feedback" pop-up or a success message shows.
async function studentSave(
  page: Page,
  shot: string,
  waitSecs = 300,
  saveName: string | RegExp = "Save",
) {
  const t0 = Date.now();
  const before = await lines(page);
  await page
    .getByRole(
      "button",
      typeof saveName === "string"
        ? { name: saveName, exact: true }
        : { name: saveName },
    )
    .click();
  let ok = false;
  let sawSaving = false;
  const seen = new Set<string>();
  // The first save after a quiet period is slow (the review service wakes up): the "Saving..." sign shows at the
  // top right while it works, so the test waits up to 5 minutes and never leaves the page while it is saving.
  for (let s = 0; s < waitSecs && !ok; s++) {
    await page.waitForTimeout(1000);
    if (s === 2)
      await page.screenshot({ path: `${EVIDENCE_DIR}/${shot}-message.png` });
    const now = await lines(page);
    for (const l of now) if (!before.has(l)) seen.add(l);
    const saving = [...now].some((l) => /^saving/i.test(l));
    if (saving) sawSaving = true;
    const fb = await page
      .getByRole("heading", { name: "Question Feedback" })
      .isVisible()
      .catch(() => false);
    const failed = [...seen].some((l) =>
      /submission failed|you're offline/i.test(l),
    );
    ok =
      fb ||
      [...seen].some((l) => SUCCESS.test(l)) ||
      (sawSaving && !saving && s > 3 && !failed);
    if (!ok && [...seen].some((l) => /submission failed/i.test(l))) break;
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  const msgs = [...seen].slice(0, 10);
  say(
    `${shot} | saved: ${ok}, took ${secs} s, messages: ${JSON.stringify(msgs)}`,
  );
  await saveEvidence(page, shot);
  const fb = page.getByRole("heading", { name: "Question Feedback" });
  if (await fb.isVisible().catch(() => false))
    await fb
      .getByRole("button")
      .click()
      .catch(() => {});
  await page.waitForTimeout(1000);
  return { ok, secs, msg: msgs.join(" | ") };
}

// A saved student session opens on the "course-gate" page (Select a course to continue): the course is picked there.
async function pickCourse(page: Page) {
  if (!/course-gate/.test(page.url())) return;
  await dismissGuides(page);
  await page.getByText(COURSE, { exact: true }).first().click();
  await page.waitForTimeout(5000);
  await dismissGuides(page);
}

// Opens the student's dashboard in qa_course (picks the course first when the site asks for it).
async function studentHome(page: Page) {
  await page.goto("/student/dashboard");
  await page.waitForTimeout(3500);
  await pickCourse(page);
  if (/course-gate/.test(page.url())) {
    await page.goto("/student/dashboard");
    await page.waitForTimeout(3500);
  }
  await expect(
    page.getByText("My Questions", { exact: true }).first(),
  ).toBeVisible({ timeout: 40_000 });
  await dismissGuides(page);
}

// Makes sure the student's My Questions page works in qa_course.
async function ensureStudentCourse(page: Page) {
  await studentHome(page);
  await page.goto("/student/my-questions");
  await expect(
    page.getByText("My Questions", { exact: true }).first(),
  ).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  if (!(await bodyText(page)).includes(COURSE))
    note(`the student's My Questions page does not show ${COURSE}`);
}

// Route 1: Dashboard > My Questions tile > Add Question.
async function addFromDashboard(page: Page, q: Q, shot: string) {
  await studentHome(page);
  await page.getByText("My Questions", { exact: true }).first().click();
  await page.waitForURL(/my-questions/, { timeout: 30_000 });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  await page
    .getByRole("button", { name: /add question/i })
    .first()
    .click();
  await expect(
    page.getByRole("textbox", { name: /actual question/ }),
  ).toBeVisible({ timeout: 30_000 });
  say(`${shot} | the add page address: ${page.url()}`);
  await fillForm(page, q);
  return studentSave(page, shot);
}

// Route 2: top bar Questions > (drop-down) Add Question.
async function addFromMenu(page: Page, q: Q, shot: string) {
  await studentHome(page);
  const nav = page.getByText("Questions", { exact: true }).first();
  await nav.hover();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${EVIDENCE_DIR}/${shot}-menu.png` });
  const items = await page
    .getByRole("menuitem")
    .allInnerTexts()
    .catch(() => []);
  say(`${shot} | the Questions menu: ${JSON.stringify(items.map(clean))}`);
  const addItem = page
    .getByRole("menuitem", { name: /add question/i })
    .or(page.getByRole("link", { name: /^add question$/i }))
    .or(page.getByText(/^Add Question$/))
    .first();
  if (await addItem.isVisible().catch(() => false)) await addItem.click();
  else {
    note(
      "the Questions menu could not be read by the test: the add page was opened by its address (/student/add-question)",
    );
    await page.goto("/student/add-question");
  }
  await expect(
    page.getByRole("textbox", { name: /actual question/ }),
  ).toBeVisible({ timeout: 30_000 });
  say(`${shot} | the add page address: ${page.url()}`);
  await fillForm(page, q);
  return studentSave(page, shot);
}

async function studentList(page: Page) {
  await ensureStudentCourse(page);
  await expect(page.getByText(EMPTY).or(listRows(page).first())).toBeVisible({
    timeout: 30_000,
  });
}

async function studentDashboardCount(page: Page): Promise<number> {
  await studentHome(page);
  await page.waitForTimeout(2500);
  const m = clean(await bodyText(page)).match(/My Questions\s*(\d+)/);
  return m ? Number(m[1]) : NaN;
}

async function openStudent(browser: Browser, home = "/student/dashboard") {
  return openAs(browser, STUDENT_AUTH, home, {
    email: STUDENT_EMAIL,
    password: STUDENT_PASSWORD,
  });
}

// ---------- State shared between the tests ----------

type Baseline = {
  startRows: number;
  startStudentTile: number;
  startBadge: number;
  startBank: number;
};
let base: Baseline = {
  startRows: 0,
  startStudentTile: 0,
  startBadge: 0,
  startBank: 0,
};
const readBase = (): Baseline | null =>
  fs.existsSync(BASELINE_FILE)
    ? JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8"))
    : null;

// ============================================================ SQ-00: clean start
test("SQ-00: clean start (delete leftovers, note the starting numbers)", async ({
  page,
}) => {
  test.setTimeout(900_000);
  say("SQ-00 | the tag of this run's journey questions:", journeyTag(true));
  await deleteRowsWithPrefix(page, "tab");
  await deleteRowsWithPrefix(page, "dept");
  await deleteRowsWithPrefix(page, "bank");
  await openTab(page);
  const rows = await listTotal(page);
  const n = await courseNumbers(page);
  base = {
    startRows: rows,
    startStudentTile: n.studentTile,
    startBadge: n.badge,
    startBank: n.bankTile,
  };
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(base, null, 2));
  say(
    "SQ-00 | start:",
    JSON.stringify(base),
    "course numbers:",
    JSON.stringify(n),
  );
  if (rows > 0)
    note(
      `the Student Questions tab was not empty at the start (${rows} rows that are not ${PREFIX}): delete them by hand, or SQ-01 cannot check the empty state`,
    );
  await saveEvidence(page, "SQ-00-start");
});

// ============================================================ SQ-01: empty state
test("SQ-01: empty state; search and Export are not usable", async ({
  page,
}) => {
  await openTab(page);
  say("SQ-01 | address:", page.url());
  const rows = await listTotal(page);
  await saveEvidence(page, "SQ-01");
  say(
    "SQ-01 | buttons:",
    JSON.stringify(await buttonNames(page.locator("main, body").first())).slice(
      0,
      900,
    ),
  );
  expect.soft(rows, "the tab is not empty at the start").toBe(0);
  if (rows === 0) {
    await expect.soft(page.getByText(EMPTY).first()).toBeVisible();
    expect
      .soft(
        await searchBox(page).isEnabled(),
        "the search box is enabled in the empty state",
      )
      .toBe(false);
    expect
      .soft(
        await exportBtn(page).isEnabled(),
        "Export is enabled in the empty state",
      )
      .toBe(false);
  }
  const n = await courseNumbers(page);
  say("SQ-01 | numbers:", JSON.stringify(n));
  expect.soft(n.studentTile, "the Student Questions tile").toBe(0);
});

// ============================================================ SQ-02: student adds a question (dashboard route)
test("SQ-02: a student writes a question and the faculty sees it with his name", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openStudent(browser);
  try {
    await ensureStudentCourse(s);
    await saveEvidence(s, "SQ-02-student-my-questions-before");
    say("SQ-02 | student address:", s.url());
    const tileBefore = await studentDashboardCount(s);
    const r = await addFromDashboard(s, GOOD(FIRST), "SQ-02-student-saved");
    expect(r.ok, "the student's question was not saved").toBe(true);

    // the student sees it in My Questions
    await studentList(s);
    const mine = await findRow(s, FIRST);
    await expect(mine).toBeVisible({ timeout: 30_000 });
    say(
      "SQ-02 | the student's row:",
      JSON.stringify(clean(await mine.innerText())),
    );
    say(
      "SQ-02 | the student's columns:",
      JSON.stringify(
        await s
          .locator(".MuiDataGrid-columnHeader, thead th")
          .allInnerTexts()
          .catch(() => []),
      ),
    );
    await saveEvidence(s, "SQ-02-student-list");
    const tileAfter = await studentDashboardCount(s);
    say("SQ-02 | the My Questions tile:", tileBefore, "->", tileAfter);
    expect
      .soft(tileAfter, "the My Questions tile goes up by one")
      .toBe(tileBefore + 1);
  } finally {
    await context.close();
  }

  // the faculty
  await openTab(page);
  const row = await findRow(page, FIRST);
  await saveEvidence(page, "SQ-02-faculty-list");
  await expect(
    row,
    "the faculty does not see the student's question",
  ).toBeVisible({ timeout: 30_000 });
  const text = clean(await row.innerText());
  say("SQ-02 | the faculty's row:", JSON.stringify(text));
  say(
    "SQ-02 | the faculty's columns:",
    JSON.stringify(
      await page
        .locator(".MuiDataGrid-columnHeader, thead th")
        .allInnerTexts()
        .catch(() => []),
    ),
  );
  say("SQ-02 | the row's buttons:", JSON.stringify(await buttonNames(row)));
  expect
    .soft(
      /Muhammad Ali|mali/i.test(text),
      `the row does not show the student's name: ${text}`,
    )
    .toBe(true);
});

// ============================================================ SQ-02b: the other way in (top bar menu)
test("SQ-02b (extra test): the second way to add a question (Questions menu in the top bar)", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openStudent(browser);
  try {
    const r = await addFromMenu(s, GOOD(SECOND), "SQ-02b-student-saved");
    expect(
      r.ok,
      "the question made from the Questions menu was not saved",
    ).toBe(true);
    await studentList(s);
    await expect(await findRow(s, SECOND)).toBeVisible({ timeout: 30_000 });
    await saveEvidence(s, "SQ-02b-student-list");
  } finally {
    await context.close();
  }
});

// ============================================================ SQ-02c: the student's form is checked
test("SQ-02c (extra test): wrong data in the student's form is refused", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openStudent(browser);
  const cases: { id: string; q: Q; what: string }[] = [
    { id: "a", what: "no lead-in", q: { ...GOOD(`${PREFIX}c_a`), lead: "" } },
    {
      id: "b",
      what: "no correct answer chosen",
      q: { ...GOOD(`${PREFIX}c_b`), correct: undefined },
    },
    {
      id: "c",
      what: "no explanation",
      q: { ...GOOD(`${PREFIX}c_c`), explanation: "" },
    },
    {
      id: "d",
      what: "two options with the same text",
      q: {
        ...GOOD(`${PREFIX}c_d`),
        options: ["same", "same", "three", "four"],
      },
    },
  ];
  try {
    for (const c of cases) {
      await studentHome(s);
      await s.getByText("My Questions", { exact: true }).first().click();
      await s.waitForURL(/my-questions/, { timeout: 30_000 });
      await s.waitForTimeout(2000);
      await dismissGuides(s);
      await s
        .getByRole("button", { name: /add question/i })
        .first()
        .click();
      await expect(
        s.getByRole("textbox", { name: /actual question/ }),
      ).toBeVisible({ timeout: 30_000 });
      await fillForm(s, c.q);
      const msg = await act(s, `SQ-02c-${c.id}`, () =>
        s.getByRole("button", { name: "Save", exact: true }).click(),
      );
      // a slow save can show its pop-up late
      let popup = false;
      for (let i = 0; i < 6 && !popup; i++) {
        await s.waitForTimeout(2000);
        popup = await s
          .getByRole("heading", { name: "Question Feedback" })
          .isVisible()
          .catch(() => false);
      }
      await saveEvidence(s, `SQ-02c-${c.id}`);
      say(
        `SQ-02c-${c.id} | ${c.what}: message ${JSON.stringify(msg)}, saved: ${popup}`,
      );
      expect
        .soft(popup, `SQ-02c-${c.id}: ${c.what} was saved (${msg})`)
        .toBe(false);
      if (popup)
        await s
          .getByRole("heading", { name: "Question Feedback" })
          .getByRole("button")
          .click()
          .catch(() => {});
    }
  } finally {
    await context.close();
  }
});

// ============================================================ SQ-02d: the student's list
test("SQ-02d (extra test): the student's My Questions list (count, search, columns, rights)", async ({
  browser,
}) => {
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openStudent(browser);
  try {
    await studentList(s);
    const tile = await studentDashboardCount(s);
    await studentList(s);
    const total = await listTotal(s);
    const badge = clean(
      await s
        .locator("h1, h2, h3")
        .filter({ hasText: /My Questions/ })
        .first()
        .innerText()
        .catch(() => ""),
    );
    say(
      "SQ-02d | tile:",
      tile,
      "list:",
      total,
      "title:",
      JSON.stringify(badge),
    );
    await saveEvidence(s, "SQ-02d-list");
    expect.soft(total, "the My Questions tile and the list differ").toBe(tile);
    const heads = await s
      .locator(".MuiDataGrid-columnHeader, thead th")
      .allInnerTexts()
      .catch(() => []);
    say("SQ-02d | columns:", JSON.stringify(heads.map(clean)));
    const row = rowOf(s, FIRST);
    say("SQ-02d | the row:", JSON.stringify(clean(await row.innerText())));
    const names = await buttonNames(row);
    say("SQ-02d | buttons in the student's row:", JSON.stringify(names));
    expect
      .soft(
        names.some((n) => /edit|delete/i.test(n)),
        "the student has an Edit or Delete button on his own question",
      )
      .toBe(false);
    // search
    await s.getByPlaceholder(/Search by question/i).fill(FIRST);
    await s.waitForTimeout(2500);
    expect
      .soft(await listRows(s).count(), "search for the exact lead-in")
      .toBe(1);
    await saveEvidence(s, "SQ-02d-search");
    await s
      .getByPlaceholder(/Search by question/i)
      .fill("zzz_no_such_question_zzz");
    await s.waitForTimeout(2500);
    await saveEvidence(s, "SQ-02d-search-none");
    say(
      "SQ-02d | no match shows:",
      JSON.stringify(clean(await bodyText(s)).slice(0, 200)),
    );
    expect
      .soft(await listRows(s).count(), "rows for a search with no match")
      .toBe(0);
    await s.getByPlaceholder(/Search by question/i).fill("");
    await s.waitForTimeout(1500);
    // the header sorts
    const hdr = s
      .locator(".MuiDataGrid-columnHeader, thead th")
      .filter({ hasText: /^Question/ })
      .first();
    if (await hdr.isVisible().catch(() => false)) {
      await hdr.click();
      await s.waitForTimeout(1200);
      await saveEvidence(s, "SQ-02d-sorted");
    }
  } finally {
    await context.close();
  }
});

// ============================================================ SQ-03: faculty search and Export
test("SQ-03: search and Export on the Student Questions tab", async ({
  page,
}) => {
  test.setTimeout(600_000);
  await openTab(page);
  const total = await listTotal(page);
  say("SQ-03 | rows:", total);
  expect(total, "there are no student questions to search").toBeGreaterThan(0);
  expect
    .soft(
      await searchBox(page).isEnabled(),
      "the search box is disabled with data",
    )
    .toBe(true);
  expect
    .soft(await exportBtn(page).isEnabled(), "Export is disabled with data")
    .toBe(true);
  await saveEvidence(page, "SQ-03-list");

  await searchBox(page).fill(FIRST);
  await page.waitForTimeout(2500);
  expect
    .soft(await listRows(page).count(), "search for the exact lead-in")
    .toBe(1);
  await saveEvidence(page, "SQ-03-search");
  await searchBox(page).fill(FIRST.toUpperCase());
  await page.waitForTimeout(2500);
  const upper = await listRows(page).count();
  say("SQ-03 | search in capital letters finds:", upper);
  expect.soft(upper, "search with capital letters").toBe(1);
  await searchBox(page).fill(PREFIX);
  await page.waitForTimeout(2500);
  expect
    .soft(await listRows(page).count(), "search for the common start qa_sq_")
    .toBeGreaterThanOrEqual(2);
  await searchBox(page).fill("zzz_no_such_question_zzz");
  await page.waitForTimeout(2500);
  await saveEvidence(page, "SQ-03-search-none");
  say(
    "SQ-03 | no match shows:",
    JSON.stringify(clean(await bodyText(page)).slice(0, 250)),
  );
  expect
    .soft(await listRows(page).count(), "rows for a search with no match")
    .toBe(0);
  await searchBox(page).fill("");
  await page.waitForTimeout(2000);

  // Export
  const [dl] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    exportBtn(page).click(),
  ]);
  const file = `${EVIDENCE_DIR}/export-${dl.suggestedFilename()}`;
  await dl.saveAs(file);
  const size = fs.statSync(file).size;
  say("SQ-03 | export file:", dl.suggestedFilename(), size, "bytes");
  await saveEvidence(page, "SQ-03-export");
  if (/\.xlsx$/i.test(file)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    const ws = wb.worksheets[0];
    const head = (ws.getRow(1).values as unknown[])
      .slice(1)
      .map((v) => String(v ?? ""));
    const dataRows = ws.rowCount - 1;
    say(
      "SQ-03 | export columns:",
      JSON.stringify(head),
      "data rows:",
      dataRows,
    );
    const all: string[] = [];
    ws.eachRow((r) => all.push(JSON.stringify(r.values)));
    expect
      .soft(dataRows, "the export has as many rows as the list")
      .toBe(total);
    expect
      .soft(
        all.some((l) => l.includes(FIRST)),
        `the export does not hold ${FIRST}`,
      )
      .toBe(true);
  } else {
    note(
      `the export is not an .xlsx file (${dl.suggestedFilename()}): its content was not checked`,
    );
  }
});

// ============================================================ SQ-04: counts
test("SQ-04 (extra test): the counts after the students' questions", async ({
  page,
  browser,
}) => {
  const n = await courseNumbers(page);
  const rows = (await openTab(page), await listTotal(page));
  say("SQ-04 | numbers:", JSON.stringify(n), "list:", rows);
  await saveEvidence(page, "SQ-04-tab");
  await courseNumbers(page);
  await saveEvidence(page, "SQ-04-overview");
  expect
    .soft(n.studentTile, "the Student Questions tile and the list")
    .toBe(rows);
  const b = readBase();
  if (b) {
    expect
      .soft(n.bankTile, "the Bank Questions tile changed")
      .toBe(b.startBank);
    if (
      n.badge !== n.studentTile &&
      n.badge !== n.totalTile &&
      n.badge !== n.bankTile
    )
      note(
        `the header badge shows ${n.badge}: it matches none of the tiles (student ${n.studentTile}, bank ${n.bankTile}, total ${n.totalTile})`,
      );
    else
      note(
        `the header badge (${n.badge}) matches ${n.badge === n.studentTile ? "Student Questions" : n.badge === n.totalTile ? "Total Questions" : "Bank Questions"} (student ${n.studentTile}, bank ${n.bankTile}, total ${n.totalTile})`,
      );
  }
  expect
    .soft(n.totalTile, "Total Questions = Bank + Student")
    .toBe(n.bankTile + n.studentTile);
  expect
    .soft(n.badge, "the header badge equals the Total Questions tile")
    .toBe(n.totalTile);
  void browser;
});

// ============================================================ SQ-05: what the faculty can do on a row
test("SQ-05 (extra test): the buttons on a student question (faculty)", async ({
  page,
}) => {
  await openTab(page);
  const row = await findRow(page, FIRST);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const names = await buttonNames(row);
  say("SQ-05 | the faculty's buttons on a row:", JSON.stringify(names));
  await saveEvidence(page, "SQ-05-row");
  const has = (re: RegExp) => names.some((x) => re.test(x));
  const all = row.locator("button, [role=button]");
  say("SQ-05 | buttons in the row:", await all.count());
  expect
    .soft(
      await all.count(),
      "the faculty has three buttons on a row (Manual Review, Add to Question Bank, Delete)",
    )
    .toBe(3);
  expect.soft(has(/delete/i), "no Delete button").toBe(true);
  expect.soft(has(/manual review/i), "no Manual Review button").toBe(true);
  expect
    .soft(
      has(/edit/i),
      "an Edit button exists (a student's question is not meant to be edited)",
    )
    .toBe(false);
  // the middle button is Add to Question Bank: it has no accessible name, only a hover text
  const bankBtn = all.nth(1);
  await bankBtn.hover();
  await page.waitForTimeout(800);
  const tip = clean(
    await page
      .getByRole("tooltip")
      .last()
      .innerText()
      .catch(() => ""),
  );
  say("SQ-05 | the middle button hover text:", JSON.stringify(tip));
  expect
    .soft(tip, "the middle button is not Add to Question Bank")
    .toMatch(/bank/i);
  note(
    `the Add to Question Bank button ${has(/bank/i) ? "has" : "has NO"} accessible name (the other two buttons have one)`,
  );
  // Manual Review opens (nothing is saved)
  const mr = row.getByLabel(/manual review/i).first();
  if (await mr.isVisible().catch(() => false)) {
    await mr.click();
    await page.waitForTimeout(4000);
    say("SQ-05 | Manual Review address:", page.url());
    expect
      .soft(page.url(), "Manual Review does not open its own page")
      .toMatch(/student-questions\/[a-f0-9]+\/manual-review/);
    expect
      .soft(
        await page
          .getByRole("button", { name: "Save Review" })
          .isDisabled()
          .catch(() => false),
        "Save Review is enabled before anything is changed",
      )
      .toBe(true);
    await saveEvidence(page, "SQ-05-manual-review");
    say(
      "SQ-05 | Manual Review buttons:",
      JSON.stringify(await buttonNames(page.locator("body"))).slice(0, 700),
    );
    await openTab(page);
  }
});

// ============================================================ SQ-06: add to the Question Bank
// Add to Question Bank opens the page "Add Question to Bank" (the question filled in, the faculty can change it),
// and "Save to Bank" puts it in the Question Bank. The question also stays on the Student Questions tab.
test("SQ-06 (extra test): the faculty adds a student question to the Question Bank", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  const before = await courseNumbers(page);
  await openTab(page);
  const row = await findRow(page, SECOND);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const bankBtn = row.locator("button, [role=button]").nth(1);
  await bankBtn.click();
  await page
    .waitForURL(/\/add-question\//, { timeout: 60_000 })
    .catch(() => {});
  await page.waitForTimeout(3000);
  await dismissGuides(page);
  say("SQ-06 | the page that opened:", page.url());
  await saveEvidence(page, "SQ-06-add-to-bank-page");
  expect(
    page.url(),
    "Add to Question Bank does not open the Add Question to Bank page",
  ).toMatch(/\/add-question\//);
  await expect(page.getByText("Add Question to Bank")).toBeVisible({
    timeout: 30_000,
  });
  const values = await page
    .locator("textarea, input")
    .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  say("SQ-06 | the filled fields:", JSON.stringify(values.filter(Boolean)));
  expect
    .soft(
      values.some((v) => v.includes(SECOND)),
      "the student's lead-in is not filled in",
    )
    .toBe(true);

  // Save to Bank: the site stays on this page, shows "Question Added Successfully" and the Question Feedback pop-up
  const saved = await studentSave(page, "SQ-06-save", 300, /save to bank/i);
  expect
    .soft(saved.ok, `Save to Bank did not finish in 5 minutes (${saved.msg})`)
    .toBe(true);
  say("SQ-06 | after Save to Bank the page is:", page.url());

  const after = await courseNumbers(page);
  say(
    "SQ-06 | numbers before:",
    JSON.stringify(before),
    "after:",
    JSON.stringify(after),
  );
  await openTab(page);
  const stillThere = await (await findRow(page, SECOND))
    .isVisible()
    .catch(() => false);
  say("SQ-06 | still on the Student Questions tab:", stillThere);
  await saveEvidence(page, "SQ-06-student-tab");
  await openBank(page);
  const bankRow = await findRow(page, SECOND);
  const inBank = await bankRow.isVisible().catch(() => false);
  await saveEvidence(page, "SQ-06-bank");
  if (inBank)
    say(
      "SQ-06 | the row in the bank:",
      JSON.stringify(clean(await bankRow.innerText())),
    );
  expect(
    inBank,
    "the question is not in the Question Bank after Save to Bank",
  ).toBe(true);
  expect
    .soft(after.bankTile, "Bank Questions goes up by one")
    .toBe(before.bankTile + 1);
  note(
    `after Save to Bank the question ${stillThere ? "stays" : "leaves"} the Student Questions tab (student tile ${before.studentTile} -> ${after.studentTile}, bank ${before.bankTile} -> ${after.bankTile}, total ${before.totalTile} -> ${after.totalTile}, header badge ${before.badge} -> ${after.badge})`,
  );
  expect
    .soft(
      after.badge,
      "the header badge equals the Total Questions tile after the question was added",
    )
    .toBe(after.totalTile);
  // what the student sees now
  if (STUDENT_EMAIL && fs.existsSync(STUDENT_AUTH)) {
    const { context, page: s } = await openStudent(browser);
    try {
      await studentList(s);
      const seenByStudent = await (await findRow(s, SECOND))
        .isVisible()
        .catch(() => false);
      await saveEvidence(s, "SQ-06-student");
      say("SQ-06 | the student still sees it in My Questions:", seenByStudent);
    } finally {
      await context.close();
    }
  }
});

// ============================================================ SQ-07: faculty deletes a student question
test("SQ-07 (extra test): the faculty deletes a student question", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  await openTab(page);
  const total = await listTotal(page);
  const row = await findRow(page, FIRST);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row
    .getByLabel(/delete/i)
    .first()
    .click();
  await page.waitForTimeout(900);
  const d = dialog(page);
  say("SQ-07 | the pop-up:", JSON.stringify(clean(await d.innerText())));
  await saveEvidence(page, "SQ-07-dialog");
  const msg = await act(page, "SQ-07", () =>
    d.getByRole("button", { name: "Delete", exact: true }).click(),
  );
  await page.waitForTimeout(4000);
  await openTab(page);
  const gone = !(await (await findRow(page, FIRST))
    .isVisible()
    .catch(() => false));
  await saveEvidence(page, "SQ-07-after");
  expect
    .soft(gone, `the question is still on the tab after Delete (${msg})`)
    .toBe(true);
  await openTab(page);
  say("SQ-07 | rows before:", total, "after:", await listTotal(page));
  if (STUDENT_EMAIL && fs.existsSync(STUDENT_AUTH)) {
    const { context, page: s } = await openStudent(browser);
    try {
      await studentList(s);
      const seen = await (await findRow(s, FIRST))
        .isVisible()
        .catch(() => false);
      await saveEvidence(s, "SQ-07-student");
      expect
        .soft(seen, "the student still sees the question the faculty deleted")
        .toBe(false);
    } finally {
      await context.close();
    }
  }
});

// ============================================================ SQ-08: junior faculty
test("SQ-08 (extra test): a junior faculty on the Student Questions tab", async ({
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(
    !JUNIOR_EMAIL || !fs.existsSync(JUNIOR_AUTH),
    "TEST_FACULTY3_EMAIL or .auth/faculty3.json is missing",
  );
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  // a student question for him to look at
  const { context: sc, page: s } = await openStudent(browser);
  try {
    const r = await addFromDashboard(s, GOOD(THIRD), "SQ-08-student-saved");
    expect(r.ok, "the question for the junior faculty was not saved").toBe(
      true,
    );
  } finally {
    await sc.close();
  }
  const { context, page: j } = await openAs(browser, JUNIOR_AUTH, TAB_URL, {
    email: JUNIOR_EMAIL,
    password: JUNIOR_PASSWORD,
  });
  try {
    await j.waitForTimeout(5000);
    await dismissGuides(j);
    say("SQ-08 | address:", j.url());
    await expect(
      j.getByText("Student Questions", { exact: true }).first(),
    ).toBeVisible({ timeout: 40_000 });
    await expect(j.getByText(EMPTY).or(listRows(j).first())).toBeVisible({
      timeout: 30_000,
    });
    const row = await findRow(j, THIRD);
    await saveEvidence(j, "SQ-08-list");
    await expect(
      row,
      "the junior faculty does not see the student's question",
    ).toBeVisible({ timeout: 30_000 });
    const names = await buttonNames(row);
    say("SQ-08 | the junior's buttons on a row:", JSON.stringify(names));
    const has = (re: RegExp) => names.some((x) => re.test(x));
    expect.soft(has(/manual review/i), "no Manual Review button").toBe(true);
    expect.soft(has(/delete/i), "the junior has a Delete button").toBe(false);
    expect.soft(has(/edit/i), "the junior has an Edit button").toBe(false);
    expect
      .soft(
        await row.locator("button, [role=button]").count(),
        "the junior has more than the Manual Review button (Add to bank or Delete)",
      )
      .toBe(1);
    say(
      "SQ-08 | Export for the junior:",
      await exportBtn(j)
        .isEnabled()
        .catch(() => "no button"),
    );
  } finally {
    await context.close();
  }
});

// ============================================================ SQ-09: student cannot open the faculty tab
test("SQ-09 (extra test): a student has no access to the faculty tab", async ({
  browser,
}) => {
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openStudent(browser);
  try {
    await studentHome(s);
    await s.goto(TAB_URL);
    await s.waitForTimeout(6000);
    say("SQ-09 | the student ends on:", s.url());
    await saveEvidence(s, "SQ-09");
    expect
      .soft(/\/faculty\//.test(s.url()), "the student stays on a faculty page")
      .toBe(false);
  } finally {
    await context.close();
  }
});

// ============================================================ SQ-06b: the same question cannot be added twice
test("SQ-06b (extra test): after a student question was added to the Question Bank, its Add button is disabled", async ({
  page,
}) => {
  test.setTimeout(600_000);
  await openTab(page);
  const row = await findRow(page, SECOND);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const btn = rowBtns(row).nth(1);
  const off = await isOff(btn);
  await btn.hover({ force: true }).catch(() => {});
  await page.waitForTimeout(800);
  const tip = clean(
    await page
      .getByRole("tooltip")
      .last()
      .innerText()
      .catch(() => ""),
  );
  await saveEvidence(page, "SQ-06b-row");
  say(
    "SQ-06b | the Add to Question Bank button after the question was added: disabled",
    off,
    "hover text",
    JSON.stringify(tip),
  );
  expect
    .soft(
      off,
      "the Add to Question Bank button is still active after the question was added",
    )
    .toBe(true);
  note(
    `after a student question was added to the Question Bank its Add button is ${off ? "disabled" : "STILL ACTIVE"}; hover text: "${tip || "none"}"`,
  );
  // the Manual Review and Delete buttons stay
  expect
    .soft(await isOff(rowBtns(row).first()), "Manual Review is disabled")
    .toBe(false);
  expect
    .soft(await isOff(rowBtns(row).nth(2)), "Delete is disabled")
    .toBe(false);
});

// ============================================================ The journey of a question: submit, review, approve, Departmental Bank
// J1 is the HoD's own question (sent "To Bank"). J2, J3, J4 are made and submitted by the senior faculty (Umar Ahmad);
// the HoD approves J2, returns J3 for revision and rejects J4. All of them start with qa_sq_ and SQ-99 removes them.
// Review Questions has no delete button, so a name used in an earlier run would stay in that list: every run
// puts a short tag at the end of the names (SQ-00 makes a new tag, the other tests read it from a small file).
const TAG_FILE = `${EVIDENCE_DIR}/journey-tag.txt`;
function journeyTag(fresh = false): string {
  if (fresh || !fs.existsSync(TAG_FILE)) {
    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(TAG_FILE, Date.now().toString(36).slice(-5));
  }
  return fs.readFileSync(TAG_FILE, "utf8").trim();
}
const J = (n: number) => `qa_sq_journey${n}_${journeyTag()}`;

async function bankTabOf(p: Page, who: Who) {
  await goReady(
    p,
    `${COURSE_URL}?tab=question-bank`,
    p.getByText("Question Bank", { exact: true }).first(),
    who,
  );
  await expect(p.getByText(EMPTY).or(listRows(p).first())).toBeVisible({
    timeout: 30_000,
  });
  await dismissGuides(p);
}
async function bankRowOf(p: Page, who: Who, lead: string) {
  await bankTabOf(p, who);
  const sb = searchBox(p);
  if (await sb.isEnabled().catch(() => false)) {
    await sb.fill(lead);
    await p.waitForTimeout(2500);
  }
  return rowOf(p, lead);
}
async function addBankQuestion(p: Page, who: Who, lead: string, shot: string) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    await bankTabOf(p, who);
    await p.getByRole("button", { name: "Actions" }).click();
    await p.waitForTimeout(500);
    await p.getByRole("menuitem", { name: /^Add Question/ }).click();
    const ok = await p
      .getByText("Add Bank Question")
      .first()
      .waitFor({ timeout: 25_000 })
      .then(() => true)
      .catch(() => false);
    if (!ok) continue;
    await dismissGuides(p);
    await fillForm(p, GOOD(lead));
    const r = await studentSave(p, `${shot}${attempt > 1 ? "-retry" : ""}`);
    if (r.ok) return r;
  }
  throw new Error(`the question ${lead} could not be added`);
}

// Presses the green arrow (Submit to HoD) of a row. Returns the pop-up text (if the site asks something) and the messages.
async function submitFromRow(
  p: Page,
  who: Who,
  lead: string,
  shot: string,
  choose?: RegExp,
) {
  const row = await bankRowOf(p, who, lead);
  await expect(row, `${lead} is not in the Question Bank`).toBeVisible({
    timeout: 30_000,
  });
  const before = await statusOf(row);
  await saveEvidence(p, `${shot}-before`);
  let popup = "";
  const msg = await act(p, shot, async () => {
    await rowBtns(row).first().click();
    await p.waitForTimeout(1500);
    const d = dialog(p);
    if (await d.isVisible().catch(() => false)) {
      popup = clean(await d.innerText());
      await p.screenshot({ path: `${EVIDENCE_DIR}/${shot}-popup.png` });
      say(
        `${shot} | pop-up: ${JSON.stringify(popup)} buttons: ${JSON.stringify(await buttonNames(d))}`,
      );
      if (choose) await d.getByRole("button", { name: choose }).click();
    }
  });
  await p.waitForTimeout(4000);
  return { before, popup, msg };
}

async function reviewRow(p: Page, who: Who, lead: string): Promise<Locator> {
  await goReady(
    p,
    "/faculty/review-questions",
    p.getByText("Review Questions", { exact: true }).first(),
    who,
  );
  await expect(listRows(p).first()).toBeVisible({ timeout: 30_000 });
  for (let pg = 0; pg < 6; pg++) {
    const row = rowOf(p, lead);
    if (await row.isVisible().catch(() => false)) return row;
    const next = p.getByRole("button", { name: /next page/i });
    if (!(await next.isEnabled().catch(() => false))) break;
    await next.click();
    await p.waitForTimeout(1500);
  }
  return rowOf(p, lead);
}

async function deptRow(p: Page, who: Who, lead: string) {
  await goReady(
    p,
    "/faculty/departmental-bank",
    p.getByText("Departmental Bank", { exact: true }).first(),
    who,
  );
  await expect(p.getByText(EMPTY).or(listRows(p).first())).toBeVisible({
    timeout: 30_000,
  });
  const sb = searchBox(p);
  if (await sb.isEnabled().catch(() => false)) {
    await sb.fill(lead);
    await p.waitForTimeout(2500);
  }
  return rowOf(p, lead);
}

// One decision on a Review Questions row: 0 = approve, 1 = return for revision, 2 = reject.
async function decide(
  p: Page,
  row: Locator,
  which: 0 | 1 | 2,
  shot: string,
  feedback?: string,
) {
  const confirmName =
    which === 0
      ? /approve|confirm|yes|ok/i
      : which === 2
        ? /reject|confirm|yes|ok/i
        : /send back/i;
  return act(p, shot, async () => {
    await rowBtns(row).nth(which).click();
    await p.waitForTimeout(1500);
    const d = dialog(p);
    if (await d.isVisible().catch(() => false)) {
      say(
        `${shot} | pop-up: ${JSON.stringify(clean(await d.innerText()).slice(0, 300))} buttons: ${JSON.stringify(await buttonNames(d))}`,
      );
      await p.screenshot({ path: `${EVIDENCE_DIR}/${shot}-popup.png` });
      if (which === 1) {
        const send = d.getByRole("button", { name: confirmName });
        const emptyOff = await isOff(send);
        say(
          `${shot} | "Send Back for Revision" with an empty feedback box is disabled: ${emptyOff}`,
        );
        expect
          .soft(emptyOff, "a revision can be sent back without feedback")
          .toBe(true);
        await d
          .getByRole("textbox")
          .first()
          .fill(feedback ?? "please fix");
        await p.waitForTimeout(500);
      }
      await d
        .getByRole("button", { name: confirmName })
        .first()
        .click()
        .catch(() => {});
    } else {
      note(`${shot}: no pop-up after the click; the decision was made at once`);
    }
  });
}

// ---------------------------------------------------------------- SQ-10: the HoD's own question
test("SQ-10 (extra test): the HoD sends his own question straight to the Departmental Bank", async ({
  page,
}) => {
  test.setTimeout(900_000);
  await addBankQuestion(page, HOD, J(1), "SQ-10-add");
  const row0 = await bankRowOf(page, HOD, J(1));
  await expect(row0).toBeVisible({ timeout: 30_000 });
  expect
    .soft(await statusOf(row0), "status of a new question")
    .toBe("Not Reviewed");
  say("SQ-10 | buttons on a bank row (HoD):", await rowBtns(row0).count());
  const s = await submitFromRow(page, HOD, J(1), "SQ-10-submit", /to bank/i);
  say(
    "SQ-10 | pop-up:",
    JSON.stringify(s.popup),
    "messages:",
    JSON.stringify(s.msg),
  );
  expect
    .soft(s.popup, "the HoD gets no choice between To Review and To Bank")
    .toMatch(/As the HoD for this course/i);
  const row = await bankRowOf(page, HOD, J(1));
  await saveEvidence(page, "SQ-10-bank-after");
  expect.soft(await statusOf(row), "status after To Bank").toBe("Approved");
  expect
    .soft(
      await isOff(rowBtns(row).first()),
      "the green arrow is still active after To Bank",
    )
    .toBe(true);

  const rr = await reviewRow(page, HOD, J(1));
  await saveEvidence(page, "SQ-10-review");
  const inReview = await rr.isVisible().catch(() => false);
  say(
    "SQ-10 | listed in Review Questions:",
    inReview,
    inReview ? JSON.stringify(clean(await rr.innerText())) : "",
  );
  expect
    .soft(inReview, "the question is not listed in Review Questions")
    .toBe(true);
  if (inReview) {
    expect
      .soft(await statusOf(rr), "status in Review Questions")
      .toBe("Approved");
    expect
      .soft(clean(await rr.innerText()), "submitted by")
      .toMatch(/Dr\. Asad Mansoor/);
  }

  const dr = await deptRow(page, HOD, J(1));
  await saveEvidence(page, "SQ-10-departmental");
  const inDept = await dr.isVisible().catch(() => false);
  say(
    "SQ-10 | in the Departmental Bank:",
    inDept,
    inDept ? JSON.stringify(clean(await dr.innerText())) : "",
  );
  say(
    "SQ-10 | Departmental Bank columns:",
    JSON.stringify(await headers(page)),
  );
  expect(inDept, "the question is not in the Departmental Bank").toBe(true);
  expect
    .soft(
      await rowBtns(dr).count(),
      "buttons on a Departmental Bank row (Edit, Delete)",
    )
    .toBe(2);
});

// ---------------------------------------------------------------- SQ-11: the senior submits
test("SQ-11 (extra test): a senior faculty adds three questions and submits them to the HoD", async ({
  browser,
}) => {
  test.setTimeout(1_200_000);
  test.skip(!HAS_SENIOR, "TEST_SENIOR_* or .auth/senior.json is missing");
  const { context, page: p } = await openAs(
    browser,
    SENIOR_AUTH,
    `${COURSE_URL}?tab=question-bank`,
    SENIOR,
  );
  try {
    for (const [i, lead] of [J(2), J(3), J(4)].entries()) {
      await addBankQuestion(p, SENIOR, lead, `SQ-11-add-${i + 2}`);
      const s = await submitFromRow(p, SENIOR, lead, `SQ-11-submit-${i + 2}`);
      say(
        `SQ-11 | ${lead}: status before ${s.before}, pop-up ${JSON.stringify(s.popup)}, messages ${JSON.stringify(s.msg)}`,
      );
      expect.soft(s.popup, `${lead}: the senior gets a pop-up`).toBe("");
      expect
        .soft(s.msg, `${lead}: message after the submit`)
        .toMatch(/submitted to HoD/i);
      const row = await bankRowOf(p, SENIOR, lead);
      await saveEvidence(p, `SQ-11-after-${i + 2}`);
      expect
        .soft(await statusOf(row), `${lead}: status after the submit`)
        .toBe("Under Review");
      expect
        .soft(
          await isOff(rowBtns(row).first()),
          `${lead}: the green arrow is still active`,
        )
        .toBe(true);
      say(
        `SQ-11 | ${lead}: buttons on the row now: ${await rowBtns(row).count()}`,
      );
    }
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------- SQ-12: what the HoD sees
test("SQ-12 (extra test): the HoD sees the senior's questions in Review Questions", async ({
  page,
}) => {
  test.setTimeout(600_000);
  test.skip(!HAS_SENIOR, "TEST_SENIOR_* or .auth/senior.json is missing");
  for (const lead of [J(2), J(3), J(4)]) {
    const row = await reviewRow(page, HOD, lead);
    const there = await row.isVisible().catch(() => false);
    expect.soft(there, `${lead} is not listed in Review Questions`).toBe(true);
    if (!there) continue;
    const t = clean(await row.innerText());
    say(`SQ-12 | ${lead}:`, JSON.stringify(t));
    expect.soft(await statusOf(row), `${lead}: status`).toBe("Under Review");
    expect.soft(t, `${lead}: submitted by`).toMatch(/Umar Ahmad/);
    expect
      .soft(
        await rowBtns(row).count(),
        `${lead}: action icons (approve, return, reject)`,
      )
      .toBe(3);
  }
  const first = await reviewRow(page, HOD, J(2));
  await saveEvidence(page, "SQ-12-review");
  say("SQ-12 | Review Questions columns:", JSON.stringify(await headers(page)));
  const tips: string[] = [];
  const btns = rowBtns(first);
  for (let i = 0; i < (await btns.count()); i++) {
    await btns
      .nth(i)
      .hover()
      .catch(() => {});
    await page.waitForTimeout(600);
    tips.push(
      clean(
        await page
          .getByRole("tooltip")
          .last()
          .innerText()
          .catch(() => ""),
      ),
    );
    await page.mouse.move(0, 0);
  }
  say("SQ-12 | the hover texts of the three icons:", JSON.stringify(tips));
  // is the HoD told about the submission? (look for the notification button in the top bar)
  let shown = false;
  const hb = page.locator("button:visible");
  const count = Math.min(await hb.count(), 10);
  for (let i = 0; i < count && !shown; i++) {
    try {
      await hb.nth(i).hover({ timeout: 2000 });
      await page.waitForTimeout(600);
      const tip = clean(
        await page
          .getByRole("tooltip")
          .last()
          .innerText({ timeout: 800 })
          .catch(() => ""),
      );
      await page.mouse.move(0, 0);
      if (!/notif/i.test(tip)) continue;
      await hb.nth(i).click();
      await page.waitForTimeout(1500);
      const menu = clean(
        await page
          .locator("[role=menu], .MuiPopover-root, [role=presentation]")
          .last()
          .innerText()
          .catch(() => ""),
      );
      say(
        "SQ-12 | the notification list of the HoD:",
        JSON.stringify(menu.slice(0, 600)),
      );
      await saveEvidence(page, "SQ-12-notifications");
      note(
        `the HoD's notification list after the senior's submit: ${menu.slice(0, 200) || "empty"}`,
      );
      await page.keyboard.press("Escape");
      shown = true;
    } catch {
      /* this button has no tooltip: try the next one */
    }
  }
  if (!shown) note("the notification button was not found by the test");
});

// ---------------------------------------------------------------- SQ-13: approve
test("SQ-13 (extra test): the HoD approves a question and it reaches the Departmental Bank", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  test.skip(!HAS_SENIOR, "TEST_SENIOR_* or .auth/senior.json is missing");
  const row = await reviewRow(page, HOD, J(2));
  await expect(row, `${J(2)} is not in Review Questions`).toBeVisible({
    timeout: 30_000,
  });
  const msg = await decide(page, row, 0, "SQ-13-approve");
  say("SQ-13 | message after Approve:", JSON.stringify(msg));
  await page.waitForTimeout(3000);
  const after = await reviewRow(page, HOD, J(2));
  await saveEvidence(page, "SQ-13-review-after");
  expect
    .soft(await statusOf(after), "status in Review Questions after Approve")
    .toBe("Approved");
  const offs = await Promise.all(
    [0, 1, 2].map(async (i) => isOff(rowBtns(after).nth(i))),
  );
  say(
    "SQ-13 | the three icons are disabled after approval:",
    JSON.stringify(offs),
  );
  expect
    .soft(
      offs.every(Boolean),
      "the action icons are still active on an approved question",
    )
    .toBe(true);

  const dr = await deptRow(page, HOD, J(2));
  await saveEvidence(page, "SQ-13-departmental");
  const inDept = await dr.isVisible().catch(() => false);
  say(
    "SQ-13 | in the Departmental Bank:",
    inDept,
    inDept ? JSON.stringify(clean(await dr.innerText())) : "",
  );
  expect(inDept, "the approved question is not in the Departmental Bank").toBe(
    true,
  );
  expect
    .soft(clean(await dr.innerText()), "author in the Departmental Bank")
    .toMatch(/Umar Ahmad/);

  // what the senior sees
  const { context, page: p } = await openAs(
    browser,
    SENIOR_AUTH,
    `${COURSE_URL}?tab=question-bank`,
    SENIOR,
  );
  try {
    const sr = await bankRowOf(p, SENIOR, J(2));
    await saveEvidence(p, "SQ-13-senior");
    expect
      .soft(await statusOf(sr), "the senior's status after approval")
      .toBe("Approved");
    say(
      "SQ-13 | the senior's buttons on the approved question:",
      await rowBtns(sr).count(),
    );
    expect
      .soft(
        await isOff(rowBtns(sr).first()),
        "the senior's green arrow is active on an approved question",
      )
      .toBe(true);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------- SQ-14: return for revision
test("SQ-14 (extra test): the HoD returns a question for revision (feedback is required)", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(!HAS_SENIOR, "TEST_SENIOR_* or .auth/senior.json is missing");
  const row = await reviewRow(page, HOD, J(3));
  await expect(row, `${J(3)} is not in Review Questions`).toBeVisible({
    timeout: 30_000,
  });
  const msg = await decide(page, row, 1, "SQ-14-revision", "please fix");
  say("SQ-14 | message after Send Back:", JSON.stringify(msg));
  await page.waitForTimeout(3000);
  const after = await reviewRow(page, HOD, J(3));
  await saveEvidence(page, "SQ-14-review-after");
  expect
    .soft(await statusOf(after), "status in Review Questions after the return")
    .toBe("Revision Requested");

  const { context, page: p } = await openAs(
    browser,
    SENIOR_AUTH,
    `${COURSE_URL}?tab=question-bank`,
    SENIOR,
  );
  try {
    const sr = await bankRowOf(p, SENIOR, J(3));
    await saveEvidence(p, "SQ-14-senior");
    expect
      .soft(await statusOf(sr), "the senior's status after the return")
      .toBe("Revision Requested");
    const n = await rowBtns(sr).count();
    say(
      "SQ-14 | the senior's buttons on the returned question:",
      n,
      "(green arrow disabled:",
      await isOff(rowBtns(sr).first()),
      ")",
    );
    expect
      .soft(
        await isOff(rowBtns(sr).first()),
        "the senior cannot send a returned question again",
      )
      .toBe(false);
    expect
      .soft(
        n,
        "buttons on a returned question (send, Manual Review, edit, delete)",
      )
      .toBe(4);
    // the HoD's feedback is shown on the Question Details page (click the question text, not the edit button)
    await sr.getByText(J(3)).first().click();
    await p.waitForTimeout(5000);
    await dismissGuides(p);
    const details = clean(await bodyText(p));
    await saveEvidence(p, "SQ-14-senior-details");
    say(
      "SQ-14 | the question details page:",
      p.url(),
      "feedback box shown:",
      details.includes("HoD Feedback"),
      "text shown:",
      details.includes("please fix"),
    );
    expect
      .soft(
        details.includes("HoD Feedback") && details.includes("please fix"),
        "the HoD's feedback is not shown to the senior on the Question Details page",
      )
      .toBe(true);
    await bankTabOf(p, SENIOR);
    // send it again
    const again = await submitFromRow(p, SENIOR, J(3), "SQ-14-resubmit");
    say(
      "SQ-14 | the senior sends it again:",
      JSON.stringify(again.msg),
      "pop-up:",
      JSON.stringify(again.popup),
    );
    const sr2 = await bankRowOf(p, SENIOR, J(3));
    expect
      .soft(await statusOf(sr2), "status after the question is sent again")
      .toBe("Under Review");
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------- SQ-15: reject
test("SQ-15 (extra test): the HoD rejects a question", async ({
  page,
  browser,
}) => {
  test.setTimeout(900_000);
  test.skip(!HAS_SENIOR, "TEST_SENIOR_* or .auth/senior.json is missing");
  const row = await reviewRow(page, HOD, J(4));
  await expect(row, `${J(4)} is not in Review Questions`).toBeVisible({
    timeout: 30_000,
  });
  const msg = await decide(page, row, 2, "SQ-15-reject");
  say("SQ-15 | message after Reject:", JSON.stringify(msg));
  await page.waitForTimeout(3000);
  const after = await reviewRow(page, HOD, J(4));
  await saveEvidence(page, "SQ-15-review-after");
  expect
    .soft(await statusOf(after), "status in Review Questions after Reject")
    .toBe("Rejected");

  const { context, page: p } = await openAs(
    browser,
    SENIOR_AUTH,
    `${COURSE_URL}?tab=question-bank`,
    SENIOR,
  );
  try {
    const sr = await bankRowOf(p, SENIOR, J(4));
    await saveEvidence(p, "SQ-15-senior");
    expect
      .soft(await statusOf(sr), "the senior's status after the rejection")
      .toBe("Rejected");
    const n = await rowBtns(sr).count();
    const arrowOff = await isOff(rowBtns(sr).first());
    say(
      "SQ-15 | the senior's buttons on the rejected question:",
      n,
      "(green arrow disabled:",
      arrowOff,
      ")",
    );
    expect
      .soft(arrowOff, "the senior can send a rejected question again")
      .toBe(true);
    expect
      .soft(
        n,
        "buttons on a rejected question (send, Manual Review, edit, delete)",
      )
      .toBe(4);
    note(
      `a rejected question can be edited and deleted by the senior but cannot be sent to the HoD again (green arrow ${arrowOff ? "disabled" : "active"})`,
    );
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------- SQ-16: deleted from the Departmental Bank
test("SQ-16 (extra test): a question deleted from the Departmental Bank (what its Question Bank row says)", async ({
  page,
}) => {
  test.setTimeout(600_000);
  for (const lead of [J(1), J(2)]) {
    if (lead === J(2) && !HAS_SENIOR) continue;
    const dr = await deptRow(page, HOD, lead);
    await expect(dr, `${lead} is not in the Departmental Bank`).toBeVisible({
      timeout: 30_000,
    });
    await rowBtns(dr).last().click();
    await page.waitForTimeout(1000);
    const d = dialog(page);
    say(
      `SQ-16 | ${lead}: delete pop-up:`,
      JSON.stringify(clean(await d.innerText().catch(() => "")).slice(0, 300)),
    );
    await saveEvidence(page, `SQ-16-${lead.slice(-1)}-dialog`);
    const msg = await act(page, `SQ-16-${lead.slice(-1)}`, () =>
      d.getByRole("button", { name: "Delete", exact: true }).click(),
    );
    say(`SQ-16 | ${lead}: message after the delete:`, JSON.stringify(msg));
    await page.waitForTimeout(3000);
    const gone = !(await (await deptRow(page, HOD, lead))
      .isVisible()
      .catch(() => false));
    expect
      .soft(gone, `${lead} is still in the Departmental Bank after Delete`)
      .toBe(true);
    const row = await bankRowOf(page, HOD, lead);
    await saveEvidence(page, `SQ-16-${lead.slice(-1)}-bank`);
    const st = await statusOf(row);
    say(
      `SQ-16 | ${lead}: Question Bank row after the delete: status ${st}, green arrow disabled ${await isOff(rowBtns(row).first())}`,
    );
    expect
      .soft(
        st,
        `${lead}: after the delete from the Departmental Bank its Question Bank row still says Approved (and cannot be sent again)`,
      )
      .not.toBe("Approved");
  }
});

// ============================================================ SQ-99: clean-up
test("SQ-99: clean-up (delete everything made by the tests and compare the numbers)", async ({
  page,
}) => {
  test.setTimeout(900_000);
  await deleteRowsWithPrefix(page, "tab");
  await deleteRowsWithPrefix(page, "dept");
  await deleteRowsWithPrefix(page, "bank");
  await openTab(page);
  const rows = await listTotal(page);
  const n = await courseNumbers(page);
  const b = readBase() ?? base;
  say(
    "SQ-99 | rows:",
    rows,
    "numbers:",
    JSON.stringify(n),
    "start:",
    JSON.stringify(b),
  );
  try {
    await goReady(
      page,
      "/faculty/review-questions",
      page.getByText("Review Questions", { exact: true }).first(),
      HOD,
    );
    await page.waitForTimeout(2500);
    const left = await listRows(page).filter({ hasText: PREFIX }).count();
    say(
      "SQ-99 | qa_sq_ rows left in Review Questions (it has no delete button):",
      left,
    );
    if (left > 0)
      note(
        `Review Questions still lists ${left} ${PREFIX} row(s) after their questions were deleted (the page has no delete button)`,
      );
  } catch {
    /* only a look */
  }
  await saveEvidence(page, "SQ-99");
  expect.soft(rows, "student questions left").toBe(b.startRows);
  expect
    .soft(n.studentTile, "the Student Questions tile")
    .toBe(b.startStudentTile);
  expect.soft(n.bankTile, "the Bank Questions tile").toBe(b.startBank);
});
