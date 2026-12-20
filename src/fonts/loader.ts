import { FONT_ROLES } from "../types";
import { startTimeout, stopTimeout } from "../timers";
import type {
  FaceId,
  FamilyId,
  FontFaceRecord,
  FontFaceSource,
  FontFamilyRecord,
  FontLoadState,
  LibrarySnapshot,
  PluginSettings,
  PreviewLoaderPort,
  PreviewState
} from "../types";

export type BinaryReaderFn = (source: FontFaceSource) => Promise<ArrayBuffer>;

export const MAX_PREVIEW_FAMILIES = 24;
export const MAX_CONCURRENT_PREVIEW_LOADS = 4;
export const FONT_LOAD_TIMEOUT_MS = 3000;

export interface FontFaceDescriptors {
  readonly style: string;
  readonly weight: string;
  readonly stretch: string;
  readonly display: "swap";
}

export interface FontFaceLike {
  readonly family: string;
  readonly loaded: Promise<unknown>;
  readonly status?: string;
}

export interface FontFaceSetLike {
  add(face: FontFaceLike): unknown;
  delete(face: FontFaceLike): boolean;
  has?(face: FontFaceLike): boolean;
  readonly size?: number;
}

export interface DocumentLike {
  readonly fonts: FontFaceSetLike;
  readonly defaultView?: WindowLike | null;
}

export interface FontFaceConstructorLike {
  new (family: string, source: ArrayBuffer, descriptors: FontFaceDescriptors): FontFaceLike;
}

export interface WindowLike {
  readonly FontFace: FontFaceConstructorLike;
  readonly document: DocumentLike;
}

export type WindowOrDocument = WindowLike | DocumentLike;

export interface FontLoaderOptions {
  readonly readBinary?: BinaryReaderFn;
  readonly reader?: BinaryReaderFn;
  readonly binaryReader?: BinaryReaderFn;
  readonly read?: BinaryReaderFn;
  readonly windows?: readonly WindowOrDocument[];
  readonly window?: WindowOrDocument | null;
  readonly document?: DocumentLike | null;
  readonly timeoutMs?: number;
  readonly timeout?: number;
}

const FALLBACK_BINARY_READER: BinaryReaderFn = async (): Promise<ArrayBuffer> => {
  throw new Error("No binary reader configured");
};

function unavailableFontFaceCtor(): never {
  throw new Error("No FontFace constructor available for this document");
}

const UNAVAILABLE_FONT_FACE = unavailableFontFaceCtor as unknown as FontFaceConstructorLike;

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFontFaceSetLike(value: unknown): value is FontFaceSetLike {
  if (!isRecordValue(value)) {
    return false;
  }
  return typeof value["add"] === "function" && typeof value["delete"] === "function";
}

function isDocumentLike(value: unknown): value is DocumentLike {
  if (!isRecordValue(value)) {
    return false;
  }
  return isFontFaceSetLike(value["fonts"]);
}

function isWindowLike(value: unknown): value is WindowLike {
  if (!isRecordValue(value)) {
    return false;
  }
  return typeof value["FontFace"] === "function" && isDocumentLike(value["document"]);
}

function globalWindowLike(): WindowLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const candidate: unknown = window;
  return isWindowLike(candidate) ? candidate : null;
}

function globalFontFaceCtor(): FontFaceConstructorLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const candidate: unknown = window;
  if (!isRecordValue(candidate)) {
    return null;
  }
  const ctor = candidate["FontFace"];
  return typeof ctor === "function" ? (ctor as unknown as FontFaceConstructorLike) : null;
}

function resolveWindowForDocument(doc: DocumentLike): WindowLike {
  const defaultView = doc.defaultView;
  if (defaultView !== undefined && defaultView !== null && isWindowLike(defaultView)) {
    return defaultView;
  }
  const ctor = globalFontFaceCtor();
  if (ctor !== null) {
    return { FontFace: ctor, document: doc };
  }
  return { FontFace: UNAVAILABLE_FONT_FACE, document: doc };
}

function trackWindowInput(
  tracked: Map<DocumentLike, WindowLike>,
  input: WindowOrDocument
): DocumentLike | null {
  if (isWindowLike(input)) {
    tracked.set(input.document, input);
    return input.document;
  }
  if (isDocumentLike(input)) {
    tracked.set(input, resolveWindowForDocument(input));
    return input;
  }
  return null;
}

function resolveDocumentInput(input: WindowOrDocument): DocumentLike | null {
  if (isWindowLike(input)) {
    return input.document;
  }
  if (isDocumentLike(input)) {
    return input;
  }
  return null;
}

function initTrackedWindows(
  tracked: Map<DocumentLike, WindowLike>,
  options: FontLoaderOptions
): void {
  if (options.windows !== undefined && options.windows !== null) {
    const windowsInput: readonly WindowOrDocument[] = Array.isArray(options.windows)
      ? options.windows
      : [options.windows as unknown as WindowOrDocument];
    for (const win of windowsInput) {
      trackWindowInput(tracked, win);
    }
  }
  if (options.window !== undefined && options.window !== null) {
    trackWindowInput(tracked, options.window);
  }
  if (options.document !== undefined && options.document !== null) {
    trackWindowInput(tracked, options.document);
  }
}

function ensureDefaultWindow(tracked: Map<DocumentLike, WindowLike>): void {
  if (tracked.size > 0) {
    return;
  }
  const globalWin = globalWindowLike();
  if (globalWin !== null) {
    tracked.set(globalWin.document, globalWin);
  }
}

function normalizeTimeoutMs(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : FONT_LOAD_TIMEOUT_MS;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function buildFontFaceDescriptors(face: FontFaceRecord): FontFaceDescriptors {
  let weight: string;
  if (face.isVariable) {
    const wght = face.axes.wght;
    weight = wght !== undefined ? `${wght.min} ${wght.max}` : String(face.instance.weight);
  } else {
    weight = String(face.instance.weight);
  }

  const styleSpec = face.instance.style;
  let style: string;
  if (styleSpec.kind === "normal") {
    style = "normal";
  } else if (styleSpec.kind === "italic") {
    style = "italic";
  } else {
    style = styleSpec.angleDeg === null ? "oblique" : `oblique ${styleSpec.angleDeg}deg`;
  }

  let stretch: string;
  if (face.isVariable) {
    const wdth = face.axes.wdth;
    stretch =
      wdth !== undefined ? `${wdth.min}% ${wdth.max}%` : `${face.instance.stretchPercent}%`;
  } else {
    stretch = `${face.instance.stretchPercent}%`;
  }

  return { style, weight, stretch, display: "swap" };
}

function sourceSignature(source: FontFaceSource): string {
  return `${source.kind}:${source.path}:${source.size}:${source.mtime}`;
}

function registrationNames(family: FontFamilyRecord): string[] {
  const effectiveName = family.effectiveName ?? family.customName ?? family.displayName;
  const names: string[] = [effectiveName];
  const customName = family.customName;
  const displayName = family.displayName;
  if (
    customName !== null &&
    customName !== displayName &&
    displayName !== effectiveName &&
    !names.includes(displayName)
  ) {
    names.push(displayName);
  }
  return names;
}

function isFamilyArray(
  value: LibrarySnapshot | PluginSettings | readonly FontFamilyRecord[]
): value is readonly FontFamilyRecord[] {
  return Array.isArray(value);
}

function snapshotFamilies(
  snapshot: LibrarySnapshot | readonly FontFamilyRecord[]
): FontFamilyRecord[] {
  if (isFamilyArray(snapshot)) {
    return [...snapshot];
  }
  if (isRecordValue(snapshot) && Array.isArray(snapshot["families"])) {
    return [...(snapshot["families"] as FontFamilyRecord[])];
  }
  const byId = snapshot.byId;
  if (byId !== undefined && byId !== null && typeof byId.values === "function") {
    return [...byId.values()];
  }
  return [];
}

function snapshotFamilyById(
  snapshot: LibrarySnapshot | readonly FontFamilyRecord[],
  familyId: FamilyId
): FontFamilyRecord | undefined {
  if (isFamilyArray(snapshot)) {
    return snapshot.find((family) => family.familyId === familyId);
  }
  const byId = snapshot.byId;
  if (byId !== undefined && byId !== null && typeof byId.get === "function") {
    const found = byId.get(familyId);
    if (found !== undefined) {
      return found;
    }
  }
  return snapshotFamilies(snapshot).find((family) => family.familyId === familyId);
}

export function requiredFamilyIds(
  settings: PluginSettings,
  snapshot: LibrarySnapshot | readonly FontFamilyRecord[]
): FamilyId[] {
  const families = snapshotFamilies(snapshot);
  const present = new Set<FamilyId>();
  for (const family of families) {
    present.add(family.familyId);
  }
  if (!Array.isArray(snapshot)) {
    const byId = (snapshot as LibrarySnapshot).byId;
    if (byId !== undefined && byId !== null && typeof byId.keys === "function") {
      for (const key of byId.keys()) {
        present.add(key);
      }
    }
  }

  const result: FamilyId[] = [];
  const seen = new Set<FamilyId>();
  const add = (familyId: FamilyId | null | undefined): void => {
    if (familyId === null || familyId === undefined) {
      return;
    }
    if (!present.has(familyId) || seen.has(familyId)) {
      return;
    }
    seen.add(familyId);
    result.push(familyId);
  };

  const roles = settings.roles;
  if (roles !== undefined && roles !== null) {
    for (const role of FONT_ROLES) {
      const roleSetting = roles[role];
      if (roleSetting === undefined || roleSetting === null) {
        continue;
      }
      add(roleSetting.primaryFamilyId);
      add(roleSetting.fallbackFamilyId);
    }
  }

  const aliases = settings.aliases;
  if (aliases !== undefined && aliases !== null) {
    for (const [aliasFamilyId, alias] of Object.entries(aliases)) {
      if (alias?.loadForPerNote === true) {
        add(aliasFamilyId as FamilyId);
      }
    }
  }
  for (const family of families) {
    if (family.loadForPerNote === true) {
      add(family.familyId);
    }
  }

  return result;
}

interface ParsedLoaderArgs {
  readonly reader: BinaryReaderFn;
  readonly options: FontLoaderOptions;
}

function isDirectWindowOrDocument(value: unknown): value is WindowOrDocument {
  return isWindowLike(value) || isDocumentLike(value);
}

function parseLoaderArgs(
  first: BinaryReaderFn | FontLoaderOptions | undefined,
  second: FontLoaderOptions | undefined
): ParsedLoaderArgs {
  let readerFn: BinaryReaderFn | undefined;
  let options: FontLoaderOptions = {};
  if (typeof first === "function") {
    readerFn = first;
  } else if (isDirectWindowOrDocument(first)) {
    options = { window: first };
  } else if (first !== undefined && first !== null && typeof first === "object") {
    options = first;
  }
  if (second !== undefined && second !== null && typeof second === "object") {
    if (isDirectWindowOrDocument(second)) {
      options = { ...options, window: second };
    } else {
      options = { ...options, ...second };
    }
  }
  const readerFromOptions =
    options.readBinary ?? options.reader ?? options.binaryReader ?? options.read;
  return { reader: readerFn ?? readerFromOptions ?? FALLBACK_BINARY_READER, options };
}

interface DesiredFace {
  readonly face: FontFaceRecord;
  readonly family: FontFamilyRecord;
  readonly names: readonly string[];
  readonly descriptors: FontFaceDescriptors;
  readonly signature: string;
  readonly sourceSignature: string;
}

interface LoadedEntry {
  readonly faceId: FaceId;
  readonly familyId: FamilyId;
  readonly signature: string;
  readonly sourceSignature: string;
  readonly face: FontFaceRecord;
  readonly family: FontFamilyRecord;
  readonly names: readonly string[];
  readonly descriptors: FontFaceDescriptors;
  readonly generation: number;
  buffer: ArrayBuffer | null;
  readonly facesByDoc: Map<DocumentLike, FontFaceLike[]>;
}

function desiredFaceFor(family: FontFamilyRecord, face: FontFaceRecord): DesiredFace {
  const names = registrationNames(family);
  const descriptors = buildFontFaceDescriptors(face);
  const sourceSig = sourceSignature(face.source);
  const signature = [
    face.faceId,
    sourceSig,
    names.join("\n"),
    descriptors.style,
    descriptors.weight,
    descriptors.stretch,
    descriptors.display
  ].join("|");
  return { face, family, names, descriptors, signature, sourceSignature: sourceSig };
}

function desiredFacesForFamilies(
  families: readonly FontFamilyRecord[]
): Map<FaceId, DesiredFace> {
  const desired = new Map<FaceId, DesiredFace>();
  for (const family of families) {
    const allFaces = family.faces ?? [];
    let candidates: readonly FontFaceRecord[];
    if (family.activeFaces !== undefined && family.activeFaces.length > 0) {
      candidates = family.activeFaces;
    } else {
      const filtered = allFaces.filter(
        (face) => face.shadowedBy === null && face.duplicateOf === null
      );
      candidates = filtered.length > 0 ? filtered : allFaces;
    }
    for (const face of candidates) {
      if (desired.has(face.faceId)) {
        continue;
      }
      desired.set(face.faceId, desiredFaceFor(family, face));
    }
  }
  return desired;
}

export class ActiveFontLoader {
  private readonly reader: BinaryReaderFn;
  private readonly timeoutMs: number;
  private readonly windowsByDoc = new Map<DocumentLike, WindowLike>();
  private readonly loaded = new Map<FaceId, LoadedEntry>();
  private readonly states = new Map<FaceId, FontLoadState>();
  private readonly generations = new Map<FaceId, number>();
  private readonly bufferCache = new Map<string, ArrayBuffer>();
  private readonly pendingReads = new Map<string, Promise<ArrayBuffer>>();
  private lastDesired = new Map<FaceId, DesiredFace>();
  private operationQueue: Array<() => Promise<void>> = [];
  private operationActive = false;
  private disposed = false;

  constructor();
  constructor(reader: BinaryReaderFn, options?: FontLoaderOptions);
  constructor(options: FontLoaderOptions);
  constructor(first?: BinaryReaderFn | FontLoaderOptions, second?: FontLoaderOptions) {
    const parsed = parseLoaderArgs(first, second);
    this.reader = parsed.reader;
    this.timeoutMs = normalizeTimeoutMs(parsed.options.timeoutMs ?? parsed.options.timeout);
    initTrackedWindows(this.windowsByDoc, parsed.options);
  }

  sync(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void>;
  sync(families: readonly FontFamilyRecord[]): Promise<void>;
  sync(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    return this.syncWithArgs(first, second);
  }

  update(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void>;
  update(families: readonly FontFamilyRecord[]): Promise<void>;
  update(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    return this.syncWithArgs(first, second);
  }

  ensureLoaded(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void>;
  ensureLoaded(families: readonly FontFamilyRecord[]): Promise<void>;
  ensureLoaded(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    return this.syncWithArgs(first, second);
  }

  loadActive(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void>;
  loadActive(families: readonly FontFamilyRecord[]): Promise<void>;
  loadActive(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    return this.syncWithArgs(first, second);
  }

  load(settings: PluginSettings, snapshot: LibrarySnapshot): Promise<void>;
  load(families: readonly FontFamilyRecord[]): Promise<void>;
  load(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    return this.syncWithArgs(first, second);
  }

  private syncWithArgs(
    first: PluginSettings | readonly FontFamilyRecord[],
    second?: LibrarySnapshot
  ): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    let families: FontFamilyRecord[];
    if (isFamilyArray(first)) {
      families = [...first];
    } else if (second !== undefined) {
      const ids = requiredFamilyIds(first, second);
      const resolved: FontFamilyRecord[] = [];
      for (const id of ids) {
        const family = snapshotFamilyById(second, id);
        if (family !== undefined) {
          resolved.push(family);
        }
      }
      families = resolved;
    } else {
      families = [];
    }
    return this.enqueue(() => this.syncInternal(families));
  }

  attachWindow(win: WindowOrDocument): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    const doc = trackWindowInput(this.windowsByDoc, win);
    if (doc === null) {
      return Promise.resolve();
    }
    return this.enqueue(() => this.attachInternal());
  }

  detachWindow(winOrDoc: WindowOrDocument): void {
    const doc = resolveDocumentInput(winOrDoc);
    if (doc === null) {
      return;
    }
    this.windowsByDoc.delete(doc);
    for (const entry of this.loaded.values()) {
      const faces = entry.facesByDoc.get(doc);
      if (faces === undefined) {
        continue;
      }
      for (const face of faces) {
        try {
          doc.fonts.delete(face);
        } catch {
          continue;
        }
      }
      entry.facesByDoc.delete(doc);
    }
  }

  getLoadState(faceId: FaceId): FontLoadState {
    return this.states.get(faceId) ?? { kind: "unloaded" };
  }

  getFaceState(faceId: FaceId): FontLoadState {
    return this.getLoadState(faceId);
  }

  getState(faceId: FaceId): FontLoadState {
    return this.getLoadState(faceId);
  }

  get loadedFaceCount(): number {
    return this.loaded.size;
  }

  getLoadedFaceCount(): number {
    return this.loaded.size;
  }

  getLoadedFamilyIds(): ReadonlySet<FamilyId> {
    const ids = new Set<FamilyId>();
    for (const entry of this.loaded.values()) {
      ids.add(entry.familyId);
    }
    return ids;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const faceId of [...this.generations.keys()]) {
      this.bumpGeneration(faceId);
    }
    for (const entry of [...this.loaded.values()]) {
      for (const [doc, faces] of entry.facesByDoc.entries()) {
        for (const face of faces) {
          try {
            doc.fonts.delete(face);
          } catch {
            continue;
          }
        }
      }
      entry.facesByDoc.clear();
      entry.buffer = null;
    }
    this.loaded.clear();
    this.states.clear();
    this.generations.clear();
    this.bufferCache.clear();
    this.pendingReads.clear();
    this.lastDesired = new Map<FaceId, DesiredFace>();
    this.windowsByDoc.clear();
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.operationQueue.push(async () => {
        try {
          await operation();
          resolve();
        } catch (error: unknown) {
          reject(error instanceof Error ? error : new Error(messageOf(error)));
        }
      });
      this.drainOperationQueue();
    });
  }

  private drainOperationQueue(): void {
    if (this.operationActive) {
      return;
    }
    const next = this.operationQueue.shift();
    if (next === undefined) {
      return;
    }
    this.operationActive = true;
    void next().finally(() => {
      this.operationActive = false;
      this.drainOperationQueue();
    });
  }

  private bumpGeneration(faceId: FaceId): number {
    const next = (this.generations.get(faceId) ?? 0) + 1;
    this.generations.set(faceId, next);
    return next;
  }

  private isCurrentEntry(entry: LoadedEntry): boolean {
    return (
      !this.disposed &&
      this.generations.get(entry.faceId) === entry.generation &&
      this.loaded.get(entry.faceId) === entry
    );
  }

  private pruneBufferCache(desiredSourceSignatures: ReadonlySet<string>): void {
    for (const key of [...this.bufferCache.keys()]) {
      if (!desiredSourceSignatures.has(key)) {
        this.bufferCache.delete(key);
      }
    }
  }

  private removeLoadedEntry(entry: LoadedEntry, preserveState: boolean): void {
    this.bumpGeneration(entry.faceId);
    for (const [doc, faces] of entry.facesByDoc.entries()) {
      for (const face of faces) {
        try {
          doc.fonts.delete(face);
        } catch {
          continue;
        }
      }
    }
    entry.facesByDoc.clear();
    entry.buffer = null;
    if (this.loaded.get(entry.faceId) === entry) {
      this.loaded.delete(entry.faceId);
    }
    if (!preserveState) {
      this.states.delete(entry.faceId);
    }
  }

  private getBuffer(source: FontFaceSource): Promise<ArrayBuffer> {
    const signature = sourceSignature(source);
    const cached = this.bufferCache.get(signature);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const pending = this.pendingReads.get(signature);
    if (pending !== undefined) {
      return pending;
    }
    let readPromise: Promise<ArrayBuffer>;
    try {
      readPromise = Promise.resolve(this.reader(source));
    } catch (error: unknown) {
      readPromise = Promise.reject(error instanceof Error ? error : new Error(messageOf(error)));
    }
    this.pendingReads.set(signature, readPromise);
    void readPromise.then(
      (buffer) => {
        this.pendingReads.delete(signature);
        if (!this.disposed) {
          this.bufferCache.set(signature, buffer);
        }
      },
      () => {
        this.pendingReads.delete(signature);
      }
    );
    return readPromise;
  }

  private registerEntryInDoc(
    entry: LoadedEntry,
    doc: DocumentLike,
    win: WindowLike,
    buffer: ArrayBuffer
  ): FontFaceLike[] {
    const existing = entry.facesByDoc.get(doc);
    if (existing !== undefined) {
      return existing;
    }
    const created: FontFaceLike[] = [];
    try {
      for (const name of entry.names) {
        const faceObj = new win.FontFace(name, buffer, entry.descriptors);
        doc.fonts.add(faceObj);
        created.push(faceObj);
      }
    } catch (error: unknown) {
      for (const faceObj of created) {
        try {
          doc.fonts.delete(faceObj);
        } catch {
          continue;
        }
      }
      throw error;
    }
    entry.facesByDoc.set(doc, created);
    return created;
  }

  private trackLoaded(entry: LoadedEntry, faces: readonly FontFaceLike[]): Promise<void> {
    const loadedPromises = faces.map((face) => Promise.resolve(face.loaded));
    const all = Promise.all(loadedPromises);
    return new Promise<void>((resolve) => {
      let settled = false;
      const timer = startTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.isCurrentEntry(entry)) {
          this.states.set(entry.faceId, {
            kind: "error",
            message: `timeout ${this.timeoutMs}ms`
          });
        }
        void all.then(
          () => {
            if (this.isCurrentEntry(entry)) {
              this.states.set(entry.faceId, { kind: "loaded" });
            }
          },
          (error: unknown) => {
            if (this.isCurrentEntry(entry)) {
              this.states.set(entry.faceId, { kind: "error", message: messageOf(error) });
              this.removeLoadedEntry(entry, true);
            }
          }
        );
        resolve();
      }, this.timeoutMs);
      void all.then(
        () => {
          if (settled) {
            return;
          }
          settled = true;
          stopTimeout(timer);
          if (this.isCurrentEntry(entry)) {
            this.states.set(entry.faceId, { kind: "loaded" });
          }
          resolve();
        },
        (error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          stopTimeout(timer);
          if (this.isCurrentEntry(entry)) {
            this.states.set(entry.faceId, { kind: "error", message: messageOf(error) });
            this.removeLoadedEntry(entry, true);
          }
          resolve();
        }
      );
    });
  }

  private async ensureEntryRegistered(entry: LoadedEntry): Promise<void> {
    if (this.disposed || !this.isCurrentEntry(entry)) {
      return;
    }
    const missing: Array<{ doc: DocumentLike; win: WindowLike }> = [];
    for (const [doc, win] of this.windowsByDoc.entries()) {
      if (!entry.facesByDoc.has(doc)) {
        missing.push({ doc, win });
      }
    }
    if (missing.length === 0) {
      return;
    }
    try {
      let buffer = entry.buffer ?? this.bufferCache.get(entry.sourceSignature) ?? null;
      if (buffer === null) {
        buffer = await this.getBuffer(entry.face.source);
        if (this.disposed || !this.isCurrentEntry(entry)) {
          return;
        }
      }
      entry.buffer = buffer;
      this.bufferCache.set(entry.sourceSignature, buffer);
      const hadExistingDocs = entry.facesByDoc.size > 0;
      const newFaces: FontFaceLike[] = [];
      for (const { doc, win } of missing) {
        if (this.windowsByDoc.get(doc) !== win) {
          continue;
        }
        try {
          const faces = this.registerEntryInDoc(entry, doc, win, buffer);
          newFaces.push(...faces);
        } catch (error: unknown) {
          if (!hadExistingDocs) {
            throw error;
          }
        }
      }
      if (newFaces.length > 0) {
        await this.trackLoaded(entry, newFaces);
      }
    } catch (error: unknown) {
      if (this.isCurrentEntry(entry)) {
        this.states.set(entry.faceId, { kind: "error", message: messageOf(error) });
        this.removeLoadedEntry(entry, true);
      }
    }
  }

  private async loadNewEntry(entry: LoadedEntry): Promise<void> {
    try {
      const buffer = await this.getBuffer(entry.face.source);
      if (!this.isCurrentEntry(entry)) {
        return;
      }
      entry.buffer = buffer;
      const allFaces: FontFaceLike[] = [];
      for (const [doc, win] of [...this.windowsByDoc.entries()]) {
        const faces = this.registerEntryInDoc(entry, doc, win, buffer);
        allFaces.push(...faces);
      }
      if (allFaces.length === 0) {
        if (this.isCurrentEntry(entry)) {
          this.states.set(entry.faceId, { kind: "loaded" });
        }
        return;
      }
      await this.trackLoaded(entry, allFaces);
    } catch (error: unknown) {
      if (this.isCurrentEntry(entry)) {
        this.states.set(entry.faceId, { kind: "error", message: messageOf(error) });
        this.removeLoadedEntry(entry, true);
      }
    }
  }

  private async syncInternal(families: readonly FontFamilyRecord[]): Promise<void> {
    if (this.disposed) {
      return;
    }
    ensureDefaultWindow(this.windowsByDoc);
    const desired = desiredFacesForFamilies(families);
    this.lastDesired = desired;
    const desiredSourceSignatures = new Set<string>();
    for (const item of desired.values()) {
      desiredSourceSignatures.add(item.sourceSignature);
    }
    this.pruneBufferCache(desiredSourceSignatures);

    for (const entry of [...this.loaded.values()]) {
      const wanted = desired.get(entry.faceId);
      if (wanted === undefined || wanted.signature !== entry.signature) {
        this.removeLoadedEntry(entry, false);
      }
    }

    const tasks: Array<Promise<void>> = [];
    for (const wanted of desired.values()) {
      const existing = this.loaded.get(wanted.face.faceId);
      if (existing !== undefined && existing.signature === wanted.signature) {
        tasks.push(this.ensureEntryRegistered(existing));
        continue;
      }
      const generation = this.bumpGeneration(wanted.face.faceId);
      const entry: LoadedEntry = {
        faceId: wanted.face.faceId,
        familyId: wanted.family.familyId,
        signature: wanted.signature,
        sourceSignature: wanted.sourceSignature,
        face: wanted.face,
        family: wanted.family,
        names: wanted.names,
        descriptors: wanted.descriptors,
        generation,
        buffer: this.bufferCache.get(wanted.sourceSignature) ?? null,
        facesByDoc: new Map<DocumentLike, FontFaceLike[]>()
      };
      this.loaded.set(entry.faceId, entry);
      this.states.set(entry.faceId, { kind: "loading" });
      tasks.push(this.loadNewEntry(entry));
    }
    await Promise.allSettled(tasks);
    if (!this.disposed) {
      this.pruneBufferCache(desiredSourceSignatures);
    }
  }

  private async attachInternal(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const desired = [...this.lastDesired.values()];
    const tasks: Array<Promise<void>> = [];
    for (const wanted of desired) {
      const existing = this.loaded.get(wanted.face.faceId);
      if (existing !== undefined && existing.signature === wanted.signature) {
        tasks.push(this.ensureEntryRegistered(existing));
        continue;
      }
      const generation = this.bumpGeneration(wanted.face.faceId);
      const entry: LoadedEntry = {
        faceId: wanted.face.faceId,
        familyId: wanted.family.familyId,
        signature: wanted.signature,
        sourceSignature: wanted.sourceSignature,
        face: wanted.face,
        family: wanted.family,
        names: wanted.names,
        descriptors: wanted.descriptors,
        generation,
        buffer: this.bufferCache.get(wanted.sourceSignature) ?? null,
        facesByDoc: new Map<DocumentLike, FontFaceLike[]>()
      };
      this.loaded.set(entry.faceId, entry);
      this.states.set(entry.faceId, { kind: "loading" });
      tasks.push(this.loadNewEntry(entry));
    }
    await Promise.allSettled(tasks);
  }
}

interface PreviewDeferred {
  readonly promise: Promise<PreviewState>;
  readonly settled: boolean;
  resolve(state: PreviewState): void;
}

function createPreviewDeferred(): PreviewDeferred {
  let settled = false;
  let resolvePromise: (state: PreviewState) => void = () => undefined;
  const promise = new Promise<PreviewState>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    get settled(): boolean {
      return settled;
    },
    resolve(state: PreviewState): void {
      if (settled) {
        return;
      }
      settled = true;
      resolvePromise(state);
    }
  };
}

interface PreviewEntry {
  readonly familyId: FamilyId;
  family: FontFamilyRecord;
  face: FontFaceRecord;
  slug: string;
  cssFamily: string;
  signature: string;
  descriptors: FontFaceDescriptors;
  state: PreviewState;
  generation: number;
  buffer: ArrayBuffer | null;
  deferred: PreviewDeferred;
  queuedPriority: "high" | "normal" | null;
  inFlight: boolean;
  readonly facesByDoc: Map<DocumentLike, FontFaceLike[]>;
}

function previewSignatureForFamily(family: FontFamilyRecord): string {
  const face = family.preferredFace;
  const descriptors = buildFontFaceDescriptors(face);
  return [
    family.familyId,
    family.slug,
    face.faceId,
    sourceSignature(face.source),
    descriptors.style,
    descriptors.weight,
    descriptors.stretch
  ].join("|");
}

function previewStatesEqual(left: PreviewState, right: PreviewState): boolean {
  if (left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "ready" && right.kind === "ready") {
    return left.cssFamily === right.cssFamily;
  }
  if (left.kind === "error" && right.kind === "error") {
    return left.message === right.message;
  }
  return true;
}

export class PreviewFontLoader implements PreviewLoaderPort {
  private readonly reader: BinaryReaderFn;
  private readonly timeoutMs: number;
  private readonly windowsByDoc = new Map<DocumentLike, WindowLike>();
  private readonly entries = new Map<FamilyId, PreviewEntry>();
  private readonly listeners = new Set<
    (familyId: FamilyId, state: PreviewState) => void
  >();
  private readonly pins = new Set<FamilyId>();
  private highQueue: PreviewEntry[] = [];
  private normalQueue: PreviewEntry[] = [];
  private activeLoads = 0;
  private disposed = false;

  constructor();
  constructor(reader: BinaryReaderFn, options?: FontLoaderOptions);
  constructor(options: FontLoaderOptions);
  constructor(first?: BinaryReaderFn | FontLoaderOptions, second?: FontLoaderOptions) {
    const parsed = parseLoaderArgs(first, second);
    this.reader = parsed.reader;
    this.timeoutMs = normalizeTimeoutMs(parsed.options.timeoutMs ?? parsed.options.timeout);
    initTrackedWindows(this.windowsByDoc, parsed.options);
  }

  ensurePreview(
    family: FontFamilyRecord,
    priority: "high" | "normal" = "normal"
  ): Promise<PreviewState> {
    if (this.disposed) {
      return Promise.resolve({ kind: "error", message: "disposed" });
    }
    ensureDefaultWindow(this.windowsByDoc);
    const signature = previewSignatureForFamily(family);
    const familyId = family.familyId;
    let entry = this.entries.get(familyId);

    if (entry !== undefined && entry.signature === signature) {
      this.touch(entry);
      if (entry.state.kind === "ready") {
        return Promise.resolve(entry.state);
      }
      if (entry.state.kind === "loading") {
        if (entry.queuedPriority === "normal" && priority === "high") {
          this.enqueuePreview(entry, "high");
          this.pumpQueue();
        }
        return entry.deferred.promise;
      }
    } else if (entry === undefined) {
      entry = {
        familyId,
        family,
        face: family.preferredFace,
        slug: family.slug,
        cssFamily: `__fm-preview-${family.slug}`,
        signature,
        descriptors: buildFontFaceDescriptors(family.preferredFace),
        state: { kind: "idle" },
        generation: 0,
        buffer: null,
        deferred: createPreviewDeferred(),
        queuedPriority: null,
        inFlight: false,
        facesByDoc: new Map<DocumentLike, FontFaceLike[]>()
      };
      this.entries.set(familyId, entry);
    }

    return this.beginPreviewLoad(entry, family, priority);
  }

  getPreviewState(familyId: FamilyId): PreviewState {
    const entry = this.entries.get(familyId);
    if (entry === undefined) {
      return { kind: "idle" };
    }
    this.touch(entry);
    return entry.state;
  }

  getState(familyId: FamilyId): PreviewState {
    return this.getPreviewState(familyId);
  }

  subscribe(
    listener: (familyId: FamilyId, state: PreviewState) => void
  ): () => void {
    if (this.disposed) {
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  pin(familyId: FamilyId | null): void {
    if (this.disposed || familyId === null) {
      return;
    }
    this.pins.add(familyId);
  }

  unpin(familyId: FamilyId | null): void {
    if (this.disposed || familyId === null) {
      return;
    }
    this.pins.delete(familyId);
  }

  reconcile(families: readonly FontFamilyRecord[]): void {
    if (this.disposed) {
      return;
    }
    const byId = new Map<FamilyId, FontFamilyRecord>();
    for (const family of families) {
      if (!byId.has(family.familyId)) {
        byId.set(family.familyId, family);
      }
    }
    for (const entry of [...this.entries.values()]) {
      if (this.pins.has(entry.familyId)) {
        continue;
      }
      const family = byId.get(entry.familyId);
      if (family === undefined) {
        this.evictPreviewEntry(entry);
        continue;
      }
      if (previewSignatureForFamily(family) !== entry.signature) {
        this.evictPreviewEntry(entry);
      }
    }
  }

  async attachWindow(win: WindowOrDocument): Promise<void> {
    if (this.disposed) {
      return;
    }
    const doc = trackWindowInput(this.windowsByDoc, win);
    if (doc === null) {
      return;
    }
    const windowForDoc = this.windowsByDoc.get(doc);
    if (windowForDoc === undefined) {
      return;
    }
    const tasks: Array<Promise<void>> = [];
    for (const entry of [...this.entries.values()]) {
      if (entry.buffer === null || entry.facesByDoc.has(doc)) {
        continue;
      }
      const wasReady = entry.state.kind === "ready";
      let faces: FontFaceLike[];
      try {
        faces = this.registerPreviewInDoc(entry, doc, windowForDoc, entry.buffer);
      } catch (error: unknown) {
        if (this.isCurrentPreview(entry, entry.generation)) {
          this.setPreviewState(entry, { kind: "error", message: messageOf(error) });
        }
        continue;
      }
      if (wasReady) {
        tasks.push(this.trackPreviewLoaded(entry, entry.generation, faces));
      }
    }
    await Promise.allSettled(tasks);
  }

  detachWindow(winOrDoc: WindowOrDocument): void {
    const doc = resolveDocumentInput(winOrDoc);
    if (doc === null) {
      return;
    }
    this.windowsByDoc.delete(doc);
    for (const entry of this.entries.values()) {
      const faces = entry.facesByDoc.get(doc);
      if (faces === undefined) {
        continue;
      }
      for (const face of faces) {
        try {
          doc.fonts.delete(face);
        } catch {
          continue;
        }
      }
      entry.facesByDoc.delete(doc);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    // Pending ensurePreview promises resolve to { kind: "error", message: "disposed" }.
    this.disposed = true;
    this.listeners.clear();
    this.pins.clear();
    this.highQueue = [];
    this.normalQueue = [];
    const snapshot = [...this.entries.values()];
    this.entries.clear();
    for (const entry of snapshot) {
      entry.generation += 1;
      entry.queuedPriority = null;
      this.deletePreviewFaces(entry);
      entry.buffer = null;
      entry.state = { kind: "error", message: "disposed" };
      entry.deferred.resolve({ kind: "error", message: "disposed" });
    }
    this.windowsByDoc.clear();
    this.activeLoads = 0;
  }

  private touch(entry: PreviewEntry): void {
    if (this.entries.get(entry.familyId) !== entry) {
      return;
    }
    this.entries.delete(entry.familyId);
    this.entries.set(entry.familyId, entry);
  }

  private setPreviewState(entry: PreviewEntry, state: PreviewState): void {
    if (previewStatesEqual(entry.state, state)) {
      return;
    }
    entry.state = state;
    for (const listener of [...this.listeners]) {
      try {
        listener(entry.familyId, state);
      } catch {
        continue;
      }
    }
  }

  private isCurrentPreview(entry: PreviewEntry, generation: number): boolean {
    return (
      !this.disposed &&
      entry.generation === generation &&
      this.entries.get(entry.familyId) === entry
    );
  }

  private removeFromQueues(entry: PreviewEntry): void {
    this.highQueue = this.highQueue.filter((candidate) => candidate !== entry);
    this.normalQueue = this.normalQueue.filter((candidate) => candidate !== entry);
    entry.queuedPriority = null;
  }

  private enqueuePreview(entry: PreviewEntry, priority: "high" | "normal"): void {
    this.removeFromQueues(entry);
    if (priority === "high") {
      this.highQueue.push(entry);
    } else {
      this.normalQueue.push(entry);
    }
    entry.queuedPriority = priority;
  }

  private pumpQueue(): void {
    if (this.disposed) {
      return;
    }
    while (this.activeLoads < MAX_CONCURRENT_PREVIEW_LOADS) {
      const next = this.highQueue.shift() ?? this.normalQueue.shift();
      if (next === undefined) {
        break;
      }
      next.queuedPriority = null;
      next.inFlight = true;
      this.activeLoads += 1;
      void this.runPreviewLoad(next);
    }
  }

  private deletePreviewFaces(entry: PreviewEntry): void {
    for (const [doc, faces] of entry.facesByDoc.entries()) {
      for (const face of faces) {
        try {
          doc.fonts.delete(face);
        } catch {
          continue;
        }
      }
    }
    entry.facesByDoc.clear();
  }

  private evictPreviewEntry(entry: PreviewEntry): void {
    entry.generation += 1;
    this.removeFromQueues(entry);
    this.deletePreviewFaces(entry);
    entry.buffer = null;
    if (this.entries.get(entry.familyId) === entry) {
      this.entries.delete(entry.familyId);
    }
    entry.deferred.resolve({ kind: "idle" });
    this.setPreviewState(entry, { kind: "idle" });
  }

  private enforcePreviewCap(excludeFamilyId: FamilyId | undefined): void {
    while (this.entries.size > MAX_PREVIEW_FAMILIES) {
      let candidate: PreviewEntry | undefined;
      for (const entry of this.entries.values()) {
        if (entry.familyId === excludeFamilyId) {
          continue;
        }
        if (this.pins.has(entry.familyId)) {
          continue;
        }
        candidate = entry;
        break;
      }
      if (candidate === undefined) {
        break;
      }
      this.evictPreviewEntry(candidate);
    }
  }

  private beginPreviewLoad(
    entry: PreviewEntry,
    family: FontFamilyRecord,
    priority: "high" | "normal"
  ): Promise<PreviewState> {
    const previousDeferred = entry.deferred;
    entry.family = family;
    entry.face = family.preferredFace;
    entry.slug = family.slug;
    entry.cssFamily = `__fm-preview-${family.slug}`;
    entry.signature = previewSignatureForFamily(family);
    entry.descriptors = buildFontFaceDescriptors(family.preferredFace);
    entry.generation += 1;
    this.deletePreviewFaces(entry);
    entry.buffer = null;
    entry.deferred = createPreviewDeferred();
    previousDeferred.resolve({ kind: "idle" });
    this.setPreviewState(entry, { kind: "loading" });
    this.touch(entry);
    this.enforcePreviewCap(entry.familyId);
    this.enqueuePreview(entry, priority);
    this.pumpQueue();
    return entry.deferred.promise;
  }

  private registerPreviewInDoc(
    entry: PreviewEntry,
    doc: DocumentLike,
    win: WindowLike,
    buffer: ArrayBuffer
  ): FontFaceLike[] {
    const existing = entry.facesByDoc.get(doc);
    if (existing !== undefined) {
      return existing;
    }
    const faceObj = new win.FontFace(entry.cssFamily, buffer, entry.descriptors);
    try {
      doc.fonts.add(faceObj);
    } catch (error: unknown) {
      try {
        doc.fonts.delete(faceObj);
      } catch {
        // The face was never added; the original error is reported below.
      }
      throw error;
    }
    const faces = [faceObj];
    entry.facesByDoc.set(doc, faces);
    return faces;
  }

  private trackPreviewLoaded(
    entry: PreviewEntry,
    generation: number,
    faces: readonly FontFaceLike[]
  ): Promise<void> {
    const loadedPromises = faces.map((face) => Promise.resolve(face.loaded));
    const all = Promise.all(loadedPromises);
    return new Promise<void>((resolve) => {
      let settled = false;
      const timer = startTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        if (this.isCurrentPreview(entry, generation)) {
          this.setPreviewState(entry, {
            kind: "error",
            message: `timeout ${this.timeoutMs}ms`
          });
        }
        void all.then(
          () => {
            if (this.isCurrentPreview(entry, generation)) {
              this.setPreviewState(entry, { kind: "ready", cssFamily: entry.cssFamily });
            }
          },
          (error: unknown) => {
            if (this.isCurrentPreview(entry, generation)) {
              entry.buffer = null;
              this.deletePreviewFaces(entry);
              this.setPreviewState(entry, { kind: "error", message: messageOf(error) });
            }
          }
        );
        resolve();
      }, this.timeoutMs);
      void all.then(
        () => {
          if (settled) {
            return;
          }
          settled = true;
          stopTimeout(timer);
          if (this.isCurrentPreview(entry, generation)) {
            this.setPreviewState(entry, { kind: "ready", cssFamily: entry.cssFamily });
          }
          resolve();
        },
        (error: unknown) => {
          if (settled) {
            return;
          }
          settled = true;
          stopTimeout(timer);
          if (this.isCurrentPreview(entry, generation)) {
            entry.buffer = null;
            this.deletePreviewFaces(entry);
            this.setPreviewState(entry, { kind: "error", message: messageOf(error) });
          }
          resolve();
        }
      );
    });
  }

  private async runPreviewLoad(entry: PreviewEntry): Promise<void> {
    const generation = entry.generation;
    try {
      let buffer: ArrayBuffer;
      try {
        buffer = await this.reader(entry.face.source);
      } catch (error: unknown) {
        if (this.isCurrentPreview(entry, generation)) {
          entry.buffer = null;
          const state: PreviewState = { kind: "error", message: messageOf(error) };
          this.setPreviewState(entry, state);
          entry.deferred.resolve(state);
        }
        return;
      }
      if (!this.isCurrentPreview(entry, generation)) {
        return;
      }
      entry.buffer = buffer;
      const registered: Array<{ doc: DocumentLike; faces: FontFaceLike[] }> = [];
      try {
        for (const [doc, win] of [...this.windowsByDoc.entries()]) {
          const faces = this.registerPreviewInDoc(entry, doc, win, buffer);
          registered.push({ doc, faces });
        }
      } catch (error: unknown) {
        this.deletePreviewFaces(entry);
        if (this.isCurrentPreview(entry, generation)) {
          entry.buffer = null;
          const state: PreviewState = { kind: "error", message: messageOf(error) };
          this.setPreviewState(entry, state);
          entry.deferred.resolve(state);
        }
        return;
      }
      if (registered.length === 0) {
        if (this.isCurrentPreview(entry, generation)) {
          const state: PreviewState = { kind: "ready", cssFamily: entry.cssFamily };
          this.setPreviewState(entry, state);
          entry.deferred.resolve(state);
        }
        return;
      }
      const allFaces: FontFaceLike[] = [];
      for (const item of registered) {
        allFaces.push(...item.faces);
      }
      await this.trackPreviewLoaded(entry, generation, allFaces);
      if (!this.isCurrentPreview(entry, generation)) {
        for (const item of registered) {
          for (const face of item.faces) {
            try {
              item.doc.fonts.delete(face);
            } catch {
              continue;
            }
          }
        }
        return;
      }
      entry.deferred.resolve(entry.state);
    } finally {
      entry.inFlight = false;
      this.activeLoads = Math.max(0, this.activeLoads - 1);
      if (!this.disposed) {
        this.pumpQueue();
      }
    }
  }
}
