import { expect, test, type Locator, type Page } from "@playwright/test";

const BASE_URL = "http://127.0.0.1:4173";
const HARNESS_PATH = "/tests/e2e/harness.html";

type Profile = "small" | "scale" | "empty";
type Role = "interface" | "text" | "monospace";
type PickerKind = "primary" | "fallback";

function profileUrl(profile: Profile): string {
  return `${BASE_URL}${HARNESS_PATH}?profile=${profile}`;
}

function smallPage(): string {
  return profileUrl("small");
}

function scalePage(): string {
  return profileUrl("scale");
}

function emptyPage(): string {
  return profileUrl("empty");
}

// Identity isolation: load the profile, clear persisted harness settings, reload fresh.
async function gotoFresh(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    window.localStorage.clear();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("fonts-folder-input")).toBeVisible();
}

function rolePicker(page: Page, role: Role, kind: PickerKind = "primary"): Locator {
  return page.locator(
    `[data-testid="role-picker"][data-role="${role}"][data-picker-kind="${kind}"]`
  );
}

function rolePickerTrigger(page: Page, role: Role, kind: PickerKind = "primary"): Locator {
  return rolePicker(page, role, kind).getByTestId("role-picker-trigger");
}

function popover(page: Page): Locator {
  return page.getByTestId("font-picker-popover");
}

function popoverOptions(page: Page): Locator {
  return page.locator(
    '[data-testid="font-picker-popover"] [data-testid="font-picker-option"]'
  );
}

function optionBySlug(page: Page, slug: string): Locator {
  return page.locator(
    `[data-testid="font-picker-popover"] [data-testid="font-picker-option"][data-slug="${slug}"]`
  );
}

function filterPill(page: Page, filter: string): Locator {
  return page.locator(
    `[data-testid="font-picker-popover"] [data-testid="font-picker-filter"][data-filter="${filter}"]`
  );
}

// Slugs of real family options only; the Default row has an empty data-family-id.
// One evaluateAll snapshot: reading count() and then attributes per row races the
// picker's list rebuild after a search fill (rows vanish mid-loop).
async function visibleFamilySlugs(page: Page): Promise<string[]> {
  return popoverOptions(page).evaluateAll((elements) =>
    elements.flatMap((element) =>
      element.getAttribute("data-family-id") ? [element.getAttribute("data-slug") ?? ""] : []
    )
  );
}

async function diagnosticsNumber(page: Page, testId: string): Promise<number> {
  const text = await page.getByTestId(testId).textContent();
  const match = text?.match(/\d+/);
  const digits = match?.[0];
  return digits === undefined ? Number.NaN : Number(digits);
}

async function scanCount(page: Page): Promise<number> {
  return diagnosticsNumber(page, "diagnostics-scan-count");
}

async function computedFontFamily(locator: Locator): Promise<string> {
  return locator.evaluate((element) => window.getComputedStyle(element).fontFamily);
}

async function fontsCheck(page: Page, family: string): Promise<boolean> {
  return page.evaluate((name: string) => document.fonts.check(`16px "${name}"`), family);
}

async function clipboardText(page: Page): Promise<string> {
  return page.evaluate(async () => navigator.clipboard.readText());
}

const SMALL_FAMILIES = [
  "geist-serif",
  "ibm-plex-sans",
  "ibm-plex-mono",
  "dm-sans",
  "inter",
  "jetbrains-mono",
  "source-serif-4",
  "noto-sans"
] as const;

test.describe("settings UI harness", () => {
  test("1. onboarding card dismiss and restore persist across reloads", async ({ page }) => {
    await gotoFresh(page, smallPage());

    const card = page.getByTestId("onboarding-card");
    const restore = page.getByTestId("onboarding-restore");

    await expect(card).toBeVisible();
    await expect(card).toContainText("Add your fonts");
    await expect(card.locator("li, [data-step]")).toHaveCount(3);

    await page.getByTestId("onboarding-dismiss").click();
    await expect(card).toBeHidden();
    await expect(restore).toBeVisible();
    await expect(restore).toContainText("Setup guide");

    await page.reload();
    await expect(card).toBeHidden();
    await expect(restore).toBeVisible();

    await restore.click();
    await expect(card).toBeVisible();

    await page.reload();
    await expect(card).toBeVisible();
  });

  test("2. folder bar debounces scans, flags absolute paths, Enter scans at once, Browse fills path", async ({
    page
  }) => {
    test.setTimeout(60_000);
    await gotoFresh(page, smallPage());

    const input = page.getByTestId("fonts-folder-input");
    const reloadState = page.getByTestId("fonts-folder-reload-state");
    const badge = page.getByTestId("fonts-folder-path-badge");

    await expect.poll(async () => scanCount(page)).toBe(1);

    // Clear first so the typed value is exactly the briefed path, then type slowly.
    await input.fill("");
    const typing = input.pressSequentially("custom/fonts", { delay: 40 });
    await expect(reloadState).toHaveAttribute("data-state", "pending");
    expect(await scanCount(page)).toBe(1);
    await typing;

    await expect
      .poll(async () => scanCount(page), { timeout: 5_000 })
      .toBe(2);

    // Fill the absolute path and assert the badge promptly, then replace it below
    // before its 400ms debounce pause elapses, so only one further scan fires.
    await input.fill("/Users/example/MyFonts");
    await expect(badge).toBeVisible();

    await input.fill("");
    await input.fill("fonts2");
    await input.press("Enter");

    await expect
      .poll(async () => scanCount(page), { timeout: 5_000 })
      .toBe(3);
    await expect(badge).toBeHidden();

    await page.getByTestId("fonts-folder-browse").click();
    await expect(input).toHaveValue("/Users/example/Library/Fonts");
    await expect(badge).toBeVisible();
  });

  test("3. folder bar open, reload, and import actions", async ({ page }) => {
    await gotoFresh(page, smallPage());

    await page.getByTestId("fonts-folder-open").click();
    await expect(page.locator("body")).toHaveAttribute("data-folder-opened", "true");

    const before = await scanCount(page);
    await page.getByTestId("fonts-folder-reload").click();
    await expect
      .poll(async () => scanCount(page), { timeout: 5_000 })
      .toBe(before + 1);

    const fileInput = page.getByTestId("fonts-folder-bar").locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "TestFont.ttf",
      mimeType: "font/ttf",
      buffer: Buffer.from("x")
    });
    await expect(page.locator("body")).toHaveAttribute("data-imported-count", "1");
  });

  test("4. primary picker journey: select, filters, search, preview, keyboard, role independence", async ({
    page
  }) => {
    test.setTimeout(120_000);
    await gotoFresh(page, smallPage());

    const picker = rolePicker(page, "interface");
    const trigger = picker.getByTestId("role-picker-trigger");
    const specimen = picker.getByTestId("role-picker-specimen");
    const pop = popover(page);

    await expect(trigger).toBeVisible();
    await expect(trigger).toContainText("Default");

    await trigger.click();
    await expect(pop).toBeVisible();
    const search = pop.getByTestId("font-picker-search");
    await expect(search).toBeFocused();
    await expect(popoverOptions(page)).toHaveCount(9);

    await optionBySlug(page, "ibm-plex-sans").click();
    await expect(pop).toBeHidden();
    await expect(trigger).toContainText("IBM Plex Sans");
    await expect
      .poll(async () => (await computedFontFamily(specimen)).toLowerCase(), {
        timeout: 5_000
      })
      .toContain("ibm-plex-sans");
    await expect
      .poll(async () => fontsCheck(page, "fm-preview-ibm-plex-sans"), { timeout: 5_000 })
      .toBe(true);

    await trigger.click();
    await expect(pop).toBeVisible();
    await expect(optionBySlug(page, "ibm-plex-sans")).toHaveAttribute("aria-selected", "true");

    await filterPill(page, "variable").click();
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["dm-sans", "source-serif-4"]);
    await expect(popoverOptions(page)).toHaveCount(3);

    await filterPill(page, "multi-weight").click();
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["ibm-plex-sans", "ibm-plex-mono", "inter", "jetbrains-mono"]);

    await filterPill(page, "monospace").click();
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["ibm-plex-mono", "jetbrains-mono"]);

    await filterPill(page, "all").click();
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual([...SMALL_FAMILIES]);

    await pop.getByTestId("font-picker-search").fill("plexmono");
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["ibm-plex-mono"]);

    await pop.getByTestId("font-picker-search").fill("zzzqqq");
    await expect(pop.getByTestId("font-picker-empty")).toBeVisible();

    await pop.getByTestId("font-picker-search").fill("");
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual([...SMALL_FAMILIES]);

    await optionBySlug(page, "ibm-plex-mono").hover();
    const preview = pop.getByTestId("font-picker-preview");
    await expect(preview).toBeVisible();
    // The preview family applies to the specimen span inside the strip.
    const previewSpecimen = preview.locator(".fm-picker-preview-specimen");
    await expect
      .poll(async () => (await computedFontFamily(previewSpecimen)).toLowerCase(), {
        timeout: 5_000
      })
      .toContain("fm-preview-ibm-plex-mono");
    await expect
      .poll(async () => fontsCheck(page, "fm-preview-ibm-plex-mono"), { timeout: 5_000 })
      .toBe(true);

    await page.keyboard.press("Escape");
    await expect(pop).toBeHidden();

    await picker.getByTestId("role-picker-clear").click();
    await expect(trigger).toContainText("Default");
    await expect
      .poll(async () => (await computedFontFamily(specimen)).toLowerCase(), {
        timeout: 5_000
      })
      .not.toContain("ibm-plex-sans");

    await trigger.click();
    await expect(pop).toBeVisible();
    await expect(pop.getByTestId("font-picker-search")).toBeFocused();
    // Highlight starts on the Default row; one ArrowDown reaches the first family.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(pop).toBeHidden();
    await expect(trigger).toContainText("GeistSerif");

    await trigger.click();
    await expect(pop).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(pop).toBeHidden();
    await expect(trigger).toContainText("GeistSerif");

    const textTrigger = rolePickerTrigger(page, "text");
    await textTrigger.click();
    await expect(pop).toBeVisible();
    await pop.getByTestId("font-picker-search").fill("Inter");
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["inter"]);
    await optionBySlug(page, "inter").click();
    await expect(pop).toBeHidden();
    await expect(textTrigger).toContainText("Inter");
    await expect(trigger).toContainText("GeistSerif");
  });

  test("5. scale profile chunks options and search reaches the last family", async ({ page }) => {
    test.setTimeout(90_000);
    await gotoFresh(page, scalePage());

    await rolePickerTrigger(page, "interface").click();
    const pop = popover(page);
    await expect(pop).toBeVisible();
    await expect(popoverOptions(page)).toHaveCount(61);

    const search = pop.getByTestId("font-picker-search");
    await search.fill("Scale Font 512");
    await expect
      .poll(async () => visibleFamilySlugs(page), { timeout: 5_000 })
      .toEqual(["scale-font-512"]);
    await expect(optionBySlug(page, "scale-font-512")).toBeVisible();

    await search.fill("");
    await search.press("End");
    await expect
      .poll(async () => popoverOptions(page).count(), { timeout: 10_000 })
      .toBe(521);
    await expect(optionBySlug(page, "scale-font-512")).toBeVisible();
  });

  test("6. library alias, copy actions, and per-note toggle persist", async ({ page }) => {
    test.setTimeout(60_000);
    await gotoFresh(page, smallPage());

    const row = page.locator('[data-testid="library-row"][data-slug="geist-serif"]');
    await expect(row).toBeVisible();

    const name = row.getByTestId("library-row-name");
    await expect(name).toHaveText("GeistSerif");

    await row.getByTestId("library-alias-input").fill("Geist Serif");
    await row.getByTestId("library-alias-input").press("Enter");
    await expect(name).toHaveText("Geist Serif");
    await expect(row).toHaveAttribute("data-slug", "geist-serif");

    await row.getByTestId("copy-css-class-button").click();
    await expect
      .poll(async () => clipboardText(page), { timeout: 5_000 })
      .toBe(".font-geist-serif");

    await row.getByTestId("copy-font-family-button").click();
    await expect
      .poll(async () => clipboardText(page), { timeout: 5_000 })
      .toBe('"Geist Serif"');

    await row.getByTestId("copy-frontmatter-button").click();
    await expect
      .poll(async () => clipboardText(page), { timeout: 5_000 })
      .toBe("cssclasses: [font-geist-serif]");

    await expect(page.locator("#harness-notice")).toContainText("Copied");

    const toggle = row.getByTestId("library-load-per-note-toggle");
    await toggle.check();
    await expect(toggle).toBeChecked();

    await page.reload();
    await expect(row.getByTestId("library-load-per-note-toggle")).toBeChecked();
    await expect(row.getByTestId("library-row-name")).toHaveText("Geist Serif");
  });

  test("7. advanced panel toggles, fallback picker, specimen text, and diagnostics persist", async ({
    page
  }) => {
    test.setTimeout(90_000);
    await gotoFresh(page, smallPage());

    const panel = page.getByTestId("advanced-panel");
    await expect(panel).toBeVisible();
    await expect
      .poll(async () =>
        panel.evaluate((element) => element instanceof HTMLDetailsElement && element.open)
      )
      .toBe(false);

    await panel.locator("summary").click();
    await expect
      .poll(async () =>
        panel.evaluate((element) => element instanceof HTMLDetailsElement && element.open)
      )
      .toBe(true);

    const forceToggle = panel.getByTestId("force-style-toggle");
    await forceToggle.check();
    await expect(forceToggle).toBeChecked();

    const fallbackPicker = panel.locator(
      '[data-testid="role-picker"][data-role="text"][data-picker-kind="fallback"]'
    );
    const fallbackTrigger = fallbackPicker.getByTestId("role-picker-trigger");
    await fallbackTrigger.click();
    await expect(popover(page)).toBeVisible();
    await panel.getByTestId("font-picker-option").filter({ hasText: "Noto Sans" }).click();
    await expect(popover(page)).toBeHidden();
    await expect(fallbackTrigger).toContainText("Noto Sans");

    const emojiToggle = panel.getByTestId("emoji-fallback-toggle");
    await emojiToggle.uncheck();
    await expect(emojiToggle).not.toBeChecked();

    await panel.getByTestId("specimen-text-input").fill("Custom specimen 123");
    await panel.getByTestId("specimen-text-input").press("Enter");
    await expect(
      rolePicker(page, "interface").getByTestId("role-picker-specimen")
    ).toContainText("Custom specimen 123");

    await expect
      .poll(async () => diagnosticsNumber(page, "diagnostics-loaded-count"), {
        timeout: 5_000
      })
      .toBeGreaterThan(0);
    await expect
      .poll(async () => scanCount(page), { timeout: 5_000 })
      .toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId("diagnostics-scan-time")).toContainText(/\d+ ms/);

    const cacheStatus = (
      (await page.getByTestId("diagnostics-cache-status").textContent()) ?? ""
    )
      .trim()
      .toLowerCase();
    expect(["warm", "cold", "partial", "empty"]).toContain(cacheStatus);

    await page.reload();
    await panel.locator("summary").click();
    await expect(panel.getByTestId("force-style-toggle")).toBeChecked();
  });

  test("8. mobile viewport has no horizontal overflow and popover fits the width", async ({
    page
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoFresh(page, smallPage());

    const trigger = rolePickerTrigger(page, "interface");
    await expect(trigger).toBeVisible();

    const fits = await page.evaluate(() => {
      const app = document.querySelector("#app");
      return (
        app !== null &&
        document.documentElement.scrollWidth <= window.innerWidth &&
        app.scrollWidth <= app.clientWidth
      );
    });
    expect(fits).toBe(true);

    await trigger.click();
    const pop = popover(page);
    await expect(pop).toBeVisible();

    const box = await pop.boundingBox();
    if (box === null) {
      throw new Error("font-picker-popover has no bounding box");
    }
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.width).toBeLessThanOrEqual(390);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });

  test("9. empty profile shows the empty warning and no library rows", async ({ page }) => {
    await gotoFresh(page, emptyPage());

    await expect(page.getByTestId("fonts-empty-warning")).toBeVisible();

    const input = page.getByTestId("fonts-folder-input");
    await expect(input).toBeVisible();
    await expect(input).toBeEnabled();

    await expect(page.getByTestId("onboarding-card")).toBeVisible();
    await expect(rolePickerTrigger(page, "interface")).toBeVisible();
    await expect(page.getByTestId("library-row")).toHaveCount(0);
  });
});
