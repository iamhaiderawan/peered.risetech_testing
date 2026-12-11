import { test, expect, Page, Browser, Locator } from "@playwright/test";
import fs from "fs";

// Student Questions - DISCOVERY run (Module 7). It only LOOKS and writes down what the site shows.
// The one thing it makes is a single student question whose lead-in is qa_sq_disc; it deletes it at the end.
// It never confirms "Add to Question Bank" and never confirms any delete except its own qa_sq_disc question.
// Your hand-made question (qa_sq_first) is not touched. Screenshots go to evidence/student-questions-discovery/.
// At the end it prints a short summary (and saves it to summary.txt in the same folder).

const AUTH_FILE = ".auth/faculty.json";
const STUDENT_AUTH = ".auth/student.json";
const JUNIOR_AUTH = ".auth/faculty3.json";
const DIR = "evidence/student-questions-discovery";
const COURSE_URL = (
  process.env.RES_PATH ?? "/faculty/courses/6af55f1c1d34b3a65edffbee"
).split("?")[0];
const TAB_URL = `${COURSE_URL}?tab=student-questions`;
const COURSE = "qa_course";
const DISC = "qa_sq_disc";
let TARGET = DISC; // the question the faculty/junior steps look at (falls back to qa_sq_first if qa_sq_disc was not made)
const STUDENT_EMAIL = process.env.TEST_STUDENT_EMAIL ?? "";
const STUDENT_PASSWORD = process.env.TEST_STUDENT_PASSWORD ?? "";
const JUNIOR_EMAIL = process.env.TEST_FACULTY3_EMAIL ?? "";
const JUNIOR_PASSWORD = process.env.TEST_FACULTY3_PASSWORD ?? "";

test.use({ storageState: AUTH_FILE });
test.describe.configure({ retries: 0, timeout: 600_000 });

test.beforeAll(() => {
  fs.mkdirSync(DIR, { recursive: true });
});

// ---------- helpers ----------

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const found: string[] = [];
function rec(key: string, value: unknown) {
  const v = typeof value === "string" ? value : JSON.stringify(value);
  const line = `${key}: ${v}`;
  found.push(line);
  console.log("FOUND |", line);
}
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    rec(`${name} FAILED`, String(e).split("\n")[0].slice(0, 220));
  }
}
async function shot(page: Page, name: string) {
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${DIR}/${name}.png` }).catch(() => {});
}
const bodyText = (page: Page) => page.locator("body").innerText();
const lines = async (page: Page) =>
  new Set(
    (await bodyText(page))
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
  );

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

// Native browser pop-ups are DISMISSED here (not accepted) so a look can never confirm something.
async function guard(page: Page) {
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
  page.on("dialog", (d) => {
    rec("a native browser pop-up appeared", `${d.type()}: ${d.message()}`);
    d.dismiss().catch(() => {});
  });
}
test.beforeEach(async ({ page }) => {
  await guard(page);
});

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
  await guard(page);
  await page.goto(home);
  let onLogin = false;
  for (let i = 0; i < 12 && !onLogin; i++) {
    await page.waitForTimeout(1500);
    onLogin = /\/login/.test(page.url());
  }
  if (creds && onLogin) {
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
  if (relogins > 4) throw new Error("the faculty session was lost 5 times");
  await loginAs(page, process.env.TEST_EMAIL!, process.env.TEST_PASSWORD!);
  await expect(page).toHaveURL(/\/faculty\/dashboard/, { timeout: 40_000 });
  await page.context().storageState({ path: AUTH_FILE });
}
async function readyOrRelogin(page: Page, ready: Locator, timeout = 40_000) {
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

const listRows = (page: Page) => page.locator(".MuiDataGrid-row, tbody tr");
const EMPTY = /no questions found/i;
const headers = (page: Page) =>
  page
    .locator(".MuiDataGrid-columnHeader, thead th")
    .allInnerTexts()
    .then((a) => a.map(clean))
    .catch(() => [] as string[]);

async function openTab(page: Page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto(TAB_URL);
    if (
      await readyOrRelogin(
        page,
        page.getByText("Student Questions", { exact: true }).first(),
      )
    )
      break;
  }
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  await expect(page.getByText(EMPTY).or(listRows(page).first())).toBeVisible({
    timeout: 30_000,
  });
}

async function courseNumbers(page: Page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(COURSE_URL);
    if (await readyOrRelogin(page, page.getByText("Bank Questions").first()))
      break;
  }
  await dismissGuides(page);
  await page.waitForTimeout(2000);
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

type Item = { i: number; desc: string; key: string };

// Lists every button inside `scope`: its text, accessible name, title, icon name, tooltip (hover) and whether it is disabled.
async function describeButtons(page: Page, scope: Locator): Promise<Item[]> {
  const btns = scope.locator("button, [role=button]");
  const n = await btns.count();
  const out: Item[] = [];
  for (let i = 0; i < n; i++) {
    const b = btns.nth(i);
    const text = clean(await b.innerText().catch(() => ""));
    const aria = (await b.getAttribute("aria-label").catch(() => "")) ?? "";
    const title = (await b.getAttribute("title").catch(() => "")) ?? "";
    const icon =
      (await b
        .locator("svg")
        .first()
        .getAttribute("data-testid")
        .catch(() => "")) ?? "";
    const dis =
      (await b.isDisabled().catch(() => false)) ||
      (await b.getAttribute("aria-disabled").catch(() => "")) === "true";
    let tip = "";
    try {
      await b.hover({ timeout: 2500 });
      await page.waitForTimeout(600);
      tip = clean(
        await page
          .getByRole("tooltip")
          .last()
          .innerText({ timeout: 700 })
          .catch(() => ""),
      );
    } catch {
      /* no tooltip */
    }
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    const desc = `#${i} text="${text}" aria="${aria}" title="${title}" icon="${icon}" tooltip="${tip}"${dis ? " DISABLED" : ""}`;
    out.push({
      i,
      desc,
      key: `${text} ${aria} ${title} ${icon} ${tip}`.toLowerCase(),
    });
  }
  return out;
}

const anyDialog = (page: Page) =>
  page.locator("[role=dialog], [role=alertdialog], .MuiDialog-root").last();

// Reads a pop-up (text and buttons), takes a picture and CLOSES it without confirming.
async function readAndCancel(page: Page, label: string) {
  await page.waitForTimeout(1800);
  const d = anyDialog(page);
  if (!(await d.isVisible().catch(() => false))) {
    rec(`${label}: pop-up`, "none appeared");
    await shot(page, `${label}-nopopup`);
    return;
  }
  rec(`${label}: pop-up text`, clean(await d.innerText()).slice(0, 600));
  rec(
    `${label}: pop-up buttons`,
    await d
      .locator("button")
      .evaluateAll((els) =>
        els.map(
          (e) =>
            (e.textContent || "").trim() ||
            e.getAttribute("aria-label") ||
            "(no name)",
        ),
      ),
  );
  await shot(page, label);
  const cancel = d
    .getByRole("button", { name: /^(cancel|close|no|back|not now)$/i })
    .first();
  if (await cancel.isVisible().catch(() => false))
    await cancel.click().catch(() => {});
  else await page.keyboard.press("Escape");
  await page.waitForTimeout(1000);
  if (
    await anyDialog(page)
      .isVisible()
      .catch(() => false)
  ) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(800);
  }
  rec(
    `${label}: pop-up closed without confirming`,
    !(await anyDialog(page)
      .isVisible()
      .catch(() => false)),
  );
}

// ---------- the student's form ----------

const optBoxes = (page: Page) =>
  page.locator('textarea[name^="mcqs.0.options."]');
async function fillGood(page: Page, lead: string) {
  await page
    .getByRole("textbox", { name: /clinical scenario/ })
    .fill(`${lead} scenario`);
  await page.getByRole("textbox", { name: /actual question/ }).fill(lead);
  while ((await optBoxes(page).count()) < 4) {
    await page
      .getByRole("button", { name: /add option/i })
      .first()
      .click();
    await page.waitForTimeout(400);
  }
  for (const [i, t] of ["one", "two", "three", "four"].entries())
    await optBoxes(page).nth(i).fill(t);
  await page.locator("div").filter({ hasText: /^C$/ }).first().click();
  await page
    .getByRole("textbox", { name: /clear explanation/ })
    .fill(`${lead} explanation`);
}

// The student's session lands on the "course-gate" page (Select a course to continue). He must pick the course first.
async function pickCourse(page: Page) {
  if (!/course-gate/.test(page.url())) return;
  await dismissGuides(page);
  rec("student is on the course-gate page", `choosing ${COURSE}`);
  await page.getByText(COURSE, { exact: true }).first().click();
  await page.waitForTimeout(5000);
  await dismissGuides(page);
  rec("student address after choosing the course", page.url());
}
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

async function studentMyQuestions(page: Page) {
  await studentHome(page);
  await page.goto("/student/my-questions");
  await expect(
    page.getByText("My Questions", { exact: true }).first(),
  ).toBeVisible({ timeout: 40_000 });
  await page.waitForTimeout(2500);
  await dismissGuides(page);
  if (!(await bodyText(page)).includes(COURSE)) {
    rec("student: My Questions did not show the course", COURSE);
    await page.goto("/student/course-gate");
    await page.waitForTimeout(3000);
    await dismissGuides(page);
    await page.getByText(COURSE, { exact: true }).first().click();
    await page.waitForTimeout(4000);
    await page.goto("/student/my-questions");
    await page.waitForTimeout(3000);
  }
}

// ============================================================ D1: the student
test("D1: the student's side (look, then make one question)", async ({
  browser,
}) => {
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openAs(
    browser,
    STUDENT_AUTH,
    "/student/dashboard",
    {
      email: STUDENT_EMAIL,
      password: STUDENT_PASSWORD,
    },
  );
  try {
    await step("D1 dashboard", async () => {
      await s.waitForTimeout(3000);
      rec("student address at the start", s.url());
      await studentHome(s);
      await shot(s, "D1-student-dashboard");
      const m = clean(await bodyText(s)).match(/My Questions\s*(\d+)/);
      rec(
        "student dashboard: My Questions tile before",
        m ? Number(m[1]) : "not found",
      );
      rec("student address", s.url());
    });

    await step("D1 questions menu", async () => {
      await s.getByText("Questions", { exact: true }).first().hover();
      await s.waitForTimeout(900);
      rec(
        "student: top bar Questions menu",
        (await s.getByRole("menuitem").allInnerTexts()).map(clean),
      );
      await shot(s, "D1-student-menu");
      await s.mouse.move(0, 0);
    });

    await step("D1 my questions (before)", async () => {
      await studentMyQuestions(s);
      rec("student My Questions address", s.url());
      rec("student My Questions columns", await headers(s));
      rec(
        "student My Questions: page text (first 500)",
        clean(await bodyText(s)).slice(0, 500),
      );
      const rows = listRows(s);
      rec("student My Questions: rows", await rows.count());
      if (await rows.count()) {
        rec("student: first row text", clean(await rows.first().innerText()));
        for (const it of await describeButtons(s, rows.first()))
          rec("student row button", it.desc);
      }
      rec(
        "student: page buttons",
        (await describeButtons(s, s.locator("main, body").first()))
          .map((x) => x.desc)
          .slice(0, 14),
      );
      await shot(s, "D1-student-my-questions-before");
    });

    await step("D1 make a question", async () => {
      await studentHome(s);
      await s.getByText("My Questions", { exact: true }).first().click();
      await s.waitForURL(/my-questions/, { timeout: 30_000 });
      await s.waitForTimeout(2500);
      await dismissGuides(s);
      await s
        .getByRole("button", { name: /add question/i })
        .first()
        .click();
      await expect(
        s.getByRole("textbox", { name: /actual question/ }),
      ).toBeVisible({ timeout: 30_000 });
      rec("student add page address", s.url());
      rec(
        "student add page: text (first 500)",
        clean(await bodyText(s)).slice(0, 500),
      );
      await fillGood(s, DISC);
      await shot(s, "D1-student-form-filled");
      const before = await lines(s);
      const t0 = Date.now();
      await s.getByRole("button", { name: "Save", exact: true }).click();
      const seen = new Set<string>();
      let ok = false;
      for (let sec = 0; sec < 150 && !ok; sec++) {
        await s.waitForTimeout(1000);
        if (sec === 2)
          await s.screenshot({ path: `${DIR}/D1-student-save-message.png` });
        for (const l of await lines(s)) if (!before.has(l)) seen.add(l);
        ok =
          (await s
            .getByRole("heading", { name: "Question Feedback" })
            .isVisible()
            .catch(() => false)) ||
          [...seen].some((l) => /success|added|saved|submitted/i.test(l));
      }
      rec("student save: worked", ok);
      rec("student save: took seconds", Math.round((Date.now() - t0) / 1000));
      rec("student save: new text on the screen", [...seen].slice(0, 12));
      await shot(s, "D1-student-after-save");
      const fb = s.getByRole("heading", { name: "Question Feedback" });
      if (await fb.isVisible().catch(() => false)) {
        rec(
          "student: Question Feedback pop-up text",
          clean(await bodyText(s)).slice(0, 500),
        );
        await fb
          .getByRole("button")
          .click()
          .catch(() => {});
      }
    });

    await step("D1 my questions (after)", async () => {
      await studentMyQuestions(s);
      const row = listRows(s).filter({ hasText: DISC }).first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      rec("student: new row text", clean(await row.innerText()));
      for (const it of await describeButtons(s, row))
        rec("student new-row button", it.desc);
      await shot(s, "D1-student-my-questions-after");
      const m = clean(
        await (async () => {
          await studentHome(s);
          await s.waitForTimeout(2000);
          return bodyText(s);
        })(),
      ).match(/My Questions\s*(\d+)/);
      rec(
        "student dashboard: My Questions tile after",
        m ? Number(m[1]) : "not found",
      );
    });
  } finally {
    await context.close();
  }
});

// ============================================================ D2: the faculty
test("D2: the faculty's side (look and open pop-ups, never confirm)", async ({
  page,
}) => {
  await step("D2 numbers", async () => {
    const n = await courseNumbers(page);
    rec("faculty course numbers (badge, tiles)", n);
    await shot(page, "D2-course-page");
  });

  await openTab(page);
  await step("D2 tab", async () => {
    rec("faculty tab address", page.url());
    rec("faculty columns", await headers(page));
    const s = page.getByPlaceholder(/Search by question/i);
    rec(
      "faculty search: enabled",
      await s.isEnabled().catch(() => "not found"),
    );
    rec(
      "faculty search: placeholder",
      (await s.getAttribute("placeholder").catch(() => "")) ?? "",
    );
    rec(
      "faculty Export: enabled",
      await page
        .getByRole("button", { name: /^\s*export\s*$/i })
        .first()
        .isEnabled()
        .catch(() => "not found"),
    );
    rec("faculty list: rows on the page", await listRows(page).count());
    const t = clean(await bodyText(page)).match(/\d+[–-]\d+ of \d+/);
    rec("faculty list: the 'x of y' text", t ? t[0] : "not found");
    for (const [i, r] of (await listRows(page).allInnerTexts()).entries())
      rec(`faculty row ${i}`, clean(r).slice(0, 220));
    await shot(page, "D2-tab");
  });

  let row = listRows(page).filter({ hasText: DISC }).first();
  let have = await row.isVisible().catch(() => false);
  rec("faculty sees the new question qa_sq_disc", have);
  if (!have) {
    TARGET = "qa_sq_first";
    row = listRows(page).filter({ hasText: TARGET }).first();
    have = await row.isVisible().catch(() => false);
    rec("faculty: using qa_sq_first for the look instead", have);
  }
  if (!have) return;

  let items: Item[] = [];
  await step("D2 row buttons", async () => {
    items = await describeButtons(page, row);
    for (const it of items) rec("faculty row button", it.desc);
  });
  const find = (re: RegExp) => items.find((x) => re.test(x.key));

  const reopen = async () => {
    await openTab(page);
    return listRows(page).filter({ hasText: TARGET }).first();
  };

  await step("D2 Delete pop-up", async () => {
    const it = find(/delete|remove|trash/);
    if (!it) return rec("faculty: Delete button", "not found by name");
    await row.locator("button, [role=button]").nth(it.i).click();
    await readAndCancel(page, "D2-delete-popup");
  });

  await step("D2 Add to bank pop-up", async () => {
    const r = await reopen();
    const it = find(/bank|library|add|move|publish|approve/);
    if (!it) return rec("faculty: Add to bank button", "not found by name");
    await r.locator("button, [role=button]").nth(it.i).click();
    await readAndCancel(page, "D2-addbank-popup");
    const still = await (await reopen()).isVisible().catch(() => false);
    rec("question still in the tab after cancelling Add to bank", still);
  });

  await step("D2 Manual Review", async () => {
    const r = await reopen();
    const it = find(/review/);
    if (!it) return rec("faculty: Manual Review button", "not found by name");
    const popup = page
      .context()
      .waitForEvent("page", { timeout: 4000 })
      .catch(() => null);
    await r.locator("button, [role=button]").nth(it.i).click();
    const np = await popup;
    const p = np ?? page;
    await p.waitForTimeout(4000);
    await dismissGuides(p);
    rec("Manual Review: opened in a new tab", !!np);
    rec("Manual Review address", p.url());
    rec(
      "Manual Review: page text (first 900)",
      clean(await bodyText(p)).slice(0, 900),
    );
    rec(
      "Manual Review: buttons",
      (await describeButtons(p, p.locator("main, body").first()))
        .map((x) => x.desc)
        .slice(0, 16),
    );
    await shot(p, "D2-manual-review");
    if (np) await np.close().catch(() => {});
  });

  await step("D2 numbers after", async () => {
    const n = await courseNumbers(page);
    rec("faculty course numbers with one student question", n);
  });
});

// ============================================================ D3: the junior faculty
test("D3: the junior faculty's side", async ({ browser }) => {
  test.skip(
    !JUNIOR_EMAIL || !fs.existsSync(JUNIOR_AUTH),
    "TEST_FACULTY3_* or .auth/faculty3.json is missing",
  );
  const { context, page: j } = await openAs(browser, JUNIOR_AUTH, TAB_URL, {
    email: JUNIOR_EMAIL,
    password: JUNIOR_PASSWORD,
  });
  try {
    await step("D3 tab", async () => {
      await j.waitForTimeout(4000);
      await dismissGuides(j);
      rec("junior address", j.url());
      rec("junior columns", await headers(j));
      const row = listRows(j).filter({ hasText: TARGET }).first();
      const have = await row.isVisible().catch(() => false);
      rec(`junior sees ${TARGET}`, have);
      if (have)
        for (const it of await describeButtons(j, row))
          rec("junior row button", it.desc);
      await shot(j, "D3-junior-tab");
    });
  } finally {
    await context.close();
  }
});

// ============================================================ D4: the student on the faculty page
test("D4: a student opens the faculty's Student Questions address", async ({
  browser,
}) => {
  test.skip(
    !STUDENT_EMAIL || !fs.existsSync(STUDENT_AUTH),
    "TEST_STUDENT_* or .auth/student.json is missing",
  );
  const { context, page: s } = await openAs(browser, STUDENT_AUTH, TAB_URL, {
    email: STUDENT_EMAIL,
    password: STUDENT_PASSWORD,
  });
  try {
    await studentHome(s);
    await s.goto(TAB_URL);
    await s.waitForTimeout(4000);
    rec("student on the faculty address: ends at", s.url());
    rec(
      "student on the faculty address: text (first 200)",
      clean(await bodyText(s)).slice(0, 200),
    );
    await shot(s, "D4-student-on-faculty-page");
  } finally {
    await context.close();
  }
});

// ============================================================ D5: clean-up (only qa_sq_disc)
test("D5: delete the qa_sq_disc question", async ({ page }) => {
  await step("D5 delete", async () => {
    for (let round = 0; round < 3; round++) {
      await openTab(page);
      const row = listRows(page).filter({ hasText: DISC }).first();
      if (!(await row.isVisible().catch(() => false))) break;
      const del = row.getByLabel(/delete/i).first();
      if (!(await del.isVisible().catch(() => false))) {
        rec(
          "clean-up",
          "no delete button found by name: delete qa_sq_disc by hand",
        );
        return;
      }
      await del.click();
      await page.waitForTimeout(900);
      const d = anyDialog(page);
      await d
        .getByRole("button", { name: "Delete", exact: true })
        .click()
        .catch(() => {});
      await page.waitForTimeout(4000);
    }
    await openTab(page);
    const left = await listRows(page).filter({ hasText: DISC }).count();
    rec("clean-up: qa_sq_disc rows left", left);
    await shot(page, "D5-after-cleanup");
  });
});

// ============================================================ summary
test("D6: summary", async () => {
  const text = found.join("\n");
  fs.writeFileSync(`${DIR}/summary.txt`, text);
  console.log("\n===== DISCOVERY SUMMARY =====");
  for (const l of found) console.log(l);
  console.log("===== END =====");
});
