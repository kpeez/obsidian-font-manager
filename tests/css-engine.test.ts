import { describe, expect, it } from "vitest";
import {
  EMOJI_FONT_STACK,
  STYLE_ELEMENT_ID,
  StyleSheetManager,
  buildFontStack,
  buildPluginCss,
  escapeCssString
} from "../src/css/engine";
import type {
  DocumentLike,
  HeadLike,
  StyleElementLike,
  WindowLike
} from "../src/css/engine";
import { asFaceId, asFamilyId, parseVaultPath } from "../src/types";
import type {
  FamilyId,
  FontFaceRecord,
  FontFamilyRecord,
  LibrarySnapshot,
  PluginSettings,
  RoleSetting
} from "../src/types";

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function makeFace(familyId: FamilyId): FontFaceRecord {
  const path = parseVaultPath("fonts/test.ttf");
  if (path === null) {
    throw new Error("expected a valid vault path for the fake face");
  }
  return {
    isVariable: false,
    axes: null,
    faceId: asFaceId(`${familyId}:0`),
    familyId,
    source: { kind: "vault", path, size: 1024, mtime: 0 },
    ttcIndex: null,
    format: "ttf",
    instance: {
      weight: 400,
      style: { kind: "normal" },
      stretchPercent: 100,
      opticalSize: null,
      subfamilyLabel: null
    },
    raw: {
      nameId16: null,
      nameId1: null,
      nameId2: null,
      nameId4: null,
      nameId17: null,
      postScriptName: null,
      variationsPostScriptPrefix: null,
      usWeightClass: null,
      usWidthClass: null,
      fsSelection: null,
      macStyle: null,
      isFixedPitch: null,
      panoseProportion: null
    },
    isMonospace: false,
    metadataSource: "binary",
    shadowedBy: null,
    duplicateOf: null
  };
}

interface MakeFamilyOptions {
  readonly displayName?: string;
  readonly customName?: string | null;
  readonly effectiveName?: string;
  readonly slug?: string;
}

function makeFamily(id: string, options: MakeFamilyOptions = {}): FontFamilyRecord {
  const familyId = asFamilyId(id);
  const displayName = options.displayName ?? "Inter";
  const effectiveName = options.effectiveName ?? displayName;
  const slug =
    options.slug ??
    effectiveName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
  const face = makeFace(familyId);
  return {
    familyId,
    displayName,
    customName: options.customName ?? null,
    effectiveName,
    aliases: [],
    slug,
    cssVariable: `--fm-font-${slug}`,
    cssClass: `font-${slug}`,
    faces: [face],
    activeFaces: [face],
    preferredFace: face,
    isVariable: false,
    isMonospace: false,
    isMultiWeight: false,
    weights: [400],
    hasItalic: false,
    loadForPerNote: true,
    searchText: `${displayName} ${effectiveName}`.toLowerCase()
  };
}

function makeSnapshot(families: readonly FontFamilyRecord[]): LibrarySnapshot {
  return {
    families,
    byId: new Map(families.map((family) => [family.familyId, family])),
    bySlug: new Map(families.map((family) => [family.slug, family])),
    diagnostics: {
      scanCount: 1,
      lastScanMs: 1,
      cacheStatus: "warm",
      loadedFaceCount: families.length,
      totalFaceCount: families.length,
      totalFamilyCount: families.length,
      warningMessages: []
    }
  };
}

interface MakeSettingsOptions {
  readonly interfaceRole?: RoleSetting;
  readonly textRole?: RoleSetting;
  readonly monospaceRole?: RoleSetting;
  readonly forceStyle?: boolean;
  readonly emojiFallback?: boolean;
}

function emptyRole(): RoleSetting {
  return { primaryFamilyId: null, fallbackFamilyId: null };
}

function role(primaryFamilyId: FamilyId, fallbackFamilyId: FamilyId | null = null): RoleSetting {
  return { primaryFamilyId, fallbackFamilyId };
}

function makeSettings(options: MakeSettingsOptions = {}): PluginSettings {
  return {
    schemaVersion: 1,
    fontsFolder: "fonts",
    roles: {
      interface: options.interfaceRole ?? emptyRole(),
      text: options.textRole ?? emptyRole(),
      monospace: options.monospaceRole ?? emptyRole()
    },
    aliases: {},
    forceStyle: options.forceStyle ?? false,
    emojiFallback: options.emojiFallback ?? true,
    onboardingDismissed: true,
    previewText: "Preview"
  };
}

const INTER_ID = "f1-1111111111111111";
const ROBOTO_ID = "f1-2222222222222222";
const MONO_ID = "f1-3333333333333333";
const MISSING_ID = "f1-4444444444444444";

// ---------------------------------------------------------------------------
// CSS extraction helpers
// ---------------------------------------------------------------------------

function roleBlock(css: string): string {
  const start = css.indexOf(":root, body {");
  if (start < 0) {
    return "";
  }
  const end = css.indexOf("\n}", start);
  return end < 0 ? css.slice(start) : css.slice(start, end + 2);
}

function declarationLine(css: string, variable: string): string {
  const line = css
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${variable}:`));
  if (line === undefined) {
    throw new Error(`expected a declaration line for ${variable}`);
  }
  return line;
}

function expectOrdered(css: string, parts: readonly string[]): void {
  let previous = -1;
  for (const part of parts) {
    const index = css.indexOf(part);
    expect(index, `expected to find: ${part}`).toBeGreaterThanOrEqual(0);
    expect(index, `expected order for: ${part}`).toBeGreaterThan(previous);
    previous = index;
  }
}

// ---------------------------------------------------------------------------
// Constants and pure string helpers
// ---------------------------------------------------------------------------

describe("exported constants", () => {
  it("pins the emoji stack and style element id", () => {
    expect(EMOJI_FONT_STACK).toBe(
      '"Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"'
    );
    expect(STYLE_ELEMENT_ID).toBe("font-manager-styles");
  });
});

describe("escapeCssString", () => {
  it("escapes double quotes and backslashes", () => {
    expect(escapeCssString('Say "Hi"')).toBe('Say \\"Hi\\"');
    expect(escapeCssString("Back\\slash")).toBe("Back\\\\slash");
    expect(escapeCssString('Weird "Quote" \\ Font')).toBe('Weird \\"Quote\\" \\\\ Font');
  });

  it("escapes newlines and other control characters with valid CSS hex escapes", () => {
    expect(escapeCssString("A\nB")).toBe("A\\a B");
    expect(escapeCssString("A\rB")).toBe("A\\d B");
    expect(escapeCssString("A\tB")).toBe("A\\9 B");
    expect(escapeCssString("A\fB")).toBe("A\\c B");
    expect(escapeCssString("A\u0001B")).toBe("A\\1 B");
    expect(escapeCssString("plain")).toBe("plain");
  });
});

describe("buildFontStack", () => {
  it("quotes families, deduplicates in order, and skips empty names", () => {
    expect(buildFontStack(["Inter", "", "Inter", "Roboto", "Roboto", ""], "sans-serif", false)).toBe(
      '"Inter", "Roboto", sans-serif'
    );
  });

  it("appends the emoji stack then the generic family", () => {
    expect(buildFontStack(["Inter"], "monospace", true)).toBe(
      `"Inter", ${EMOJI_FONT_STACK}, monospace`
    );
    expect(buildFontStack(["Inter"], "sans-serif", false)).toBe('"Inter", sans-serif');
    expect(buildFontStack([], "sans-serif", true)).toBe(`${EMOJI_FONT_STACK}, sans-serif`);
    expect(buildFontStack([], "monospace", false)).toBe("monospace");
  });

  it("escapes quotes and backslashes inside quoted family names", () => {
    expect(buildFontStack(['A "B" \\ C'], "sans-serif", false)).toBe(
      '"A \\"B\\" \\\\ C", sans-serif'
    );
  });
});

// ---------------------------------------------------------------------------
// buildPluginCss: role blocks
// ---------------------------------------------------------------------------

describe("buildPluginCss role blocks", () => {
  it("returns an empty string when no roles are set and nothing is loaded", () => {
    const inter = makeFamily(INTER_ID);
    const css = buildPluginCss(makeSettings(), makeSnapshot([inter]), new Set());
    expect(css).toBe("");
    expect(buildPluginCss(makeSettings(), makeSnapshot([]), new Set())).toBe("");
  });

  it("emits only the variables of the single set role", () => {
    const inter = makeFamily(INTER_ID);
    const settings = makeSettings({ interfaceRole: role(inter.familyId) });
    const css = buildPluginCss(settings, makeSnapshot([inter]), new Set());
    expect(css.startsWith(":root, body {")).toBe(true);
    expectOrdered(css, [
      "--font-interface-override:",
      "--font-interface:",
      "--font-default:",
      "--default-font:"
    ]);
    expect(css).not.toContain("--font-text");
    expect(css).not.toContain("--font-monospace");
    expect(css).not.toContain("--fm-font-");
  });

  it("emits all three role groups in interface, text, monospace order", () => {
    const inter = makeFamily(INTER_ID);
    const roboto = makeFamily(ROBOTO_ID, { displayName: "Roboto" });
    const mono = makeFamily(MONO_ID, { displayName: "JetBrains Mono", slug: "jetbrains-mono" });
    const settings = makeSettings({
      interfaceRole: role(inter.familyId),
      textRole: role(roboto.familyId),
      monospaceRole: role(mono.familyId)
    });
    const css = buildPluginCss(
      settings,
      makeSnapshot([inter, roboto, mono]),
      new Set()
    );
    expectOrdered(css, [
      "--font-interface-override:",
      "--font-interface:",
      "--font-default:",
      "--default-font:",
      "--font-text-override:",
      "--font-text:",
      "--font-family-editor:",
      "--font-monospace-override:",
      "--font-monospace:",
      "--font-monospace-default:"
    ]);
    expect(declarationLine(css, "--font-monospace-default")).toContain("monospace");
    expect(declarationLine(css, "--font-interface")).toContain('"Inter"');
  });

  it("orders the stack as primary, fallback, emoji, then generic", () => {
    const primary = makeFamily(INTER_ID, { displayName: "Primary Font" });
    const fallback = makeFamily(ROBOTO_ID, { displayName: "Fallback Font" });
    const settings = makeSettings({
      textRole: role(primary.familyId, fallback.familyId),
      emojiFallback: true
    });
    const css = buildPluginCss(settings, makeSnapshot([primary, fallback]), new Set());
    const line = declarationLine(css, "--font-text");
    expectOrdered(line, ['"Primary Font"', '"Fallback Font"', '"Apple Color Emoji"', "sans-serif"]);
    expect(line.endsWith("sans-serif;")).toBe(true);
  });

  it("drops a fallback equal to the primary or missing from the snapshot", () => {
    const primary = makeFamily(INTER_ID, { displayName: "Primary Font" });
    const sameId = buildPluginCss(
      makeSettings({ textRole: role(primary.familyId, primary.familyId), emojiFallback: false }),
      makeSnapshot([primary]),
      new Set()
    );
    expect(declarationLine(sameId, "--font-text")).toBe('--font-text: "Primary Font", sans-serif;');

    const missingFallback = buildPluginCss(
      makeSettings({
        textRole: role(primary.familyId, asFamilyId(MISSING_ID)),
        emojiFallback: false
      }),
      makeSnapshot([primary]),
      new Set()
    );
    expect(declarationLine(missingFallback, "--font-text")).toBe(
      '--font-text: "Primary Font", sans-serif;'
    );
  });

  it("honors the emoji fallback setting in role stacks", () => {
    const inter = makeFamily(INTER_ID);
    const snapshot = makeSnapshot([inter]);
    const withEmoji = buildPluginCss(
      makeSettings({ interfaceRole: role(inter.familyId), emojiFallback: true }),
      snapshot,
      new Set()
    );
    expect(declarationLine(withEmoji, "--font-interface")).toContain(EMOJI_FONT_STACK);

    const withoutEmoji = buildPluginCss(
      makeSettings({ interfaceRole: role(inter.familyId), emojiFallback: false }),
      snapshot,
      new Set()
    );
    expect(roleBlock(withoutEmoji)).not.toContain("Emoji");
    expect(declarationLine(withoutEmoji, "--font-interface")).toBe(
      '--font-interface: "Inter", sans-serif;'
    );
  });

  it("omits a role whose primary family is missing from the snapshot", () => {
    const roboto = makeFamily(ROBOTO_ID, { displayName: "Roboto" });
    const settings = makeSettings({
      interfaceRole: role(asFamilyId(MISSING_ID)),
      textRole: role(roboto.familyId)
    });
    const css = buildPluginCss(settings, makeSnapshot([roboto]), new Set());
    expect(css).toContain("--font-text");
    expect(css).not.toContain("--font-interface");
    expect(css).not.toContain("--font-default");

    const onlyMissing = buildPluginCss(
      makeSettings({ interfaceRole: role(asFamilyId(MISSING_ID)) }),
      makeSnapshot([roboto]),
      new Set()
    );
    expect(onlyMissing).toBe("");
  });
});

// ---------------------------------------------------------------------------
// buildPluginCss: force style
// ---------------------------------------------------------------------------

describe("buildPluginCss force style", () => {
  it("adds !important to every role declaration and emits targeted rules only", () => {
    const inter = makeFamily(INTER_ID);
    const roboto = makeFamily(ROBOTO_ID, { displayName: "Roboto" });
    const mono = makeFamily(MONO_ID, { displayName: "JetBrains Mono", slug: "jetbrains-mono" });
    const settings = makeSettings({
      interfaceRole: role(inter.familyId),
      textRole: role(roboto.familyId),
      monospaceRole: role(mono.familyId),
      forceStyle: true
    });
    const css = buildPluginCss(settings, makeSnapshot([inter, roboto, mono]), new Set());

    const block = roleBlock(css);
    const declarations = block
      .split("\n")
      .slice(1, -1)
      .map((entry) => entry.trim());
    expect(declarations.length).toBe(10);
    for (const declaration of declarations) {
      expect(declaration.endsWith("!important;")).toBe(true);
    }

    expect(css).toContain("body { font-family: var(--font-interface) !important; }");
    expect(css).toContain(
      ".markdown-source-view.mod-cm6 .cm-scroller, .markdown-preview-view { font-family: var(--font-text) !important; }"
    );
    expect(css).toContain(
      "code, pre, .cm-inline-code, .HyperMD-codeblock, .metadata-container { font-family: var(--font-monospace) !important; }"
    );

    // No bare universal selector rule anywhere.
    expect(css).not.toMatch(/^\* \{/m);
    expect(css.split("\n").some((line) => line.trimStart().startsWith("*"))).toBe(false);

    // Deterministic block order: role block, force rules, then per-family rules.
    expectOrdered(css, [
      ":root, body {",
      "body { font-family: var(--font-interface) !important; }",
      ".markdown-source-view.mod-cm6 .cm-scroller"
    ]);
  });

  it("emits force rules only for roles that are set", () => {
    const inter = makeFamily(INTER_ID);
    const settings = makeSettings({
      interfaceRole: role(inter.familyId),
      forceStyle: true
    });
    const css = buildPluginCss(settings, makeSnapshot([inter]), new Set());
    expect(css).toContain("body { font-family: var(--font-interface) !important; }");
    expect(css).not.toContain(".cm-scroller");
    expect(css).not.toContain("code, pre");

    const missingPrimary = buildPluginCss(
      makeSettings({ interfaceRole: role(asFamilyId(MISSING_ID)), forceStyle: true }),
      makeSnapshot([inter]),
      new Set()
    );
    expect(missingPrimary).toBe("");
  });

  it("leaves role declarations plain and emits no force rules when force is off", () => {
    const inter = makeFamily(INTER_ID);
    const settings = makeSettings({
      interfaceRole: role(inter.familyId),
      textRole: role(inter.familyId),
      forceStyle: false
    });
    const css = buildPluginCss(settings, makeSnapshot([inter]), new Set([inter.familyId]));

    const block = roleBlock(css);
    expect(block).not.toContain("!important");
    expect(css).not.toContain("body { font-family: var(--font-interface)");
    expect(css).not.toContain(".cm-scroller");
    expect(css).not.toContain("code, pre");
    // Per-note rules always carry !important; only the role block is scoped here.
    expect(css).toContain(".markdown-source-view.font-inter");
  });
});

// ---------------------------------------------------------------------------
// buildPluginCss: loaded families
// ---------------------------------------------------------------------------

describe("buildPluginCss loaded families", () => {
  it("emits note-level and inline wrapper rules for a loaded family", () => {
    const inter = makeFamily(INTER_ID);
    const css = buildPluginCss(
      makeSettings({ emojiFallback: true }),
      makeSnapshot([inter]),
      new Set([inter.familyId])
    );
    const stack = `"Inter", ${EMOJI_FONT_STACK}, sans-serif`;
    const noteRule = [
      ".markdown-source-view.font-inter,",
      ".markdown-preview-view.font-inter {",
      `  --font-text-override: ${stack} !important;`,
      `  --font-text: ${stack} !important;`,
      `  --font-family-editor: ${stack} !important;`,
      "}"
    ].join("\n");
    const inlineRule = [
      ".font-inter:not(.markdown-source-view):not(.markdown-preview-view),",
      ".font-inter:not(.markdown-source-view):not(.markdown-preview-view) * {",
      `  font-family: ${stack} !important;`,
      "}"
    ].join("\n");
    expect(css).toContain(noteRule);
    expect(css).toContain(inlineRule);
    expectOrdered(css, [noteRule, inlineRule]);
  });

  it("emits --fm-font variables and family rules only for loaded families, in snapshot order", () => {
    const inter = makeFamily(INTER_ID);
    const roboto = makeFamily(ROBOTO_ID, { displayName: "Roboto" });
    const mono = makeFamily(MONO_ID, { displayName: "JetBrains Mono", slug: "jetbrains-mono" });
    // Snapshot order is roboto, inter, mono; loaded set order differs on purpose.
    const snapshot = makeSnapshot([roboto, inter, mono]);
    const css = buildPluginCss(
      makeSettings(),
      snapshot,
      new Set([inter.familyId, roboto.familyId, asFamilyId(MISSING_ID)])
    );
    expect(css).toContain(':root {\n  --fm-font-roboto: "Roboto";');
    expect(css).toContain('--fm-font-inter: "Inter";');
    expectOrdered(css, ["--fm-font-roboto:", "--fm-font-inter:"]);
    expect(css).not.toContain("--fm-font-jetbrains-mono");
    expect(css).not.toContain(".font-jetbrains-mono");
    expect(css).toContain(".font-roboto:");
    expect(css).toContain(".font-inter:");
  });

  it("uses the effective (custom) name while class and variable stay slug-based", () => {
    const aliased = makeFamily(INTER_ID, {
      displayName: "Inter",
      customName: "My Inter",
      effectiveName: "My Inter",
      slug: "inter"
    });
    const settings = makeSettings({ textRole: role(aliased.familyId), emojiFallback: false });
    const css = buildPluginCss(settings, makeSnapshot([aliased]), new Set([aliased.familyId]));
    expect(css).toContain('--fm-font-inter: "My Inter";');
    expect(css).toContain(".markdown-source-view.font-inter,");
    expect(css).toContain(".font-inter:not(.markdown-source-view)");
    expect(declarationLine(css, "--font-text")).toContain('"My Inter"');
    expect(css).not.toContain('"Inter"');
  });

  it("escapes family names with quotes and backslashes in variables and stacks", () => {
    const weird = makeFamily(INTER_ID, {
      displayName: 'Weird "Quote" \\ Font',
      effectiveName: 'Weird "Quote" \\ Font',
      slug: "weird-font"
    });
    const settings = makeSettings({ textRole: role(weird.familyId), emojiFallback: false });
    const css = buildPluginCss(settings, makeSnapshot([weird]), new Set([weird.familyId]));
    const escaped = 'Weird \\"Quote\\" \\\\ Font';
    expect(css).toContain(`--fm-font-weird-font: "${escaped}";`);
    expect(declarationLine(css, "--font-text")).toContain(`"${escaped}"`);
    expect(css).toContain(`font-family: "${escaped}", sans-serif !important;`);
    expect(css).not.toContain('"Weird "Quote""');
  });

  it("keeps deterministic block order across all sections", () => {
    const inter = makeFamily(INTER_ID);
    const settings = makeSettings({
      interfaceRole: role(inter.familyId),
      forceStyle: true
    });
    const css = buildPluginCss(settings, makeSnapshot([inter]), new Set([inter.familyId]));
    expectOrdered(css, [
      ":root, body {",
      "body { font-family: var(--font-interface) !important; }",
      ":root {\n  --fm-font-inter:",
      ".markdown-source-view.font-inter,"
    ]);
  });
});

// ---------------------------------------------------------------------------
// StyleSheetManager with a minimal fake DOM
// ---------------------------------------------------------------------------

class FakeStyleElement implements StyleElementLike {
  id = "";
  textContent: string | null = "";

  constructor(readonly tagName: string) {}
}

class FakeHead implements HeadLike {
  readonly childNodes: StyleElementLike[] = [];

  appendChild(child: StyleElementLike): StyleElementLike {
    const existing = this.childNodes.indexOf(child);
    if (existing >= 0) {
      this.childNodes.splice(existing, 1);
    }
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: StyleElementLike): StyleElementLike {
    const index = this.childNodes.indexOf(child);
    if (index < 0) {
      throw new Error("node is not a child of this head");
    }
    this.childNodes.splice(index, 1);
    return child;
  }
}

class FakeDocument implements DocumentLike {
  readonly head = new FakeHead();

  createElement(tagName: string): FakeStyleElement {
    return new FakeStyleElement(tagName);
  }

  getElementById(id: string): StyleElementLike | null {
    for (const child of this.head.childNodes) {
      if (child.id === id) {
        return child;
      }
    }
    return null;
  }
}

class FakeWindow implements WindowLike {
  constructor(readonly document: FakeDocument) {}
}

class ScanOnlyDocument implements DocumentLike {
  readonly head = new FakeHead();

  createElement(tagName: string): FakeStyleElement {
    return new FakeStyleElement(tagName);
  }
}

class HeadlessDocument implements DocumentLike {
  readonly head = null;

  createElement(tagName: string): FakeStyleElement {
    return new FakeStyleElement(tagName);
  }

  getElementById(): StyleElementLike | null {
    return null;
  }
}

function lastChild(head: FakeHead): StyleElementLike {
  const last = head.childNodes[head.childNodes.length - 1];
  if (last === undefined) {
    throw new Error("expected the fake head to have children");
  }
  return last;
}

function managerChildren(doc: FakeDocument): StyleElementLike[] {
  return doc.head.childNodes.filter((child) => child.id === STYLE_ELEMENT_ID);
}

describe("StyleSheetManager", () => {
  it("creates the style element as the last head child and updates it in place", () => {
    const doc = new FakeDocument();
    const other = new FakeStyleElement("meta");
    other.id = "other";
    doc.head.appendChild(other);

    const manager = new StyleSheetManager(new FakeWindow(doc));
    manager.apply("css-one");
    expect(managerChildren(doc)).toHaveLength(1);
    expect(lastChild(doc.head).id).toBe(STYLE_ELEMENT_ID);
    expect(lastChild(doc.head).textContent).toBe("css-one");
    expect(doc.head.childNodes[0]?.id).toBe("other");
    expect(manager.getLastCss()).toBe("css-one");
    expect(manager.lastCss).toBe("css-one");

    manager.apply("css-two");
    expect(managerChildren(doc)).toHaveLength(1);
    expect(lastChild(doc.head).textContent).toBe("css-two");
    expect(doc.head.childNodes).toHaveLength(2);
  });

  it("reuses an existing style element and moves it to the end of the head", () => {
    const doc = new FakeDocument();
    const existing = new FakeStyleElement("style");
    existing.id = STYLE_ELEMENT_ID;
    existing.textContent = "stale";
    doc.head.appendChild(existing);
    const later = new FakeStyleElement("link");
    later.id = "later";
    doc.head.appendChild(later);

    const manager = new StyleSheetManager(doc);
    manager.apply("fresh");
    expect(doc.head.childNodes).toHaveLength(2);
    expect(lastChild(doc.head)).toBe(existing);
    expect(existing.textContent).toBe("fresh");
  });

  it("finds the element by scanning the head when getElementById is absent", () => {
    const doc = new ScanOnlyDocument();
    const existing = new FakeStyleElement("style");
    existing.id = STYLE_ELEMENT_ID;
    doc.head.appendChild(existing);
    const later = new FakeStyleElement("script");
    doc.head.appendChild(later);

    const manager = new StyleSheetManager(doc);
    manager.apply("scanned");
    expect(doc.head.childNodes).toHaveLength(2);
    expect(lastChild(doc.head)).toBe(existing);
    expect(existing.textContent).toBe("scanned");
  });

  it("applies to every attached window and stops updating detached ones", () => {
    const docA = new FakeDocument();
    const docB = new FakeDocument();
    const manager = new StyleSheetManager([new FakeWindow(docA), docB]);
    manager.apply("both");
    expect(managerChildren(docA)).toHaveLength(1);
    expect(managerChildren(docB)).toHaveLength(1);

    const docC = new FakeDocument();
    const windowC = new FakeWindow(docC);
    manager.attachWindow(windowC);
    manager.apply("three");
    expect(managerChildren(docC)).toHaveLength(1);
    expect(lastChild(docC.head).textContent).toBe("three");

    manager.detachWindow(windowC);
    expect(managerChildren(docC)).toHaveLength(0);
    manager.apply("after-detach");
    expect(managerChildren(docC)).toHaveLength(0);
    expect(lastChild(docA.head).textContent).toBe("after-detach");
    expect(lastChild(docB.head).textContent).toBe("after-detach");
  });

  it("tracks documents directly via trackDocument", () => {
    const doc = new FakeDocument();
    const manager = new StyleSheetManager();
    manager.trackDocument(doc);
    manager.apply("tracked");
    expect(managerChildren(doc)).toHaveLength(1);
    expect(lastChild(doc.head).textContent).toBe("tracked");
  });

  it("dispose removes the style element from every tracked document", () => {
    const docA = new FakeDocument();
    const docB = new FakeDocument();
    const manager = new StyleSheetManager([docA, docB]);
    manager.apply("to-remove");
    expect(managerChildren(docA)).toHaveLength(1);
    expect(managerChildren(docB)).toHaveLength(1);

    manager.dispose();
    expect(managerChildren(docA)).toHaveLength(0);
    expect(managerChildren(docB)).toHaveLength(0);

    // Disposing twice is a no-op, and later applies do not resurrect the
    // detached documents.
    manager.dispose();
    manager.apply("after-dispose");
    expect(managerChildren(docA)).toHaveLength(0);
    expect(managerChildren(docB)).toHaveLength(0);
  });

  it("tolerates documents without a head", () => {
    const manager = new StyleSheetManager(new HeadlessDocument());
    expect(() => manager.apply("nowhere")).not.toThrow();
    expect(manager.getLastCss()).toBe("nowhere");
    expect(() => manager.dispose()).not.toThrow();
  });

  it("remembers the last css with no tracked document available", () => {
    const manager = new StyleSheetManager();
    expect(() => manager.apply("remembered")).not.toThrow();
    expect(manager.getLastCss()).toBe("remembered");
    expect(manager.lastCss).toBe("remembered");
  });
});
