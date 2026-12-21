import { normalizeAliasName, parsePluginSettings } from "../../src/settings";
import { FontManagerSettingsView } from "../../src/ui/settings-view";
import {
  asFaceId,
  asFamilyId,
  parseAbsolutePath,
  type FamilyAliasSetting,
  type FamilyId,
  type FontFaceRecord,
  type FontFaceSource,
  type FontFamilyRecord,
  type FontManagerHostPort,
  type FontRole,
  type FontWeightSpec,
  type ImportResult,
  type LibrarySnapshot,
  type PluginSettings,
  type PreviewLoaderPort,
  type PreviewState,
  type RawFontTableData,
  type RoleSetting,
  type ScanStatus
} from "../../src/types";

type HarnessProfile = "small" | "scale" | "empty";

interface FamilySpec {
  readonly displayName: string;
  readonly slug?: string;
  readonly weights: readonly number[];
  readonly isVariable: boolean;
  readonly isMonospace: boolean;
}

const SMALL_SPECS: readonly FamilySpec[] = [
  // Compact display name on purpose (the alias journey target); its slug
  // is the spaced family name, which plain slugify cannot recover.
  {
    displayName: "GeistSerif",
    slug: "geist-serif",
    weights: [400],
    isVariable: false,
    isMonospace: false
  },
  { displayName: "IBM Plex Sans", weights: [400, 700], isVariable: false, isMonospace: false },
  { displayName: "IBM Plex Mono", weights: [400, 700], isVariable: false, isMonospace: true },
  { displayName: "DM Sans", weights: [400], isVariable: true, isMonospace: false },
  { displayName: "Inter", weights: [400, 600, 800], isVariable: false, isMonospace: false },
  { displayName: "JetBrains Mono", weights: [400, 800], isVariable: false, isMonospace: true },
  { displayName: "Source Serif 4", weights: [400], isVariable: true, isMonospace: false },
  { displayName: "Noto Sans", weights: [400], isVariable: false, isMonospace: false }
];

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function specsForProfile(profile: HarnessProfile): readonly FamilySpec[] {
  if (profile === "empty") {
    return [];
  }
  if (profile === "small") {
    return SMALL_SPECS;
  }
  const generated: FamilySpec[] = [];
  for (let n = 1; n <= 512; n += 1) {
    generated.push({
      displayName: `Scale Font ${String(n).padStart(3, "0")}`,
      weights: n % 5 === 0 ? [400, 700] : [400],
      isVariable: n % 13 === 0,
      isMonospace: n % 17 === 0
    });
  }
  return [...SMALL_SPECS, ...generated];
}

interface FaceBuildArgs {
  readonly familyId: FamilyId;
  readonly displayName: string;
  readonly slug: string;
  readonly weight: number;
  readonly isVariable: boolean;
  readonly isMonospace: boolean;
  readonly faceIndex: number;
}

function buildFace(args: FaceBuildArgs): FontFaceRecord {
  const absolutePath = parseAbsolutePath(`/harness-fonts/${args.slug}-${args.weight}.ttf`);
  if (absolutePath === null) {
    throw new Error(`Invalid harness font path for ${args.displayName}`);
  }
  const source: FontFaceSource = {
    kind: "absolute",
    path: absolutePath,
    size: 100_000 + args.weight,
    mtime: 1_700_000_000_000
  };
  const instance: FontWeightSpec = {
    weight: args.weight,
    style: { kind: "normal" },
    stretchPercent: 100,
    opticalSize: null,
    subfamilyLabel: null
  };
  const raw: RawFontTableData = {
    nameId16: null,
    nameId1: args.displayName,
    nameId2: "Regular",
    nameId4: `${args.displayName} Regular`,
    nameId17: null,
    postScriptName: `${args.slug}-${args.weight}`,
    variationsPostScriptPrefix: null,
    usWeightClass: args.weight,
    usWidthClass: 5,
    fsSelection: null,
    macStyle: 0,
    isFixedPitch: args.isMonospace,
    panoseProportion: null
  };
  const common = {
    faceId: asFaceId(`face:${args.faceIndex}:${absolutePath}`),
    familyId: args.familyId,
    source,
    ttcIndex: null,
    format: "ttf" as const,
    instance,
    raw,
    isMonospace: args.isMonospace,
    metadataSource: "filename" as const,
    shadowedBy: null,
    duplicateOf: null
  };
  if (args.isVariable) {
    return {
      ...common,
      isVariable: true,
      axes: {
        wght: { min: 100, max: 900, default: 400 },
        custom: {}
      }
    };
  }
  return { ...common, isVariable: false, axes: null };
}

function buildFamilies(
  specs: readonly FamilySpec[],
  settings: PluginSettings
): FontFamilyRecord[] {
  let faceCounter = 0;
  return specs.map((spec, index) => {
    const familyId = asFamilyId(`f1-${index.toString(16).padStart(16, "0")}`);
    const slug = spec.slug ?? slugify(spec.displayName);
    const alias = settings.aliases[familyId];
    const customName = alias?.customName ?? null;
    const faces = spec.weights.map((weight) => {
      const face = buildFace({
        familyId,
        displayName: spec.displayName,
        slug,
        weight,
        isVariable: spec.isVariable,
        isMonospace: spec.isMonospace,
        faceIndex: faceCounter
      });
      faceCounter += 1;
      return face;
    });
    const preferredFace = faces[0];
    if (preferredFace === undefined) {
      throw new Error(`Harness family ${spec.displayName} has no faces`);
    }
    return {
      familyId,
      displayName: spec.displayName,
      customName,
      effectiveName: customName ?? spec.displayName,
      aliases: [],
      slug,
      cssVariable: `--fm-font-${slug}`,
      cssClass: `font-${slug}`,
      faces,
      activeFaces: faces,
      preferredFace,
      isVariable: spec.isVariable,
      isMonospace: spec.isMonospace,
      isMultiWeight: spec.weights.length > 1,
      weights: spec.weights,
      hasItalic: false,
      loadForPerNote: alias?.loadForPerNote ?? false,
      searchText: `${spec.displayName} ${slug} ${spec.weights.join(" ")}`.toLowerCase()
    };
  });
}

function loadSettings(storageKey: string): PluginSettings {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw === null) {
      return parsePluginSettings(null);
    }
    const parsed: unknown = JSON.parse(raw);
    return parsePluginSettings(parsed);
  } catch {
    return parsePluginSettings(null);
  }
}

function parseProfile(): HarnessProfile {
  const raw = new URLSearchParams(window.location.search).get("profile");
  return raw === "scale" || raw === "empty" ? raw : "small";
}

class HarnessPreviewLoader implements PreviewLoaderPort {
  private readonly states = new Map<FamilyId, PreviewState>();
  private readonly inFlight = new Map<FamilyId, Promise<PreviewState>>();
  private readonly faces = new Map<FamilyId, FontFace>();
  private readonly slugs = new Map<FamilyId, string>();
  private readonly pins = new Set<FamilyId>();
  private readonly listeners = new Set<
    (familyId: FamilyId, state: PreviewState) => void
  >();
  private blobUrlPromise: Promise<string> | null = null;
  private blobUrl: string | null = null;

  private setState(familyId: FamilyId, state: PreviewState): void {
    this.states.set(familyId, state);
    for (const listener of [...this.listeners]) {
      listener(familyId, state);
    }
  }

  private loadBlobUrl(): Promise<string> {
    if (this.blobUrlPromise !== null) {
      return this.blobUrlPromise;
    }
    this.blobUrlPromise = (async () => {
      try {
        const response = await fetch("/test-font.ttf");
        if (!response.ok) {
          throw new Error(`Failed to fetch test font: ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        const blob = new Blob([buffer], { type: "font/ttf" });
        this.blobUrl = URL.createObjectURL(blob);
        return this.blobUrl;
      } catch (error) {
        this.blobUrlPromise = null;
        throw error;
      }
    })();
    return this.blobUrlPromise;
  }

  private async loadAndRegister(
    family: FontFamilyRecord,
    cssFamily: string
  ): Promise<PreviewState> {
    try {
      const url = await this.loadBlobUrl();
      // FontFace parses a bare string as a CSS value list, which rejects
      // blob URLs in Chromium; the url(...) form is required.
      const face = new FontFace(cssFamily, `url("${url}") format("truetype")`);
      await face.load();
      document.fonts.add(face);
      this.faces.set(family.familyId, face);
      this.slugs.set(family.familyId, family.slug);
      const ready: PreviewState = { kind: "ready", cssFamily };
      this.setState(family.familyId, ready);
      return ready;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const errorState: PreviewState = { kind: "error", message };
      this.setState(family.familyId, errorState);
      return errorState;
    } finally {
      this.inFlight.delete(family.familyId);
    }
  }

  ensurePreview(
    family: FontFamilyRecord,
    _priority: "high" | "normal"
  ): Promise<PreviewState> {
    const existing = this.states.get(family.familyId);
    if (existing?.kind === "ready") {
      return Promise.resolve(existing);
    }
    const inFlight = this.inFlight.get(family.familyId);
    if (inFlight !== undefined) {
      return inFlight;
    }
    this.setState(family.familyId, { kind: "loading" });
    const promise = this.loadAndRegister(family, `fm-preview-${family.slug}`);
    this.inFlight.set(family.familyId, promise);
    return promise;
  }

  getPreviewState(familyId: FamilyId): PreviewState {
    return this.states.get(familyId) ?? { kind: "idle" };
  }

  subscribe(
    listener: (familyId: FamilyId, state: PreviewState) => void
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  pin(familyId: FamilyId | null): void {
    if (familyId !== null) {
      this.pins.add(familyId);
    }
  }

  unpin(familyId: FamilyId | null): void {
    if (familyId !== null) {
      this.pins.delete(familyId);
    }
  }

  reconcile(nextFamilies: readonly FontFamilyRecord[]): void {
    const keepSlugs = new Set(nextFamilies.map((family) => family.slug));
    for (const [familyId, face] of [...this.faces]) {
      const slug = this.slugs.get(familyId);
      if (slug !== undefined && keepSlugs.has(slug)) {
        continue;
      }
      if (this.pins.has(familyId)) {
        continue;
      }
      document.fonts.delete(face);
      this.faces.delete(familyId);
      this.slugs.delete(familyId);
      this.setState(familyId, { kind: "idle" });
    }
  }

  dispose(): void {
    for (const face of this.faces.values()) {
      document.fonts.delete(face);
    }
    this.faces.clear();
    this.slugs.clear();
    this.states.clear();
    this.inFlight.clear();
    this.pins.clear();
    if (this.blobUrl !== null) {
      URL.revokeObjectURL(this.blobUrl);
      this.blobUrl = null;
    }
    this.blobUrlPromise = null;
  }
}

class HarnessHost implements FontManagerHostPort {
  readonly isDesktop = true;
  readonly previews = new HarnessPreviewLoader();

  private settings: PluginSettings;
  private families: FontFamilyRecord[];
  private snapshot: LibrarySnapshot;
  private scanStatus: ScanStatus;
  private scanCount = 1;
  private lastScanMs = 5;
  private readonly libraryListeners = new Set<() => void>();
  private readonly scanListeners = new Set<(status: ScanStatus) => void>();
  private readonly storageKey: string;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(profile: HarnessProfile) {
    this.storageKey = `fm-harness-settings-${profile}`;
    this.settings = loadSettings(this.storageKey);
    this.families = buildFamilies(specsForProfile(profile), this.settings);
    this.snapshot = this.buildSnapshot();
    this.scanStatus = {
      kind: "done",
      familyCount: this.families.length,
      faceCount: this.totalFaceCount(),
      durationMs: this.lastScanMs
    };
  }

  private persistSettings(): void {
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.settings));
    } catch {
      return;
    }
  }

  private totalFaceCount(): number {
    return this.families.reduce((sum, family) => sum + family.faces.length, 0);
  }

  private buildSnapshot(): LibrarySnapshot {
    const byId = new Map<FamilyId, FontFamilyRecord>();
    const bySlug = new Map<string, FontFamilyRecord>();
    let totalFaces = 0;
    for (const family of this.families) {
      byId.set(family.familyId, family);
      bySlug.set(family.slug, family);
      totalFaces += family.faces.length;
    }
    return {
      families: this.families,
      byId,
      bySlug,
      diagnostics: {
        scanCount: this.scanCount,
        lastScanMs: this.lastScanMs,
        cacheStatus: this.families.length > 0 ? "warm" : "empty",
        loadedFaceCount: totalFaces,
        totalFaceCount: totalFaces,
        totalFamilyCount: this.families.length,
        warningMessages: []
      }
    };
  }

  private emitLibrary(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of [...this.libraryListeners]) {
      listener();
    }
  }

  private emitScanStatus(status: ScanStatus): void {
    this.scanStatus = status;
    for (const listener of [...this.scanListeners]) {
      listener(status);
    }
  }

  private scanNow(): void {
    this.scanCount += 1;
    this.lastScanMs = 4 + this.scanCount;
    const familyCount = this.families.length;
    const faceCount = this.totalFaceCount();
    this.emitScanStatus({
      kind: "scanning",
      completed: familyCount,
      total: familyCount
    });
    this.emitScanStatus({
      kind: "done",
      familyCount,
      faceCount,
      durationMs: this.lastScanMs
    });
    this.emitLibrary();
  }

  private cancelPendingScan(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  getSettings(): PluginSettings {
    return this.settings;
  }

  getSnapshot(): LibrarySnapshot {
    return this.snapshot;
  }

  getScanStatus(): ScanStatus {
    return this.scanStatus;
  }

  subscribeLibrary(listener: () => void): () => void {
    this.libraryListeners.add(listener);
    return () => {
      this.libraryListeners.delete(listener);
    };
  }

  subscribeScanStatus(listener: (status: ScanStatus) => void): () => void {
    this.scanListeners.add(listener);
    return () => {
      this.scanListeners.delete(listener);
    };
  }

  async setFontsFolder(path: string, immediate?: boolean): Promise<void> {
    this.settings = { ...this.settings, fontsFolder: path };
    this.persistSettings();
    if (immediate === true) {
      this.cancelPendingScan();
      this.scanNow();
      return;
    }
    this.emitScanStatus({ kind: "pending" });
    this.cancelPendingScan();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.scanNow();
    }, 400);
  }

  async reloadFonts(): Promise<void> {
    this.scanNow();
  }

  async browseFontsFolder(): Promise<string | null> {
    return "/Users/example/Library/Fonts";
  }

  async openFontsFolder(): Promise<void> {
    document.body.dataset.folderOpened = "true";
    this.notify("Opened fonts folder");
  }

  async importFontFiles(files: readonly File[]): Promise<ImportResult> {
    document.body.dataset.importedCount = String(files.length);
    this.scanNow();
    return {
      imported: files.map((file) => file.name),
      skippedExisting: [],
      skippedUnsupported: [],
      failed: []
    };
  }

  async setRoleSelection(role: FontRole, selection: RoleSetting): Promise<void> {
    this.settings = {
      ...this.settings,
      roles: { ...this.settings.roles, [role]: selection }
    };
    this.persistSettings();
    this.emitLibrary();
  }

  async setFamilyAlias(
    familyId: FamilyId,
    update: Partial<FamilyAliasSetting>
  ): Promise<void> {
    const existing = this.settings.aliases[familyId];
    const mergedCustomName = normalizeAliasName(
      update.customName !== undefined
        ? update.customName
        : (existing?.customName ?? null)
    );
    const mergedLoadForPerNote =
      update.loadForPerNote !== undefined
        ? update.loadForPerNote
        : (existing?.loadForPerNote ?? false);
    const aliases: Record<string, FamilyAliasSetting> = { ...this.settings.aliases };
    if (mergedCustomName === null && !mergedLoadForPerNote) {
      delete aliases[familyId];
    } else {
      aliases[familyId] = {
        customName: mergedCustomName,
        loadForPerNote: mergedLoadForPerNote
      };
    }
    this.settings = { ...this.settings, aliases };
    this.persistSettings();
    this.families = this.families.map((family) =>
      family.familyId === familyId
        ? {
            ...family,
            customName: mergedCustomName,
            effectiveName: mergedCustomName ?? family.displayName,
            loadForPerNote: mergedLoadForPerNote
          }
        : family
    );
    this.emitLibrary();
  }

  async setForceStyle(enabled: boolean): Promise<void> {
    this.settings = { ...this.settings, forceStyle: enabled };
    this.persistSettings();
    this.emitLibrary();
  }

  async setEmojiFallback(enabled: boolean): Promise<void> {
    this.settings = { ...this.settings, emojiFallback: enabled };
    this.persistSettings();
    this.emitLibrary();
  }

  async setOnboardingDismissed(dismissed: boolean): Promise<void> {
    this.settings = { ...this.settings, onboardingDismissed: dismissed };
    this.persistSettings();
    this.emitLibrary();
  }

  async setPreviewText(text: string): Promise<void> {
    this.settings = { ...this.settings, previewText: text };
    this.persistSettings();
    this.emitLibrary();
  }

  notify(message: string): void {
    const notice = document.getElementById("harness-notice");
    if (notice !== null) {
      notice.textContent = message;
      notice.hidden = false;
    }
  }
}

function applyDomInfo(el: Element, info?: DomElementInfo | SvgElementInfo | string): void {
  if (typeof info === "string") {
    if (info.length > 0) {
      el.classList.add(...info.split(/\s+/).filter((name) => name.length > 0));
    }
    return;
  }
  if (!info) {
    return;
  }
  if (typeof info.cls === "string") {
    el.classList.add(...info.cls.split(/\s+/).filter((name) => name.length > 0));
  } else if (Array.isArray(info.cls)) {
    el.classList.add(...info.cls.filter((name) => name.length > 0));
  }
  if ("text" in info && info.text !== undefined) {
    if (typeof info.text === "string") {
      el.textContent = info.text;
    } else {
      el.appendChild(info.text);
    }
  }
  if (info.attr) {
    for (const [key, value] of Object.entries(info.attr)) {
      if (value === null) {
        el.removeAttribute(key);
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
}

function installCssHelpers(proto: {
  setCssProps?: (props: Record<string, string>) => void;
  setCssStyles?: (styles: Partial<CSSStyleDeclaration>) => void;
}): void {
  if (typeof proto.setCssProps !== "function") {
    proto.setCssProps = function (
      this: HTMLElement | SVGElement,
      props: Record<string, string>
    ): void {
      for (const [key, value] of Object.entries(props)) {
        if (value === "") {
          this.style.removeProperty(key);
        } else {
          this.style.setProperty(key, value);
        }
      }
    };
  }
  if (typeof proto.setCssStyles !== "function") {
    proto.setCssStyles = function (
      this: HTMLElement | SVGElement,
      styles: Partial<CSSStyleDeclaration>
    ): void {
      const styleRecord = this.style as unknown as Record<string, string>;
      for (const [key, value] of Object.entries(styles)) {
        if (typeof value === "string") {
          styleRecord[key] = value;
        }
      }
    };
  }
}

function installObsidianDomGlobals(): void {
  installCssHelpers(HTMLElement.prototype);
  installCssHelpers(SVGElement.prototype);
  const win = window as unknown as Record<string, unknown>;
  if (!("activeDocument" in win)) {
    win["activeDocument"] = document;
  }
  if (typeof win["createEl"] !== "function") {
    win["createEl"] = <K extends keyof HTMLElementTagNameMap>(
      tag: K,
      info?: DomElementInfo | string,
      callback?: (el: HTMLElementTagNameMap[K]) => void
    ): HTMLElementTagNameMap[K] => {
      const el = document.createElement(tag);
      applyDomInfo(el, info);
      callback?.(el);
      return el;
    };
  }
  if (typeof win["createDiv"] !== "function") {
    win["createDiv"] = (
      info?: DomElementInfo | string,
      callback?: (el: HTMLDivElement) => void
    ): HTMLDivElement => {
      const el = document.createElement("div");
      applyDomInfo(el, info);
      callback?.(el);
      return el;
    };
  }
  if (typeof win["createSpan"] !== "function") {
    win["createSpan"] = (
      info?: DomElementInfo | string,
      callback?: (el: HTMLSpanElement) => void
    ): HTMLSpanElement => {
      const el = document.createElement("span");
      applyDomInfo(el, info);
      callback?.(el);
      return el;
    };
  }
  if (typeof win["createSvg"] !== "function") {
    win["createSvg"] = <K extends keyof SVGElementTagNameMap>(
      tag: K,
      info?: SvgElementInfo | string,
      callback?: (el: SVGElementTagNameMap[K]) => void
    ): SVGElementTagNameMap[K] => {
      const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
      applyDomInfo(el, info);
      callback?.(el);
      return el;
    };
  }
}

installObsidianDomGlobals();

const host = new HarnessHost(parseProfile());
const app = document.getElementById("app");
if (app === null) {
  throw new Error("Harness app element #app not found");
}
const view = new FontManagerSettingsView(host);
view.mount(app);
(window as unknown as { __fmHost: FontManagerHostPort }).__fmHost = host;
