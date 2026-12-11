import { test as setup, expect } from "@playwright/test";
import fs from "fs";

// Logs in as faculty ONCE and saves the session, so the other test files
// (Dashboard and later modules) do not have to log in again.
// The saved file is private: it must stay in .gitignore (.auth/).

const AUTH_FILE = ".auth/faculty.json";
const STUDENT_AUTH_FILE = ".auth/student.json";

setup("log in as faculty and save the session", async ({ page }) => {
  fs.mkdirSync(".auth", { recursive: true });

  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(process.env.TEST_EMAIL!);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(process.env.TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign In" }).click();

  // The Quick Tour opens by itself on the first visit. Skip it, so the site
  // remembers it was seen (it is kept in the browser's local storage).
  const skip = page.getByRole("button", { name: "Skip" });
  try {
    await skip.waitFor({ state: "visible", timeout: 5000 });
    await skip.click();
  } catch {
    // no tour this time
  }

  await expect(page).toHaveURL(/\/faculty\/dashboard/);
  await page.context().storageState({ path: AUTH_FILE });
});

// The same for the student account: the tests that need a second browser (student view) use this
// saved session, so they never meet the Quick Tour and do not have to log in again.
setup("log in as student and save the session", async ({ page }) => {
  fs.mkdirSync(".auth", { recursive: true });

  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(process.env.TEST_STUDENT_EMAIL!);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(process.env.TEST_STUDENT_PASSWORD!);
  await page.getByRole("button", { name: "Sign In" }).click();

  const skip = page.getByRole("button", { name: "Skip" });
  try {
    await skip.waitFor({ state: "visible", timeout: 5000 });
    await skip.click();
  } catch {
    // no tour this time
  }

  await expect(page).toHaveURL(/\/student\//);
  await page.context().storageState({ path: STUDENT_AUTH_FILE });
});

// The junior faculty account (TEST_FACULTY3_* in .env), for the tests of what a junior may and may not do.
// If the two variables are missing, this step is skipped and the tests that need it skip themselves.
const JUNIOR_AUTH_FILE = ".auth/faculty3.json";

setup("log in as junior faculty and save the session", async ({ page }) => {
  setup.skip(
    !process.env.TEST_FACULTY3_EMAIL || !process.env.TEST_FACULTY3_PASSWORD,
    "no TEST_FACULTY3_* in .env",
  );
  fs.mkdirSync(".auth", { recursive: true });

  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(process.env.TEST_FACULTY3_EMAIL!);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(process.env.TEST_FACULTY3_PASSWORD!);
  await page.getByRole("button", { name: "Sign In" }).click();

  const skip = page.getByRole("button", { name: "Skip" });
  try {
    await skip.waitFor({ state: "visible", timeout: 5000 });
    await skip.click();
  } catch {
    // no tour this time
  }

  await expect(page).toHaveURL(/\/faculty\//);
  await page.context().storageState({ path: JUNIOR_AUTH_FILE });
});

// The senior faculty account (TEST_SENIOR_* in .env: Umar Ahmad), who submits questions to the HoD.
// If the two variables are missing, this step is skipped and the tests that need it skip themselves.
const SENIOR_AUTH_FILE = ".auth/senior.json";

setup("log in as senior faculty and save the session", async ({ page }) => {
  setup.skip(
    !process.env.TEST_SENIOR_EMAIL || !process.env.TEST_SENIOR_PASSWORD,
    "no TEST_SENIOR_* in .env",
  );
  fs.mkdirSync(".auth", { recursive: true });

  await page.goto("/");
  await page.getByRole("link", { name: "Login" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(process.env.TEST_SENIOR_EMAIL!);
  await page
    .getByRole("textbox", { name: "Password" })
    .fill(process.env.TEST_SENIOR_PASSWORD!);
  await page.getByRole("button", { name: "Sign In" }).click();

  const skip = page.getByRole("button", { name: "Skip" });
  try {
    await skip.waitFor({ state: "visible", timeout: 5000 });
    await skip.click();
  } catch {
    // no tour this time
  }

  await expect(page).toHaveURL(/\/faculty\//);
  await page.context().storageState({ path: SENIOR_AUTH_FILE });
});
