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

if (typeof HTMLElement !== "undefined") {
  installCssHelpers(HTMLElement.prototype);
}
if (typeof SVGElement !== "undefined") {
  installCssHelpers(SVGElement.prototype);
}
