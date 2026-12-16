// Vitest runtime stub for the types-only `obsidian` package (its package.json
// has an empty "main", so Vite cannot resolve it). Tests that need specific
// Platform values override this with vi.mock factories. Typechecking still
// uses the real obsidian.d.ts from the package.

export const Platform = {
  isDesktopApp: false,
  isMobileApp: true,
  isMacOS: false,
  isWin: false,
  isLinux: false,
  isIosApp: false,
  isAndroidApp: false
};

export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");
}

export class Plugin {
  loadData(): Promise<unknown> {
    return Promise.resolve(null);
  }

  saveData(_data: unknown): Promise<void> {
    return Promise.resolve();
  }
}
