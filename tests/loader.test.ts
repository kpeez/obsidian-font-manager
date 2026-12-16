import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ActiveFontLoader,
  FONT_LOAD_TIMEOUT_MS,
  MAX_CONCURRENT_PREVIEW_LOADS,
  MAX_PREVIEW_FAMILIES,
  PreviewFontLoader,
  buildFontFaceDescriptors,
  requiredFamilyIds
} from "../src/fonts/loader";
import type {
  BinaryReaderFn,
  DocumentLike,
  FontFaceDescriptors,
  FontFaceLike,
  FontFaceSetLike,
  WindowLike
} from "../src/fonts/loader";
import {
  asFaceId,
  asFamilyId,
  parseAbsolutePath,
  parseVaultPath
} from "../src/types";
import type {
  AbsolutePath,
  AxisRangeSpec,
  FaceId,
  FamilyId,
  FontFaceRecord,
  FontFaceSource,
  FontFamilyRecord,
  FontStyle,
  LibrarySnapshot,
  PluginSettings,
  PreviewState,
  RawFontTableData,
  RoleSetting,
  VaultPath,
  VariableAxesSpec
} from "../src/types";

const EMPTY_RAW: RawFontTableData = {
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
  isFixedPitch: false,
  panoseProportion: null
};

type FakeLoadMode = "auto" | "deferred" | "fail";

class FakeFontFace implements FontFaceLike {
  static instances: FakeFontFace[] = [];
  static loadMode: FakeLoadMode = "auto";
  static failure: Error | null = null;

  static reset(): void {
    FakeFontFace.instances = [];
    FakeFontFace.loadMode = "auto";
    FakeFontFace.failure = null;
  }

  static resolveAllDeferred(): void {
    for (const instance of FakeFontFace.instances) {
      instance.resolveLoad();
    }
  }

  readonly family: string;
  readonly source: ArrayBuffer;
  readonly descriptors: FontFaceDescriptors | undefined;
  status: string;
  readonly loaded: Promise<FakeFontFace>;

  private resolveDeferred: ((face: FakeFontFace) => void) | null = null;
  private rejectDeferred: ((error: unknown) => void) | null = null;
  private settled = false;

  constructor(family: string, source: ArrayBuffer, descriptors?: FontFaceDescriptors) {
    this.family = family;
    this.source = source;
    this.descriptors = descriptors;
    this.status = "loading";
    FakeFontFace.instances.push(this);

    if (FakeFontFace.loadMode === "fail") {
      const failure = FakeFontFace.failure ?? new Error("fake font load failed");
      const rejected = Promise.reject<FakeFontFace>(failure);
      // The loader attaches its own handlers as well. This branch only prevents
      // an unhandled-rejection report before those handlers run.
      void rejected.catch(() => undefined);
      void rejected.then(
        () => undefined,
        () => {
          this.status = "error";
          this.settled = true;
        }
      );
      this.loaded = rejected;
      return;
    }
    if (FakeFontFace.loadMode === "deferred") {
      this.loaded = new Promise<FakeFontFace>((resolve, reject) => {
        this.resolveDeferred = resolve;
        this.rejectDeferred = reject;
      });
      void this.loaded.catch(() => undefined);
      return;
    }
    this.loaded = Promise.resolve(this);
    void this.loaded.then(() => {
      this.status = "loaded";
      this.settled = true;
    });
  }

  resolveLoad(): void {
    if (this.settled || this.resolveDeferred === null) {
      return;
    }
    this.settled = true;
    this.status = "loaded";
    const resolve = this.resolveDeferred;
    this.resolveDeferred = null;
    this.rejectDeferred = null;
    resolve(this);
  }

  rejectLoad(error: Error): void {
    if (this.settled || this.rejectDeferred === null) {
      return;
    }
    this.settled = true;
    this.status = "error";
    const reject = this.rejectDeferred;
    this.resolveDeferred = null;
    this.rejectDeferred = null;
    reject(error);
  }
}

class FakeFontFaceSet implements FontFaceSetLike {
  private readonly faces = new Set<FakeFontFace>();

  add(face: FontFaceLike): FakeFontFaceSet {
    this.faces.add(face as FakeFontFace);
    return this;
  }

  delete(face: FontFaceLike): boolean {
    return this.faces.delete(face as FakeFontFace);
  }

  has(face: FontFaceLike): boolean {
    return this.faces.has(face as FakeFontFace);
  }

  get size(): number {
    return this.faces.size;
  }

  clear(): never {
    throw new Error("FontFaceSet.clear() must never be called by the loader");
  }

  values(): FakeFontFace[] {
    return [...this.faces];
  }

  familyNames(): string[] {
    return [...this.faces].map((face) => face.family);
  }
}

class FakeDocument implements DocumentLike {
  readonly fonts = new FakeFontFaceSet();
  defaultView: FakeWindow | null = null;
}

class FakeWindow implements WindowLike {
  readonly FontFace = FakeFontFace;
  readonly document = new FakeDocument();

  constructor() {
    this.document.defaultView = this;
  }
}

interface PendingRead {
  readonly source: FontFaceSource;
  resolve(buffer: ArrayBuffer): void;
  reject(error: unknown): void;
}

class FakeReader {
  readonly calls: FontFaceSource[] = [];
  inFlight = 0;
  maxInFlight = 0;
  mode: "auto" | "deferred" = "auto";
  failure: Error | null = null;

  private readonly pending: PendingRead[] = [];

  get callCount(): number {
    return this.calls.length;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  readonly read: BinaryReaderFn = async (source: FontFaceSource): Promise<ArrayBuffer> => {
    this.calls.push(source);
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.failure !== null) {
        throw this.failure;
      }
      if (this.mode === "deferred") {
        return await new Promise<ArrayBuffer>((resolve, reject) => {
          this.pending.push({ source, resolve, reject });
        });
      }
      return new ArrayBuffer(8);
    } finally {
      this.inFlight -= 1;
    }
  };

  resolveNext(buffer: ArrayBuffer = new ArrayBuffer(8)): boolean {
    const next = this.pending.shift();
    if (next === undefined) {
      return false;
    }
    next.resolve(buffer);
    return true;
  }

  resolveAll(buffer: ArrayBuffer = new ArrayBuffer(8)): void {
    while (this.resolveNext(buffer)) {
      // Drain every deferred read.
    }
  }
}

function familyIdFor(index: number): FamilyId {
  return asFamilyId(`f1-${index.toString(16).padStart(16, "0")}`);
}

function faceIdFor(label: string): FaceId {
  return asFaceId(`face:${label}`);
}

function vaultPathFor(path: string): VaultPath {
  const parsed = parseVaultPath(path);
  if (parsed === null) {
    throw new Error(`Bad test vault path: ${path}`);
  }
  return parsed;
}

function absolutePathFor(path: string): AbsolutePath {
  const parsed = parseAbsolutePath(path);
  if (parsed === null) {
    throw new Error(`Bad test absolute path: ${path}`);
  }
  return parsed;
}

interface MakeFaceInput {
  readonly familyId: FamilyId;
  readonly label: string;
  readonly path?: string;
  readonly absolute?: boolean;
  readonly size?: number;
  readonly mtime?: number;
  readonly weight?: number;
  readonly style?: FontStyle;
  readonly stretchPercent?: number;
  readonly axes?: VariableAxesSpec | null;
  readonly shadowedBy?: FaceId | null;
  readonly duplicateOf?: FaceId | null;
}

function axis(min: number, defaultValue: number, max: number): AxisRangeSpec {
  return { min, default: defaultValue, max };
}

function makeFace(input: MakeFaceInput): FontFaceRecord {
  const source: FontFaceSource =
    input.absolute === true
      ? {
          kind: "absolute",
          path: absolutePathFor(input.path ?? "/tmp/TestFont.ttf"),
          size: input.size ?? 1000,
          mtime: input.mtime ?? 100
        }
      : {
          kind: "vault",
          path: vaultPathFor(input.path ?? `fonts/${input.label}.ttf`),
          size: input.size ?? 1000,
          mtime: input.mtime ?? 100
        };
  const base = {
    faceId: faceIdFor(input.label),
    familyId: input.familyId,
    source,
    ttcIndex: null,
    format: "ttf" as const,
    instance: {
      weight: input.weight ?? 400,
      style: input.style ?? ({ kind: "normal" } as FontStyle),
      stretchPercent: input.stretchPercent ?? 100,
      opticalSize: null,
      subfamilyLabel: null
    },
    raw: EMPTY_RAW,
    isMonospace: false,
    metadataSource: "binary" as const,
    shadowedBy: input.shadowedBy ?? null,
    duplicateOf: input.duplicateOf ?? null
  };
  if (input.axes !== undefined && input.axes !== null) {
    return { ...base, isVariable: true as const, axes: input.axes };
  }
  return { ...base, isVariable: false as const, axes: null };
}

interface MakeFamilyInput {
  readonly familyId: FamilyId;
  readonly displayName: string;
  readonly slug: string;
  readonly customName?: string | null;
  readonly effectiveName?: string;
  readonly faces: readonly FontFaceRecord[];
  readonly activeFaces?: readonly FontFaceRecord[];
  readonly preferredFace?: FontFaceRecord;
  readonly loadForPerNote?: boolean;
}

function makeFamily(input: MakeFamilyInput): FontFamilyRecord {
  const preferred = input.preferredFace ?? input.faces[0];
  if (preferred === undefined) {
    throw new Error("makeFamily requires at least one face");
  }
  const customName = input.customName ?? null;
  const weights = [...new Set(input.faces.map((face) => face.instance.weight))];
  return {
    familyId: input.familyId,
    displayName: input.displayName,
    customName,
    effectiveName: input.effectiveName ?? customName ?? input.displayName,
    aliases: [],
    slug: input.slug,
    cssVariable: `--fm-${input.slug}`,
    cssClass: `fm-${input.slug}`,
    faces: input.faces,
    activeFaces: input.activeFaces ?? input.faces,
    preferredFace: preferred,
    isVariable: input.faces.some((face) => face.isVariable),
    isMonospace: false,
    isMultiWeight: input.faces.length > 1,
    weights,
    hasItalic: input.faces.some((face) => face.instance.style.kind !== "normal"),
    loadForPerNote: input.loadForPerNote ?? false,
    searchText: input.displayName.toLowerCase()
  };
}

function emptyRole(): RoleSetting {
  return { primaryFamilyId: null, fallbackFamilyId: null };
}

interface MakeSettingsInput {
  readonly interfaceRole?: RoleSetting;
  readonly textRole?: RoleSetting;
  readonly monospaceRole?: RoleSetting;
  readonly aliases?: PluginSettings["aliases"];
  readonly forceStyle?: boolean;
}

function makeSettings(input: MakeSettingsInput = {}): PluginSettings {
  return {
    schemaVersion: 1,
    fontsFolder: "fonts",
    roles: {
      interface: input.interfaceRole ?? emptyRole(),
      text: input.textRole ?? emptyRole(),
      monospace: input.monospaceRole ?? emptyRole()
    },
    aliases: input.aliases ?? {},
    forceStyle: input.forceStyle ?? false,
    emojiFallback: true,
    onboardingDismissed: false,
    previewText: "Preview"
  };
}

function makeSnapshot(families: readonly FontFamilyRecord[]): LibrarySnapshot {
  const byId = new Map<FamilyId, FontFamilyRecord>();
  const bySlug = new Map<string, FontFamilyRecord>();
  let faceCount = 0;
  for (const family of families) {
    byId.set(family.familyId, family);
    bySlug.set(family.slug, family);
    faceCount += family.faces.length;
  }
  return {
    families,
    byId,
    bySlug,
    diagnostics: {
      scanCount: 1,
      lastScanMs: 1,
      cacheStatus: "warm",
      loadedFaceCount: 0,
      totalFaceCount: faceCount,
      totalFamilyCount: families.length,
      warningMessages: []
    }
  };
}

async function tick(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(() => resolve(), 0);
  });
}

async function flush(): Promise<void> {
  await tick();
  await tick();
}

beforeEach(() => {
  FakeFontFace.reset();
});

afterEach(() => {
  FakeFontFace.reset();
});

describe("buildFontFaceDescriptors", () => {
  it("uses instance values for a static face", () => {
    const familyId = familyIdFor(1);
    const face = makeFace({ familyId, label: "static-regular", weight: 400, stretchPercent: 100 });
    expect(buildFontFaceDescriptors(face)).toEqual({
      style: "normal",
      weight: "400",
      stretch: "100%",
      display: "swap"
    });
  });

  it("uses axis ranges for variable weight and stretch", () => {
    const familyId = familyIdFor(2);
    const custom: Record<string, AxisRangeSpec> = {};
    const axes: VariableAxesSpec = {
      wght: axis(100, 400, 900),
      wdth: axis(75, 100, 100),
      custom
    };
    const face = makeFace({
      familyId,
      label: "variable-full",
      weight: 650,
      stretchPercent: 88,
      axes
    });
    expect(buildFontFaceDescriptors(face)).toEqual({
      style: "normal",
      weight: "100 900",
      stretch: "75% 100%",
      display: "swap"
    });
  });

  it("falls back to instance stretch when a variable face has no width axis", () => {
    const familyId = familyIdFor(3);
    const axes: VariableAxesSpec = { wght: axis(200, 400, 800), custom: {} };
    const face = makeFace({
      familyId,
      label: "variable-weight-only",
      weight: 500,
      stretchPercent: 110,
      axes
    });
    expect(buildFontFaceDescriptors(face).weight).toBe("200 800");
    expect(buildFontFaceDescriptors(face).stretch).toBe("110%");
  });

  it("renders oblique angle and italic styles", () => {
    const familyId = familyIdFor(4);
    const oblique = makeFace({
      familyId,
      label: "oblique-12",
      style: { kind: "oblique", angleDeg: 12 }
    });
    const obliqueNoAngle = makeFace({
      familyId,
      label: "oblique-plain",
      style: { kind: "oblique", angleDeg: null }
    });
    const italic = makeFace({
      familyId,
      label: "italic",
      style: { kind: "italic" }
    });
    expect(buildFontFaceDescriptors(oblique).style).toBe("oblique 12deg");
    expect(buildFontFaceDescriptors(obliqueNoAngle).style).toBe("oblique");
    expect(buildFontFaceDescriptors(italic).style).toBe("italic");
  });
});

describe("requiredFamilyIds", () => {
  it("collects role, alias per-note, and family per-note ids that exist in the snapshot", () => {
    const interfaceFamily = makeFamily({
      familyId: familyIdFor(11),
      displayName: "Interface Face",
      slug: "interface-face",
      faces: [makeFace({ familyId: familyIdFor(11), label: "interface-regular" })]
    });
    const fallbackFamily = makeFamily({
      familyId: familyIdFor(12),
      displayName: "Fallback Face",
      slug: "fallback-face",
      faces: [makeFace({ familyId: familyIdFor(12), label: "fallback-regular" })]
    });
    const aliasFamily = makeFamily({
      familyId: familyIdFor(13),
      displayName: "Alias Face",
      slug: "alias-face",
      faces: [makeFace({ familyId: familyIdFor(13), label: "alias-regular" })]
    });
    const familyPerNote = makeFamily({
      familyId: familyIdFor(14),
      displayName: "Per Note Face",
      slug: "per-note-face",
      loadForPerNote: true,
      faces: [makeFace({ familyId: familyIdFor(14), label: "per-note-regular" })]
    });
    const absentId = familyIdFor(99);
    const settings = makeSettings({
      interfaceRole: {
        primaryFamilyId: interfaceFamily.familyId,
        fallbackFamilyId: fallbackFamily.familyId
      },
      textRole: { primaryFamilyId: absentId, fallbackFamilyId: interfaceFamily.familyId },
      aliases: {
        [aliasFamily.familyId]: { customName: null, loadForPerNote: true },
        [absentId]: { customName: null, loadForPerNote: true }
      }
    });
    const snapshot = makeSnapshot([interfaceFamily, fallbackFamily, aliasFamily, familyPerNote]);

    const ids = requiredFamilyIds(settings, snapshot);
    expect(new Set(ids)).toEqual(
      new Set([
        interfaceFamily.familyId,
        fallbackFamily.familyId,
        aliasFamily.familyId,
        familyPerNote.familyId
      ])
    );
    expect(ids).toHaveLength(4);
  });
});

describe("ActiveFontLoader", () => {
  it("loads only active, fallback, and per-note faces", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });

    const interfaceFace = makeFace({
      familyId: familyIdFor(21),
      label: "interface-active",
      path: "fonts/InterfaceActive.ttf"
    });
    const interfaceInactive = makeFace({
      familyId: familyIdFor(21),
      label: "interface-inactive",
      path: "fonts/InterfaceInactive.ttf",
      weight: 700
    });
    const interfaceFamily = makeFamily({
      familyId: familyIdFor(21),
      displayName: "Interface Active",
      slug: "interface-active",
      faces: [interfaceFace, interfaceInactive],
      activeFaces: [interfaceFace]
    });
    const fallbackFamily = makeFamily({
      familyId: familyIdFor(22),
      displayName: "Fallback Active",
      slug: "fallback-active",
      faces: [
        makeFace({
          familyId: familyIdFor(22),
          label: "fallback-active",
          path: "fonts/FallbackActive.ttf"
        })
      ]
    });
    const aliasFamily = makeFamily({
      familyId: familyIdFor(23),
      displayName: "Alias Active",
      slug: "alias-active",
      faces: [
        makeFace({
          familyId: familyIdFor(23),
          label: "alias-active",
          path: "fonts/AliasActive.ttf"
        })
      ]
    });
    const familyPerNote = makeFamily({
      familyId: familyIdFor(24),
      displayName: "Family Per Note",
      slug: "family-per-note",
      loadForPerNote: true,
      faces: [
        makeFace({
          familyId: familyIdFor(24),
          label: "family-per-note",
          path: "fonts/FamilyPerNote.ttf"
        })
      ]
    });
    const unusedFamily = makeFamily({
      familyId: familyIdFor(25),
      displayName: "Unused Face",
      slug: "unused-face",
      faces: [
        makeFace({
          familyId: familyIdFor(25),
          label: "unused",
          path: "fonts/Unused.ttf"
        })
      ]
    });

    const settings = makeSettings({
      interfaceRole: {
        primaryFamilyId: interfaceFamily.familyId,
        fallbackFamilyId: fallbackFamily.familyId
      },
      aliases: {
        [aliasFamily.familyId]: { customName: null, loadForPerNote: true }
      }
    });
    const snapshot = makeSnapshot([
      interfaceFamily,
      fallbackFamily,
      aliasFamily,
      familyPerNote,
      unusedFamily
    ]);

    await loader.sync(settings, snapshot);

    expect(mainWindow.document.fonts.familyNames().sort()).toEqual([
      "Alias Active",
      "Fallback Active",
      "Family Per Note",
      "Interface Active"
    ]);
    expect(loader.loadedFaceCount).toBe(4);
    expect(loader.getLoadedFaceCount()).toBe(4);
    expect(reader.callCount).toBe(4);
    expect(reader.calls.map((source) => source.path)).not.toContain("fonts/InterfaceInactive.ttf");
    expect(reader.calls.map((source) => source.path)).not.toContain("fonts/Unused.ttf");
    expect(loader.getLoadState(interfaceFace.faceId)).toEqual({ kind: "loaded" });
    expect(loader.getLoadState(interfaceInactive.faceId)).toEqual({ kind: "unloaded" });
    expect(loader.getLoadedFamilyIds()).toEqual(
      new Set([
        interfaceFamily.familyId,
        fallbackFamily.familyId,
        aliasFamily.familyId,
        familyPerNote.familyId
      ])
    );
  });

  it("does zero reads and zero constructions when only forceStyle toggles", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const family = makeFamily({
      familyId: familyIdFor(31),
      displayName: "Stable Face",
      slug: "stable-face",
      faces: [makeFace({ familyId: familyIdFor(31), label: "stable-regular" })]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });
    const snapshot = makeSnapshot([family]);

    await loader.sync(settings, snapshot);
    const readsAfterFirst = reader.callCount;
    const constructionsAfterFirst = FakeFontFace.instances.length;

    await loader.sync({ ...settings, forceStyle: true }, snapshot);

    expect(reader.callCount).toBe(readsAfterFirst);
    expect(FakeFontFace.instances.length).toBe(constructionsAfterFirst);
    expect(mainWindow.document.fonts.size).toBe(1);
  });

  it("removes faces that are no longer required when roles change", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const firstFamily = makeFamily({
      familyId: familyIdFor(41),
      displayName: "First Role",
      slug: "first-role",
      faces: [
        makeFace({
          familyId: familyIdFor(41),
          label: "first-role",
          path: "fonts/FirstRole.ttf"
        })
      ]
    });
    const fallbackFamily = makeFamily({
      familyId: familyIdFor(42),
      displayName: "Old Fallback",
      slug: "old-fallback",
      faces: [
        makeFace({
          familyId: familyIdFor(42),
          label: "old-fallback",
          path: "fonts/OldFallback.ttf"
        })
      ]
    });
    const secondFamily = makeFamily({
      familyId: familyIdFor(43),
      displayName: "Second Role",
      slug: "second-role",
      faces: [
        makeFace({
          familyId: familyIdFor(43),
          label: "second-role",
          path: "fonts/SecondRole.ttf"
        })
      ]
    });
    const snapshot = makeSnapshot([firstFamily, fallbackFamily, secondFamily]);
    const firstSettings = makeSettings({
      interfaceRole: {
        primaryFamilyId: firstFamily.familyId,
        fallbackFamilyId: fallbackFamily.familyId
      }
    });
    const secondSettings = makeSettings({
      interfaceRole: { primaryFamilyId: secondFamily.familyId, fallbackFamilyId: null }
    });

    await loader.sync(firstSettings, snapshot);
    expect(mainWindow.document.fonts.familyNames().sort()).toEqual([
      "First Role",
      "Old Fallback"
    ]);

    await loader.sync(secondSettings, snapshot);
    expect(mainWindow.document.fonts.familyNames()).toEqual(["Second Role"]);
    expect(mainWindow.document.fonts.size).toBe(1);
    expect(loader.loadedFaceCount).toBe(1);
    expect(reader.callCount).toBe(3);
  });

  it("registers both names only when a custom name differs from the display name", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const dualNameFamily = makeFamily({
      familyId: familyIdFor(51),
      displayName: "Inter Display",
      customName: "My Inter",
      slug: "inter-display",
      faces: [makeFace({ familyId: familyIdFor(51), label: "inter-dual" })]
    });
    const singleNameFamily = makeFamily({
      familyId: familyIdFor(52),
      displayName: "Plain Face",
      slug: "plain-face",
      faces: [makeFace({ familyId: familyIdFor(52), label: "plain-single" })]
    });
    const settings = makeSettings({
      interfaceRole: {
        primaryFamilyId: dualNameFamily.familyId,
        fallbackFamilyId: singleNameFamily.familyId
      }
    });

    await loader.sync(settings, makeSnapshot([dualNameFamily, singleNameFamily]));

    expect(mainWindow.document.fonts.familyNames().sort()).toEqual([
      "Inter Display",
      "My Inter",
      "Plain Face"
    ]);
    expect(FakeFontFace.instances).toHaveLength(3);
  });

  it("registers into an attached popout window and removes only that window on detach", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const popoutWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const family = makeFamily({
      familyId: familyIdFor(61),
      displayName: "Popout Face",
      slug: "popout-face",
      faces: [makeFace({ familyId: familyIdFor(61), label: "popout-regular" })]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });

    await loader.sync(settings, makeSnapshot([family]));
    expect(mainWindow.document.fonts.familyNames()).toEqual(["Popout Face"]);

    const readsBeforeAttach = reader.callCount;
    await loader.attachWindow(popoutWindow);
    expect(popoutWindow.document.fonts.familyNames()).toEqual(["Popout Face"]);
    expect(reader.callCount).toBe(readsBeforeAttach);

    loader.detachWindow(popoutWindow);
    expect(popoutWindow.document.fonts.size).toBe(0);
    expect(mainWindow.document.fonts.familyNames()).toEqual(["Popout Face"]);

    await loader.attachWindow(popoutWindow);
    expect(popoutWindow.document.fonts.size).toBe(1);
    loader.detachWindow(popoutWindow.document);
    expect(popoutWindow.document.fonts.size).toBe(0);
    expect(mainWindow.document.fonts.size).toBe(1);
  });

  it("leaves zero faces after dispose during a deferred binary read", async () => {
    const reader = new FakeReader();
    reader.mode = "deferred";
    const mainWindow = new FakeWindow();
    const popoutWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    await loader.attachWindow(popoutWindow);
    const family = makeFamily({
      familyId: familyIdFor(71),
      displayName: "Pending Read Face",
      slug: "pending-read-face",
      faces: [makeFace({ familyId: familyIdFor(71), label: "pending-read" })]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });

    const pendingSync = loader.sync(settings, makeSnapshot([family]));
    await flush();
    expect(reader.callCount).toBe(1);

    loader.dispose();
    reader.resolveAll();
    await pendingSync;
    await flush();

    expect(FakeFontFace.instances).toHaveLength(0);
    expect(mainWindow.document.fonts.size).toBe(0);
    expect(popoutWindow.document.fonts.size).toBe(0);

    await loader.sync(settings, makeSnapshot([family]));
    expect(reader.callCount).toBe(1);
    loader.dispose();
  });

  it("leaves zero faces after dispose during a deferred FontFace load", async () => {
    FakeFontFace.loadMode = "deferred";
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const popoutWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const family = makeFamily({
      familyId: familyIdFor(72),
      displayName: "Pending Load Face",
      slug: "pending-load-face",
      faces: [makeFace({ familyId: familyIdFor(72), label: "pending-load" })]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });
    const snapshot = makeSnapshot([family]);

    await loader.attachWindow(popoutWindow);
    const pendingSync = loader.sync(settings, snapshot);
    await flush();
    expect(mainWindow.document.fonts.size).toBe(1);
    expect(popoutWindow.document.fonts.size).toBe(1);

    loader.dispose();
    expect(mainWindow.document.fonts.size).toBe(0);
    expect(popoutWindow.document.fonts.size).toBe(0);

    FakeFontFace.resolveAllDeferred();
    await pendingSync;
    await flush();
    expect(mainWindow.document.fonts.size).toBe(0);
    expect(popoutWindow.document.fonts.size).toBe(0);
  });

  it("records a timeout error, resolves sync, and flips to loaded on late resolution", async () => {
    FakeFontFace.loadMode = "deferred";
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow, timeoutMs: 20 });
    const face = makeFace({ familyId: familyIdFor(81), label: "timeout-face" });
    const family = makeFamily({
      familyId: familyIdFor(81),
      displayName: "Timeout Face",
      slug: "timeout-face",
      faces: [face]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });

    await loader.sync(settings, makeSnapshot([family]));

    expect(loader.getLoadState(face.faceId)).toEqual({ kind: "error", message: "timeout 20ms" });
    expect(loader.getFaceState(face.faceId)).toEqual({ kind: "error", message: "timeout 20ms" });
    expect(mainWindow.document.fonts.size).toBe(1);
    expect(FONT_LOAD_TIMEOUT_MS).toBe(3000);

    FakeFontFace.resolveAllDeferred();
    await flush();
    expect(loader.getLoadState(face.faceId)).toEqual({ kind: "loaded" });
  });

  it("records a reader error without throwing and retries on the next sync", async () => {
    const reader = new FakeReader();
    reader.failure = new Error("reader exploded");
    const mainWindow = new FakeWindow();
    const loader = new ActiveFontLoader(reader.read, { window: mainWindow });
    const face = makeFace({ familyId: familyIdFor(91), label: "reader-error" });
    const family = makeFamily({
      familyId: familyIdFor(91),
      displayName: "Reader Error Face",
      slug: "reader-error-face",
      faces: [face]
    });
    const settings = makeSettings({
      interfaceRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });
    const snapshot = makeSnapshot([family]);

    await loader.sync(settings, snapshot);
    expect(loader.getLoadState(face.faceId)).toEqual({
      kind: "error",
      message: "reader exploded"
    });
    expect(mainWindow.document.fonts.size).toBe(0);
    expect(loader.loadedFaceCount).toBe(0);

    reader.failure = null;
    await loader.sync(settings, snapshot);
    expect(loader.getLoadState(face.faceId)).toEqual({ kind: "loaded" });
    expect(mainWindow.document.fonts.size).toBe(1);
  });
});

describe("PreviewFontLoader", () => {
  it("loads only the preferred face under the synthetic preview name", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const regular = makeFace({
      familyId: familyIdFor(101),
      label: "preview-regular",
      path: "fonts/PreviewRegular.ttf",
      weight: 400
    });
    const preferred = makeFace({
      familyId: familyIdFor(101),
      label: "preview-bold",
      path: "fonts/PreviewBold.ttf",
      weight: 700
    });
    const family = makeFamily({
      familyId: familyIdFor(101),
      displayName: "Preview Face",
      slug: "preview-face",
      faces: [regular, preferred],
      preferredFace: preferred
    });

    const state = await loader.ensurePreview(family);

    expect(state).toEqual({ kind: "ready", cssFamily: "__fm-preview-preview-face" });
    expect(loader.getPreviewState(family.familyId)).toEqual(state);
    expect(mainWindow.document.fonts.familyNames()).toEqual(["__fm-preview-preview-face"]);
    expect(mainWindow.document.fonts.values()[0]?.descriptors?.weight).toBe("700");
    expect(reader.callCount).toBe(1);
    expect(reader.calls[0]?.path).toBe("fonts/PreviewBold.ttf");
    loader.dispose();
  });

  it("dedupes concurrent and ready requests and reloads after the preferred source changes", async () => {
    const reader = new FakeReader();
    reader.mode = "deferred";
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const firstFace = makeFace({
      familyId: familyIdFor(111),
      label: "dedupe-face",
      path: "fonts/Dedupe.ttf",
      mtime: 100
    });
    const family = makeFamily({
      familyId: familyIdFor(111),
      displayName: "Dedupe Face",
      slug: "dedupe-face",
      faces: [firstFace],
      preferredFace: firstFace
    });

    const firstRequest = loader.ensurePreview(family);
    const secondRequest = loader.ensurePreview(family);
    expect(reader.callCount).toBe(1);
    reader.resolveNext();
    await expect(firstRequest).resolves.toEqual({
      kind: "ready",
      cssFamily: "__fm-preview-dedupe-face"
    });
    await expect(secondRequest).resolves.toEqual({
      kind: "ready",
      cssFamily: "__fm-preview-dedupe-face"
    });

    await loader.ensurePreview(family);
    expect(reader.callCount).toBe(1);

    reader.mode = "auto";
    const changedFace = makeFace({
      familyId: familyIdFor(111),
      label: "dedupe-face",
      path: "fonts/Dedupe.ttf",
      mtime: 200
    });
    const changedFamily = makeFamily({
      familyId: familyIdFor(111),
      displayName: "Dedupe Face",
      slug: "dedupe-face",
      faces: [changedFace],
      preferredFace: changedFace
    });
    await loader.ensurePreview(changedFamily);
    expect(reader.callCount).toBe(2);
    expect(loader.getPreviewState(family.familyId)).toEqual({
      kind: "ready",
      cssFamily: "__fm-preview-dedupe-face"
    });
    loader.dispose();
  });

  it("evicts the least recently used preview beyond the cap while respecting a pin", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const families: FontFamilyRecord[] = [];
    for (let index = 0; index < MAX_PREVIEW_FAMILIES + 2; index += 1) {
      const id = familyIdFor(200 + index);
      families.push(
        makeFamily({
          familyId: id,
          displayName: `LRU Face ${index}`,
          slug: `lru-face-${index}`,
          faces: [
            makeFace({
              familyId: id,
              label: `lru-face-${index}`,
              path: `fonts/LruFace${index}.ttf`
            })
          ]
        })
      );
    }

    for (let index = 0; index < MAX_PREVIEW_FAMILIES; index += 1) {
      const family = families[index];
      if (family !== undefined) {
        await loader.ensurePreview(family);
      }
    }
    const oldest = families[0];
    const secondOldest = families[1];
    const touched = families[2];
    if (oldest === undefined || secondOldest === undefined || touched === undefined) {
      throw new Error("LRU fixture families are missing");
    }

    loader.pin(oldest.familyId);
    // A ready-state access makes the third family most recently used.
    expect(loader.getPreviewState(touched.familyId).kind).toBe("ready");

    const extraFamily = families[MAX_PREVIEW_FAMILIES];
    if (extraFamily === undefined) {
      throw new Error("LRU extra family is missing");
    }
    await loader.ensurePreview(extraFamily);

    expect(loader.getPreviewState(oldest.familyId)).toEqual({
      kind: "ready",
      cssFamily: "__fm-preview-lru-face-0"
    });
    expect(loader.getPreviewState(secondOldest.familyId)).toEqual({ kind: "idle" });
    expect(loader.getPreviewState(touched.familyId).kind).toBe("ready");
    expect(loader.getPreviewState(extraFamily.familyId).kind).toBe("ready");
    expect(mainWindow.document.fonts.familyNames()).not.toContain("__fm-preview-lru-face-1");
    expect(mainWindow.document.fonts.size).toBe(MAX_PREVIEW_FAMILIES);
    loader.dispose();
  });

  it("allows the preview cache to exceed the cap when every family is pinned", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const families: FontFamilyRecord[] = [];
    for (let index = 0; index < MAX_PREVIEW_FAMILIES + 1; index += 1) {
      const id = familyIdFor(300 + index);
      families.push(
        makeFamily({
          familyId: id,
          displayName: `Pinned Face ${index}`,
          slug: `pinned-face-${index}`,
          faces: [
            makeFace({
              familyId: id,
              label: `pinned-face-${index}`,
              path: `fonts/PinnedFace${index}.ttf`
            })
          ]
        })
      );
    }
    for (const family of families) {
      loader.pin(family.familyId);
    }
    for (const family of families) {
      await loader.ensurePreview(family);
      expect(loader.getPreviewState(family.familyId).kind).toBe("ready");
    }
    expect(mainWindow.document.fonts.size).toBe(MAX_PREVIEW_FAMILIES + 1);
    loader.dispose();
  });

  it("never exceeds four concurrent loads and runs high priority work first", async () => {
    const reader = new FakeReader();
    reader.mode = "deferred";
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });

    const makePreviewFamily = (index: number, prefix: string): FontFamilyRecord => {
      const id = familyIdFor(400 + index);
      return makeFamily({
        familyId: id,
        displayName: `${prefix} Face ${index}`,
        slug: `${prefix}-face-${index}`,
        faces: [
          makeFace({
            familyId: id,
            label: `${prefix}-face-${index}`,
            path: `fonts/${prefix}Face${index}.ttf`
          })
        ]
      });
    };

    const blockers = [0, 1, 2, 3].map((index) => makePreviewFamily(index, "blocker"));
    const queuedNormal = [4, 5].map((index) => makePreviewFamily(index, "queued"));
    const highFamily = makePreviewFamily(6, "high");
    const previousFamilies = [...blockers, ...queuedNormal].map((family) => family.familyId);
    expect(previousFamilies).toHaveLength(6);

    const blockerRequests = blockers.map((family) => loader.ensurePreview(family, "normal"));
    expect(reader.callCount).toBe(MAX_CONCURRENT_PREVIEW_LOADS);
    expect(reader.maxInFlight).toBe(MAX_CONCURRENT_PREVIEW_LOADS);

    const queuedNormalRequests = queuedNormal.map((family) =>
      loader.ensurePreview(family, "normal")
    );
    const highRequest = loader.ensurePreview(highFamily, "high");
    expect(reader.callCount).toBe(MAX_CONCURRENT_PREVIEW_LOADS);

    reader.resolveNext();
    await flush();
    expect(reader.callCount).toBe(5);
    expect(reader.calls[4]?.path).toBe("fonts/highFace6.ttf");

    reader.resolveNext();
    await flush();
    expect(reader.calls[5]?.path).toBe("fonts/queuedFace4.ttf");

    reader.mode = "auto";
    reader.resolveAll();
    await flush();
    reader.resolveAll();

    const states = await Promise.all([
      ...blockerRequests,
      ...queuedNormalRequests,
      highRequest
    ]);
    for (const state of states) {
      expect(state.kind).toBe("ready");
    }
    expect(reader.maxInFlight).toBeLessThanOrEqual(MAX_CONCURRENT_PREVIEW_LOADS);
    loader.dispose();
  });

  it("reconciles away vanished and changed families unless they are pinned", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });

    const keepFamily = makeFamily({
      familyId: familyIdFor(511),
      displayName: "Keep Face",
      slug: "keep-face",
      faces: [makeFace({ familyId: familyIdFor(511), label: "keep-face" })]
    });
    const changedFace = makeFace({
      familyId: familyIdFor(512),
      label: "changed-face",
      path: "fonts/ChangedFace.ttf",
      mtime: 100
    });
    const changedFamily = makeFamily({
      familyId: familyIdFor(512),
      displayName: "Changed Face",
      slug: "changed-face",
      faces: [changedFace],
      preferredFace: changedFace
    });
    const vanishedFamily = makeFamily({
      familyId: familyIdFor(513),
      displayName: "Vanished Face",
      slug: "vanished-face",
      faces: [makeFace({ familyId: familyIdFor(513), label: "vanished-face" })]
    });
    const pinnedFamily = makeFamily({
      familyId: familyIdFor(514),
      displayName: "Pinned Keep Face",
      slug: "pinned-keep-face",
      faces: [makeFace({ familyId: familyIdFor(514), label: "pinned-keep-face" })]
    });

    await loader.ensurePreview(keepFamily);
    await loader.ensurePreview(changedFamily);
    await loader.ensurePreview(vanishedFamily);
    await loader.ensurePreview(pinnedFamily);
    loader.pin(pinnedFamily.familyId);

    const changedMtimeFace = makeFace({
      familyId: familyIdFor(512),
      label: "changed-face",
      path: "fonts/ChangedFace.ttf",
      mtime: 999
    });
    const changedMtimeFamily = makeFamily({
      familyId: familyIdFor(512),
      displayName: "Changed Face",
      slug: "changed-face",
      faces: [changedMtimeFace],
      preferredFace: changedMtimeFace
    });

    loader.reconcile([keepFamily, changedMtimeFamily]);

    expect(loader.getPreviewState(keepFamily.familyId).kind).toBe("ready");
    expect(loader.getPreviewState(changedFamily.familyId)).toEqual({ kind: "idle" });
    expect(loader.getPreviewState(vanishedFamily.familyId)).toEqual({ kind: "idle" });
    expect(loader.getPreviewState(pinnedFamily.familyId).kind).toBe("ready");
    expect(mainWindow.document.fonts.familyNames().sort()).toEqual([
      "__fm-preview-keep-face",
      "__fm-preview-pinned-keep-face"
    ]);

    const readsBeforeReload = reader.callCount;
    await loader.ensurePreview(changedMtimeFamily);
    expect(reader.callCount).toBe(readsBeforeReload + 1);
    expect(loader.getPreviewState(changedFamily.familyId).kind).toBe("ready");
    loader.dispose();
  });

  it("notifies subscribers on loading and ready transitions and honors unsubscribe", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const notifications: Array<{ familyId: FamilyId; state: PreviewState }> = [];
    const unsubscribe = loader.subscribe((familyId, state) => {
      notifications.push({ familyId, state });
    });

    const family = makeFamily({
      familyId: familyIdFor(521),
      displayName: "Notify Face",
      slug: "notify-face",
      faces: [makeFace({ familyId: familyIdFor(521), label: "notify-face" })]
    });
    await loader.ensurePreview(family);

    expect(notifications).toEqual([
      { familyId: family.familyId, state: { kind: "loading" } },
      {
        familyId: family.familyId,
        state: { kind: "ready", cssFamily: "__fm-preview-notify-face" }
      }
    ]);

    const silentNotifications: Array<{ familyId: FamilyId; state: PreviewState }> = [];
    const unsubscribeSilent = loader.subscribe((familyId, state) => {
      silentNotifications.push({ familyId, state });
    });
    unsubscribeSilent();

    const secondFamily = makeFamily({
      familyId: familyIdFor(522),
      displayName: "Second Notify Face",
      slug: "second-notify-face",
      faces: [makeFace({ familyId: familyIdFor(522), label: "second-notify-face" })]
    });
    await loader.ensurePreview(secondFamily);
    expect(silentNotifications).toEqual([]);
    expect(notifications).toHaveLength(4);
    unsubscribe();
    loader.dispose();
  });

  it("supports popout attachment and leaves zero preview faces after dispose", async () => {
    const reader = new FakeReader();
    const mainWindow = new FakeWindow();
    const popoutWindow = new FakeWindow();
    const loader = new PreviewFontLoader(reader.read, { window: mainWindow });
    const family = makeFamily({
      familyId: familyIdFor(531),
      displayName: "Preview Popout Face",
      slug: "preview-popout-face",
      faces: [makeFace({ familyId: familyIdFor(531), label: "preview-popout-face" })]
    });
    const pendingFamily = makeFamily({
      familyId: familyIdFor(532),
      displayName: "Preview Pending Face",
      slug: "preview-pending-face",
      faces: [makeFace({ familyId: familyIdFor(532), label: "preview-pending-face" })]
    });

    await loader.ensurePreview(family);
    await loader.attachWindow(popoutWindow);
    expect(popoutWindow.document.fonts.familyNames()).toEqual([
      "__fm-preview-preview-popout-face"
    ]);

    loader.detachWindow(popoutWindow);
    expect(popoutWindow.document.fonts.size).toBe(0);
    expect(mainWindow.document.fonts.size).toBe(1);

    await loader.attachWindow(popoutWindow);
    reader.mode = "deferred";
    const pendingRequest = loader.ensurePreview(pendingFamily);
    await flush();
    expect(reader.callCount).toBe(2);

    loader.dispose();
    loader.dispose();
    reader.resolveAll();
    await expect(pendingRequest).resolves.toEqual({ kind: "error", message: "disposed" });
    await flush();

    expect(mainWindow.document.fonts.size).toBe(0);
    expect(popoutWindow.document.fonts.size).toBe(0);
    expect(loader.getPreviewState(family.familyId)).toEqual({ kind: "idle" });
  });

  it("evicts failed FontFace entries from doc.fonts and loaded sets when loaded rejects", async () => {
    const win = new FakeWindow();
    const rejectCtor = win.FontFace;
    const rejectingWin = {
      document: win.document,
      FontFace: class extends rejectCtor {
        constructor(
          family: string,
          source: ArrayBuffer,
          descriptors: { style: string; weight: string; stretch: string; display: "swap" }
        ) {
          super(family, source, descriptors);
          (this as unknown as { loaded: Promise<unknown> }).loaded = Promise.reject(
            new Error("corrupt font bytes")
          );
        }
      }
    };
    const reader = new FakeReader();
    const loader = new ActiveFontLoader(reader.read, { window: rejectingWin });
    const family = makeFamily({
      familyId: familyIdFor(601),
      displayName: "Broken Font",
      slug: "broken-font",
      faces: [makeFace({ familyId: familyIdFor(601), label: "broken" })]
    });
    const settings = makeSettings({
      textRole: { primaryFamilyId: family.familyId, fallbackFamilyId: null }
    });
    const snapshot = makeSnapshot([family]);

    await loader.sync(settings, snapshot);

    expect(loader.getLoadState(family.faces[0]!.faceId)).toEqual({
      kind: "error",
      message: "corrupt font bytes"
    });
    expect(loader.getLoadedFaceCount()).toBe(0);
    expect(loader.getLoadedFamilyIds().size).toBe(0);
    expect(rejectingWin.document.fonts.size).toBe(0);
    loader.dispose();
  });
});
