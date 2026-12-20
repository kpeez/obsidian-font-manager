import { Platform } from "obsidian";

export interface FileHandleLike {
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

export interface FsPromisesLike {
  readdir(p: string): Promise<string[]>;
  stat(p: string): Promise<{ size: number; mtimeMs: number; isDirectory(): boolean }>;
  open(p: string, flags: string): Promise<FileHandleLike>;
  readFile(p: string): Promise<Uint8Array>;
  writeFile(p: string, data: Uint8Array): Promise<void>;
}

export interface FsLike {
  watch(p: string, opts: { recursive?: boolean }, listener: (e: string, f: string | null) => void): { close(): void };
}

export interface ZlibLike {
  inflateSync(d: Uint8Array): Uint8Array;
  brotliDecompressSync(d: Uint8Array): Uint8Array;
}

export interface OsLike {
  homedir(): string;
}

export function isDesktopApp(): boolean {
  try {
    return Platform.isDesktopApp === true;
  } catch {
    return false;
  }
}

const moduleCache = new Map<string, unknown>();

function rawRequire(name: string): unknown {
  const cached = moduleCache.get(name);
  if (cached !== undefined) {
    return cached;
  }
  if (!isDesktopApp()) {
    return null;
  }
  try {
    const req: unknown =
      typeof window !== "undefined" && "require" in window
        ? (window as { require?: unknown }).require
        : typeof require === "function"
          ? require
          : undefined;
    if (typeof req !== "function") {
      return null;
    }
    const loaded: unknown = (req as (n: string) => unknown)(name);
    if (loaded === null || loaded === undefined) {
      return null;
    }
    moduleCache.set(name, loaded);
    return loaded;
  } catch {
    return null;
  }
}

function hasFunctions(value: unknown, names: readonly string[]): boolean {
  if (!((typeof value === "object" && value !== null) || typeof value === "function")) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return names.every((name) => typeof record[name] === "function");
}

let cachedFsPromises: FsPromisesLike | null = null;
let cachedFs: FsLike | null = null;
let cachedZlib: ZlibLike | null = null;
let cachedOs: OsLike | null = null;

export function loadFsPromises(): FsPromisesLike | null {
  if (cachedFsPromises !== null) {
    return cachedFsPromises;
  }
  const loaded = rawRequire("fs/promises");
  if (loaded === null || !hasFunctions(loaded, ["readdir", "stat", "open", "readFile", "writeFile"])) {
    return null;
  }
  cachedFsPromises = loaded as FsPromisesLike;
  return cachedFsPromises;
}

export function loadFs(): FsLike | null {
  if (cachedFs !== null) {
    return cachedFs;
  }
  const loaded = rawRequire("fs");
  if (loaded === null || !hasFunctions(loaded, ["watch"])) {
    return null;
  }
  cachedFs = loaded as FsLike;
  return cachedFs;
}

export function loadZlib(): ZlibLike | null {
  if (cachedZlib !== null) {
    return cachedZlib;
  }
  const loaded = rawRequire("zlib");
  if (loaded === null || !hasFunctions(loaded, ["inflateSync", "brotliDecompressSync"])) {
    return null;
  }
  cachedZlib = loaded as ZlibLike;
  return cachedZlib;
}

export function loadOs(): OsLike | null {
  if (cachedOs !== null) {
    return cachedOs;
  }
  const loaded = rawRequire("os");
  if (loaded === null || !hasFunctions(loaded, ["homedir"])) {
    return null;
  }
  cachedOs = loaded as OsLike;
  return cachedOs;
}

export function expandHome(p: string): string {
  if (p !== "~" && !p.startsWith("~/")) {
    return p;
  }
  const os = loadOs();
  if (os === null) {
    return p;
  }
  let home: string;
  try {
    home = os.homedir();
  } catch {
    return p;
  }
  if (typeof home !== "string" || home.length === 0) {
    return p;
  }
  if (p === "~") {
    return home;
  }
  const trimmedHome = home.replace(/\/+$/, "");
  return `${trimmedHome}${p.slice(1)}`;
}
