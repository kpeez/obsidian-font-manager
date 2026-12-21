import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSyntheticSfnt } from "./helpers/font-fixtures";
import type { LibrarySnapshot, VaultPath, AbsolutePath } from "../src/types";
import {
  FontScanner,
  type ScannerHostPort,
  type ScannerTFile,
  type ScannerTFolder,
  type ScanProgress
} from "../src/fonts/scanner";

const desktopState = vi.hoisted(() => ({
  entries: new Map<string, { bytes: Uint8Array; mtime: number; isDirectory: boolean }>()
}));

vi.mock("obsidian", () => ({
  Platform: { isDesktopApp: false },
  normalizePath: (path: string): string =>
    path.replace(/\\/g, "/").replace(/\/{2,}/g, "/")
}));

vi.mock("../src/fonts/node-gate", () => {
  const entries = desktopState.entries;
  const parentOf = (path: string): string => {
    const index = path.lastIndexOf("/");
    return index <= 0 ? "/" : path.slice(0, index);
  };
  const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
  const fakeFsPromises = {
    async readdir(path: string): Promise<string[]> {
      const entry = entries.get(path);
      if (entry === undefined || !entry.isDirectory) {
        throw new Error(`ENOENT: ${path}`);
      }
      const names: string[] = [];
      for (const key of entries.keys()) {
        if (parentOf(key) === path) {
          names.push(nameOf(key));
        }
      }
      return names;
    },
    async stat(path: string) {
      const entry = entries.get(path);
      if (entry === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return {
        size: entry.bytes.byteLength,
        mtimeMs: entry.mtime,
        isDirectory: (): boolean => entry.isDirectory
      };
    },
    async open(path: string) {
      const entry = entries.get(path);
      if (entry === undefined || entry.isDirectory) {
        throw new Error(`ENOENT: ${path}`);
      }
      const bytes = entry.bytes;
      return {
        async read(
          buf: Uint8Array,
          offset: number,
          length: number,
          position: number
        ): Promise<{ bytesRead: number }> {
          const slice = bytes.subarray(position, position + length);
          buf.set(slice, offset);
          return { bytesRead: slice.byteLength };
        },
        async close(): Promise<void> {
          // Nothing to release in the fake.
        }
      };
    },
    async readFile(path: string): Promise<Uint8Array> {
      const entry = entries.get(path);
      if (entry === undefined || entry.isDirectory) {
        throw new Error(`ENOENT: ${path}`);
      }
      return new Uint8Array(entry.bytes);
    },
    async writeFile(path: string, data: Uint8Array): Promise<void> {
      entries.set(path, { bytes: new Uint8Array(data), mtime: 7777, isDirectory: false });
    }
  };
  return {
    isDesktopApp: (): boolean => false,
    loadFsPromises: () => fakeFsPromises,
    loadFs: () => ({
      watch: (): { close: () => void } => ({
        close: (): void => {
          // Nothing to release in the fake.
        }
      })
    }),
    loadZlib: () => null,
    loadOs: () => ({ homedir: (): string => "/home/test" }),
    expandHome: (path: string): string =>
      path === "~" ? "/home/test" : path.startsWith("~/") ? `/home/test${path.slice(1)}` : path
  };
});

const CONFIG_DIR = ".obsidian";
const MANIFEST_DIR = ".obsidian/plugins/font-manager";
const CACHE_PATH = `${MANIFEST_DIR}/font-cache.json`;

interface FakeEntry {
  bytes: Uint8Array;
  mtime: number;
  isDir: boolean;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Missing ${label}`);
  }
  return value;
}

class FakeAdapter {
  readonly entries = new Map<string, FakeEntry>();
  readonly readDelays = new Map<string, number>();

  seedFile(path: string, bytes: Uint8Array, mtime = 1000): void {
    this.ensureParents(path);
    this.entries.set(path, { bytes: new Uint8Array(bytes), mtime, isDir: false });
  }

  seedDir(path: string): void {
    this.ensureParents(path);
    if (!this.entries.has(path)) {
      this.entries.set(path, { bytes: new Uint8Array(0), mtime: 1000, isDir: true });
    }
  }

  private ensureParents(path: string): void {
    const parts = path.split("/").filter((part) => part.length > 0);
    let current = path.startsWith("/") ? "" : "";
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = must(parts[i], "path segment");
      current = current.length === 0 ? part : `${current}/${part}`;
      if (!this.entries.has(current)) {
        this.entries.set(current, { bytes: new Uint8Array(0), mtime: 1000, isDir: true });
      }
    }
  }

  remove(path: string): void {
    this.entries.delete(path);
  }

  bytesOf(path: string): Uint8Array {
    const entry = must(this.entries.get(path), `file ${path}`);
    return entry.bytes;
  }

  async list(path: string): Promise<{ files: string[]; folders: string[] }> {
    const entry = this.entries.get(path);
    if (entry === undefined || !entry.isDir) {
      throw new Error(`ENOENT: ${path}`);
    }
    const files: string[] = [];
    const folders: string[] = [];
    for (const [candidate, candidateEntry] of this.entries) {
      const slash = candidate.lastIndexOf("/");
      const parent = slash < 0 ? "" : candidate.slice(0, slash);
      if (parent !== path) {
        continue;
      }
      if (candidateEntry.isDir) {
        folders.push(candidate);
      } else {
        files.push(candidate);
      }
    }
    return { files: files.sort(), folders: folders.sort() };
  }

  async stat(
    path: string
  ): Promise<{ size: number; mtime: number; type?: string } | null> {
    const entry = this.entries.get(path);
    if (entry === undefined) {
      return null;
    }
    return {
      size: entry.bytes.byteLength,
      mtime: entry.mtime,
      type: entry.isDir ? "folder" : "file"
    };
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const delay = this.readDelays.get(path);
    if (delay !== undefined) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }
    const entry = this.entries.get(path);
    if (entry === undefined || entry.isDir) {
      throw new Error(`ENOENT: ${path}`);
    }
    return toArrayBuffer(entry.bytes);
  }

  async read(path: string): Promise<string> {
    const entry = this.entries.get(path);
    if (entry === undefined || entry.isDir) {
      throw new Error(`ENOENT: ${path}`);
    }
    return new TextDecoder().decode(entry.bytes);
  }

  async write(path: string, data: string): Promise<void> {
    this.ensureParents(path);
    this.entries.set(path, {
      bytes: new TextEncoder().encode(data),
      mtime: 5000,
      isDir: false
    });
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.ensureParents(path);
    this.entries.set(path, { bytes: new Uint8Array(data), mtime: 6000, isDir: false });
  }

  async mkdir(path: string): Promise<void> {
    this.seedDir(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.entries.has(path);
  }
}

interface Harness {
  scanner: FontScanner;
  adapter: FakeAdapter;
  warnings: string[];
  registeredEvents: () => string[];
  offCalls: () => number;
  fireVaultEvent: (name: string) => void;
}

function buildIndexedEntry(
  adapter: FakeAdapter,
  targetPath: string
): ScannerTFile | ScannerTFolder | null {
  if (targetPath === CONFIG_DIR || targetPath.startsWith(`${CONFIG_DIR}/`)) {
    return null;
  }
  const entry = adapter.entries.get(targetPath);
  if (entry === undefined) {
    return null;
  }
  if (!entry.isDir) {
    return {
      path: targetPath,
      extension: targetPath.slice(targetPath.lastIndexOf(".") + 1).toLowerCase(),
      stat: { size: entry.bytes.byteLength, mtime: entry.mtime }
    };
  }
  const children: Array<ScannerTFile | ScannerTFolder> = [];
  for (const candidate of [...adapter.entries.keys()].sort()) {
    const slash = candidate.lastIndexOf("/");
    const parent = slash < 0 ? "" : candidate.slice(0, slash);
    if (parent !== targetPath) {
      continue;
    }
    const child = buildIndexedEntry(adapter, candidate);
    if (child !== null) {
      children.push(child);
    }
  }
  return { path: targetPath, children };
}

function makeHarness(options?: { isDesktop?: boolean }): Harness {
  const adapter = new FakeAdapter();
  const warnings: string[] = [];
  const handlers = new Map<string, Array<() => void>>();
  let offCount = 0;
  const vault = {
    configDir: CONFIG_DIR,
    getAbstractFileByPath: (path: string): ScannerTFile | ScannerTFolder | null =>
      buildIndexedEntry(adapter, path),
    adapter,
    on: (name: string, cb: () => void): { off: () => void } => {
      const list = handlers.get(name) ?? [];
      list.push(cb);
      handlers.set(name, list);
      return {
        off: (): void => {
          offCount += 1;
        }
      };
    }
  };
  const host: ScannerHostPort = {
    app: { vault },
    manifestDir: MANIFEST_DIR,
    isDesktop: options?.isDesktop ?? false,
    onWarning: (message: string): void => {
      warnings.push(message);
    }
  };
  return {
    scanner: new FontScanner(host),
    adapter,
    warnings,
    registeredEvents: (): string[] => [...handlers.keys()],
    offCalls: (): number => offCount,
    fireVaultEvent: (name: string): void => {
      for (const cb of handlers.get(name) ?? []) {
        cb();
      }
    }
  };
}

function seedDesktopDir(path: string): void {
  desktopState.entries.set(path, { bytes: new Uint8Array(0), mtime: 1000, isDirectory: true });
}

function seedDesktopFile(path: string, bytes: Uint8Array, mtime = 1000): void {
  const parts = path.split("/").filter((part) => part.length > 0);
  let current = "";
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = `${current}/${must(parts[i], "path segment")}`;
    seedDesktopDir(current);
  }
  desktopState.entries.set(path, { bytes: new Uint8Array(bytes), mtime, isDirectory: false });
}

function fakeFile(name: string, bytes: Uint8Array): File {
  return {
    name,
    arrayBuffer: async (): Promise<ArrayBuffer> => toArrayBuffer(bytes)
  } as unknown as File;
}

function familyNames(snapshot: LibrarySnapshot): string[] {
  return snapshot.families.map((family) => family.displayName);
}

function faceSources(snapshot: LibrarySnapshot): string[] {
  return snapshot.families.flatMap((family) =>
    family.faces.map((face) => face.metadataSource)
  );
}

async function readCacheEntries(adapter: FakeAdapter): Promise<Record<string, unknown>> {
  const text = await adapter.read(CACHE_PATH);
  const parsed = JSON.parse(text) as { entries?: Record<string, unknown> };
  return parsed.entries ?? {};
}

const geistSerifBytes = (): Uint8Array =>
  buildSyntheticSfnt({ familyName: "Geist Serif", subfamilyName: "Regular" });
const ibmPlexBytes = (): Uint8Array =>
  buildSyntheticSfnt({ familyName: "IBM Plex Sans", flavor: "otf" });
const dmSansBytes = (): Uint8Array =>
  buildSyntheticSfnt({ familyName: "DM Sans", typographicFamily: "DM Sans" });

beforeEach(() => {
  desktopState.entries.clear();
});

describe("FontScanner vault scan", () => {
  it("lists nested vault fonts with filename families in phase 1 and binary families in phase 2", async () => {
    const { scanner, adapter } = makeHarness();
    adapter.seedFile("fonts/GeistSerif-Regular.ttf", geistSerifBytes());
    adapter.seedFile("fonts/sub/IBMPlexSans-Regular.otf", ibmPlexBytes());
    adapter.seedFile(
      "other/IgnoredFamily-Regular.ttf",
      buildSyntheticSfnt({ familyName: "Ignored Family" })
    );
    adapter.seedFile("fonts/readme.txt", new TextEncoder().encode("not a font"));

    const snapshots: LibrarySnapshot[] = [];
    const progress: ScanProgress[] = [];
    const result = await scanner.scan(
      "fonts",
      {},
      (entry) => {
        progress.push(entry);
      },
      (snapshot) => {
        snapshots.push(snapshot);
      }
    );
    scanner.dispose();

    expect(familyNames(result)).toEqual(
      expect.arrayContaining(["Geist Serif", "IBM Plex Sans"])
    );
    expect(familyNames(result)).not.toContain("Ignored Family");
    expect(result.families).toHaveLength(2);

    const phaseOne = must(snapshots[0], "phase 1 snapshot");
    expect(familyNames(phaseOne)).toEqual(
      expect.arrayContaining(["Geist Serif", "IBM Plex Sans"])
    );
    expect(faceSources(phaseOne)).toEqual(["filename", "filename"]);
    expect(faceSources(result)).toEqual(["binary", "binary"]);
    expect(snapshots.length).toBeGreaterThanOrEqual(2);
    expect(progress).toContainEqual(
      expect.objectContaining({ phase: "cache", completed: 2, total: 2 })
    );
    expect(result.diagnostics.cacheStatus).toBe("cold");
  });

  it("includes config-dir fonts that the vault index does not list", async () => {
    const { scanner, adapter } = makeHarness();
    adapter.seedFile(`${CONFIG_DIR}/fonts/DMSans-Regular.ttf`, dmSansBytes());

    const result = await scanner.scan("fonts");
    scanner.dispose();

    expect(familyNames(result)).toEqual(["DM Sans"]);
    expect(faceSources(result)).toEqual(["binary"]);
  });

  it("queries only the configured folder via getAbstractFileByPath without whole-vault enumeration", async () => {
    const adapter = new FakeAdapter();
    adapter.seedFile("custom-fonts/GeistSerif-Regular.ttf", geistSerifBytes());
    adapter.seedFile("other/IgnoredFamily-Regular.ttf", ibmPlexBytes());

    const queriedPaths: string[] = [];
    const scanner = new FontScanner({
      app: {
        vault: {
          configDir: CONFIG_DIR,
          getAbstractFileByPath: (path: string): ScannerTFile | ScannerTFolder | null => {
            queriedPaths.push(path);
            return buildIndexedEntry(adapter, path);
          },
          adapter
        }
      },
      manifestDir: MANIFEST_DIR,
      isDesktop: false
    });

    const result = await scanner.scan("custom-fonts");
    scanner.dispose();

    expect(queriedPaths).toEqual(["custom-fonts"]);
    expect(familyNames(result)).toEqual(["Geist Serif"]);
  });

  it("checks path existence via getAbstractFileByPath when adapter checks fail", async () => {
    const adapter = new FakeAdapter();
    const original = geistSerifBytes();
    const replacement = dmSansBytes();
    adapter.seedFile("fonts/Geist.ttf", original);

    const queriedPaths: string[] = [];
    const scanner = new FontScanner({
      app: {
        vault: {
          configDir: CONFIG_DIR,
          getAbstractFileByPath: (path: string): ScannerTFile | ScannerTFolder | null => {
            queriedPaths.push(path);
            return buildIndexedEntry(adapter, path);
          },
          adapter: {
            list: (path) => adapter.list(path),
            stat: () => Promise.reject(new Error("stat unavailable")),
            readBinary: (path) => adapter.readBinary(path),
            writeBinary: (path, data) => adapter.writeBinary(path, data),
            mkdir: (path) => adapter.mkdir(path)
          }
        }
      },
      manifestDir: MANIFEST_DIR,
      isDesktop: false
    });

    const result = await scanner.importFiles("fonts", [fakeFile("Geist.ttf", replacement)]);
    scanner.dispose();

    expect(result.imported).toEqual(["fonts/Geist (1).ttf"]);
    expect(queriedPaths).toContain("fonts/Geist.ttf");
    expect(queriedPaths).toContain("fonts/Geist (1).ttf");
  });
});

describe("FontScanner cache", () => {
  it("serves phase 1 from cache after a restart and reparses when mtime changes", async () => {
    const first = makeHarness();
    const path = "fonts/GeistSerif-Regular.ttf";
    first.adapter.seedFile(path, geistSerifBytes(), 1000);
    await first.scanner.scan("fonts");
    await first.scanner.flushCache();
    first.scanner.dispose();

    const entries = await readCacheEntries(first.adapter);
    expect(Object.keys(entries)).toContain(`vault:${path}`);

    // Corrupt the bytes but keep size and mtime: the cache must still win.
    const garbage = new Uint8Array(geistSerifBytes().byteLength).fill(0xab);
    first.adapter.seedFile(path, garbage, 1000);

    // A fresh scanner over the same vault (adapter) must serve phase 1
    // from the cache file written above.
    const restarted = new FontScanner({
      app: { vault: makeRestartVault(first.adapter) },
      manifestDir: MANIFEST_DIR,
      isDesktop: false
    });
    const snapshots: LibrarySnapshot[] = [];
    const cachedResult = await restarted.scan("fonts", {}, undefined, (snapshot) => {
      snapshots.push(snapshot);
    });
    const phaseOne = must(snapshots[0], "cached phase 1 snapshot");
    expect(faceSources(phaseOne)).toEqual(["binary"]);
    expect(must(phaseOne.families[0], "cached family").faces[0]?.raw.nameId1).toBe(
      "Geist Serif"
    );
    expect(familyNames(cachedResult)).toContain("Geist Serif");
    restarted.dispose();

    // Change mtime only: the corrupt bytes must now go through the parser,
    // fail, and fall back to the filename guess without throwing.
    first.adapter.seedFile(path, garbage, 2000);
    const reparsed = await new FontScanner({
      app: { vault: makeRestartVault(first.adapter) },
      manifestDir: MANIFEST_DIR,
      isDesktop: false
    }).scan("fonts");
    expect(familyNames(reparsed)).toContain("Geist Serif");
    expect(faceSources(reparsed)).toEqual(["filename"]);
  });

  it("evicts deleted files from the library and the cache file", async () => {
    const { scanner, adapter } = makeHarness();
    const path = "fonts/GeistSerif-Regular.ttf";
    adapter.seedFile(path, geistSerifBytes());
    await scanner.scan("fonts");
    await scanner.flushCache();

    adapter.remove(path);
    const result = await scanner.scan("fonts");
    await scanner.flushCache();
    scanner.dispose();

    expect(familyNames(result)).not.toContain("Geist Serif");
    expect(result.families).toHaveLength(0);
    const entries = await readCacheEntries(adapter);
    expect(Object.keys(entries)).not.toContain(`vault:${path}`);
  });

  it("discards phase 2 work from a disposed scan and caches nothing for it", async () => {
    const { scanner, adapter } = makeHarness();
    const path = "fonts/GeistSerif-Regular.ttf";
    adapter.seedFile(path, geistSerifBytes());
    adapter.readDelays.set(path, 50);

    const snapshots: LibrarySnapshot[] = [];
    const pending = scanner.scan("fonts", {}, undefined, (snapshot) => {
      snapshots.push(snapshot);
    });
    scanner.dispose();
    const result = await pending;

    expect(familyNames(result)).toContain("Geist Serif");
    expect(faceSources(result)).toEqual(["filename"]);
    expect(snapshots).toHaveLength(1);

    const cacheEntry = adapter.entries.get(CACHE_PATH);
    if (cacheEntry !== undefined) {
      const entries = await readCacheEntries(adapter);
      expect(Object.keys(entries)).not.toContain(`vault:${path}`);
    }
  });
});

function makeRestartVault(adapter: FakeAdapter) {
  return {
    configDir: CONFIG_DIR,
    getAbstractFileByPath: (path: string): ScannerTFile | ScannerTFolder | null =>
      buildIndexedEntry(adapter, path),
    adapter
  };
}

describe("FontScanner import", () => {
  it("suffixes collisions, skips unsupported files, and creates subfolders", async () => {
    const { scanner, adapter } = makeHarness();
    const original = geistSerifBytes();
    const replacement = buildSyntheticSfnt({ familyName: "Other Family" });
    const nested = dmSansBytes();
    adapter.seedFile("fonts/Geist.ttf", original);

    const result = await scanner.importFiles("fonts", [
      fakeFile("Geist.ttf", replacement),
      fakeFile("NewFont.otf", nested),
      fakeFile("evil.exe", replacement)
    ]);
    expect(result.imported).toEqual(["fonts/Geist (1).ttf", "fonts/NewFont.otf"]);
    expect(result.skippedUnsupported).toEqual(["evil.exe"]);
    expect(result.skippedExisting).toEqual([]);
    expect(result.failed).toEqual([]);
    expect([...adapter.bytesOf("fonts/Geist.ttf")]).toEqual([...original]);
    expect([...adapter.bytesOf("fonts/Geist (1).ttf")]).toEqual([...replacement]);

    const subfolder = await scanner.importFiles("fonts/imported", [
      fakeFile("Another.ttf", original)
    ]);
    expect(subfolder.imported).toEqual(["fonts/imported/Another.ttf"]);
    const dirStat = await adapter.stat("fonts/imported");
    expect(dirStat?.type).toBe("folder");
    scanner.dispose();
  });

  it("reads vault face bytes back and reports folder existence", async () => {
    const { scanner, adapter } = makeHarness();
    const bytes = geistSerifBytes();
    adapter.seedFile("fonts/GeistSerif-Regular.ttf", bytes, 1000);

    const roundTrip = await scanner.readFaceBinary({
      kind: "vault",
      path: "fonts/GeistSerif-Regular.ttf" as VaultPath,
      size: bytes.byteLength,
      mtime: 1000
    });
    expect([...new Uint8Array(roundTrip)]).toEqual([...bytes]);

    expect(await scanner.openFolder("fonts")).toBe(true);
    expect(await scanner.openFolder("missing-folder")).toBe(false);
    expect(await scanner.openFolder("")).toBe(true);
    scanner.dispose();
  });
});

describe("FontScanner desktop folders", () => {
  it("scans absolute folders, expands ~, and caches under the absolute key", async () => {
    const { scanner, adapter } = makeHarness({ isDesktop: true });
    seedDesktopFile("/home/test/fonts/GeistSerif-Regular.ttf", geistSerifBytes());
    seedDesktopFile("/home/test/fonts/sub/DMSans-Regular.ttf", dmSansBytes());

    const result = await scanner.scan("/home/test/fonts");
    expect(familyNames(result)).toEqual(
      expect.arrayContaining(["Geist Serif", "DM Sans"])
    );
    expect(faceSources(result)).toEqual(["binary", "binary"]);

    await scanner.flushCache();
    const entries = await readCacheEntries(adapter);
    expect(Object.keys(entries)).toContain(
      "absolute:/home/test/fonts/GeistSerif-Regular.ttf"
    );

    const tildeResult = await scanner.scan("~/fonts");
    expect(familyNames(tildeResult)).toEqual(
      expect.arrayContaining(["Geist Serif", "DM Sans"])
    );

    expect(await scanner.openFolder("/home/test/fonts")).toBe(true);
    expect(await scanner.openFolder("/home/test/nope")).toBe(false);

    const bytes = await scanner.readFaceBinary({
      kind: "absolute",
      path: "/home/test/fonts/GeistSerif-Regular.ttf" as AbsolutePath,
      size: geistSerifBytes().byteLength,
      mtime: 1000
    });
    expect([...new Uint8Array(bytes)]).toEqual([...geistSerifBytes()]);
    scanner.dispose();
  });

  it("treats an absolute folder as empty on a non-desktop host", async () => {
    const { scanner } = makeHarness({ isDesktop: false });
    seedDesktopFile("/home/test/fonts/GeistSerif-Regular.ttf", geistSerifBytes());

    const result = await scanner.scan("/home/test/fonts");
    scanner.dispose();

    expect(result.families).toHaveLength(0);
  });
});

describe("FontScanner watching", () => {
  it("registers vault watchers and dispose removes them", () => {
    const harness = makeHarness();
    harness.scanner.startWatching("fonts", {}, () => {
      // No update expected in this test.
    });
    expect(harness.registeredEvents().sort()).toEqual([
      "create",
      "delete",
      "modify",
      "rename"
    ]);
    harness.scanner.dispose();
    expect(harness.offCalls()).toBe(4);
  });

  it("does not register vault watchers when watching an absolute desktop folder", () => {
    const harness = makeHarness({ isDesktop: true });
    harness.scanner.startWatching("/home/test/fonts", {}, () => {
      // No update expected in this test.
    });
    expect(harness.registeredEvents()).toEqual([]);
    harness.scanner.dispose();
  });
});
