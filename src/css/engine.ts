import type {
  FamilyId,
  FontRole,
  LibrarySnapshot,
  PluginSettings
} from "../types";

export const EMOJI_FONT_STACK =
  '"Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';

export const STYLE_ELEMENT_ID = "font-manager-styles";

/**
 * Escape a value for inclusion in a CSS double-quoted string.
 *
 * Backslashes and double quotes gain a backslash. Newline, carriage return,
 * tab, and form feed use the two-character named escapes (`\n`, `\r`, `\t`,
 * `\f`). Any other C0 control character or DEL uses a hexadecimal escape
 * terminated by a space, which CSS parsers consume as the escape terminator.
 * All other characters pass through unchanged.
 */
export function escapeCssString(value: string): string {
  let escaped = "";
  for (const ch of value) {
    if (ch === "\\") {
      escaped += "\\\\";
    } else if (ch === '"') {
      escaped += '\\"';
    } else if (ch === "\n") {
      escaped += "\\n";
    } else if (ch === "\r") {
      escaped += "\\r";
    } else if (ch === "\t") {
      escaped += "\\t";
    } else if (ch === "\f") {
      escaped += "\\f";
    } else {
      const codePoint = ch.codePointAt(0) ?? 0;
      if (codePoint < 0x20 || codePoint === 0x7f) {
        escaped += `\\${codePoint.toString(16)} `;
      } else {
        escaped += ch;
      }
    }
  }
  return escaped;
}

/**
 * Build a `font-family` stack: each family name double-quoted and CSS-escaped,
 * identical names deduplicated in first-seen order, empty names skipped, then
 * the emoji fallback stack when requested, then the unquoted generic family.
 */
export function buildFontStack(
  families: readonly string[],
  generic: "sans-serif" | "monospace",
  emojiFallback: boolean
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const family of families) {
    if (family === "" || seen.has(family)) {
      continue;
    }
    seen.add(family);
    parts.push(`"${escapeCssString(family)}"`);
  }
  if (emojiFallback) {
    parts.push(EMOJI_FONT_STACK);
  }
  parts.push(generic);
  return parts.join(", ");
}

interface RoleDefinition {
  readonly role: FontRole;
  readonly generic: "sans-serif" | "monospace";
  readonly variables: readonly string[];
  readonly forceRule: string;
}

const ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  {
    role: "interface",
    generic: "sans-serif",
    variables: [
      "--font-interface-override",
      "--font-interface",
      "--font-default",
      "--default-font"
    ],
    forceRule: "body { font-family: var(--font-interface) !important; }"
  },
  {
    role: "text",
    generic: "sans-serif",
    variables: ["--font-text-override", "--font-text", "--font-family-editor"],
    forceRule:
      ".markdown-source-view.mod-cm6 .cm-scroller, .markdown-preview-view { font-family: var(--font-text) !important; }"
  },
  {
    role: "monospace",
    generic: "monospace",
    variables: [
      "--font-monospace-override",
      "--font-monospace",
      "--font-monospace-default"
    ],
    forceRule:
      "code, pre, .cm-inline-code, .HyperMD-codeblock, .metadata-container { font-family: var(--font-monospace) !important; }"
  }
];

/**
 * Build the plugin stylesheet text for the given settings, library snapshot,
 * and set of loaded family IDs. Returns "" when there is nothing to emit.
 *
 * Block order is deterministic: role variables, forced rules, `:root`
 * `--fm-font-*` variables, then per-family note and inline rules in snapshot
 * family order.
 */
export function buildPluginCss(
  settings: PluginSettings,
  snapshot: LibrarySnapshot,
  loadedFamilyIds: ReadonlySet<FamilyId>
): string {
  const blocks: string[] = [];

  const roleLines: string[] = [];
  const forceRules: string[] = [];
  for (const definition of ROLE_DEFINITIONS) {
    const roleSetting = settings.roles[definition.role];
    if (roleSetting.primaryFamilyId === null) {
      continue;
    }
    const primary = snapshot.byId.get(roleSetting.primaryFamilyId);
    if (primary === undefined) {
      continue;
    }
    const names: string[] = [primary.effectiveName];
    if (
      roleSetting.fallbackFamilyId !== null &&
      roleSetting.fallbackFamilyId !== roleSetting.primaryFamilyId
    ) {
      const fallback = snapshot.byId.get(roleSetting.fallbackFamilyId);
      if (fallback !== undefined) {
        names.push(fallback.effectiveName);
      }
    }
    const stack = buildFontStack(names, definition.generic, settings.emojiFallback);
    const suffix = settings.forceStyle ? " !important" : "";
    for (const variable of definition.variables) {
      roleLines.push(`  ${variable}: ${stack}${suffix};`);
    }
    if (settings.forceStyle) {
      forceRules.push(definition.forceRule);
    }
  }
  if (roleLines.length > 0) {
    blocks.push(`:root, body {\n${roleLines.join("\n")}\n}`);
  }
  blocks.push(...forceRules);

  const loadedFamilies = snapshot.families.filter((family) =>
    loadedFamilyIds.has(family.familyId)
  );
  if (loadedFamilies.length > 0) {
    const variableLines = loadedFamilies.map(
      (family) => `  --fm-font-${family.slug}: "${escapeCssString(family.effectiveName)}";`
    );
    blocks.push(`:root {\n${variableLines.join("\n")}\n}`);

    for (const family of loadedFamilies) {
      const stack = buildFontStack(
        [family.effectiveName],
        "sans-serif",
        settings.emojiFallback
      );
      blocks.push(
        [
          `.markdown-source-view.font-${family.slug},`,
          `.markdown-preview-view.font-${family.slug} {`,
          `  --font-text-override: ${stack} !important;`,
          `  --font-text: ${stack} !important;`,
          `  --font-family-editor: ${stack} !important;`,
          "}"
        ].join("\n")
      );
      blocks.push(
        [
          `.font-${family.slug}:not(.markdown-source-view):not(.markdown-preview-view),`,
          `.font-${family.slug}:not(.markdown-source-view):not(.markdown-preview-view) * {`,
          `  font-family: ${stack} !important;`,
          "}"
        ].join("\n")
      );
    }
  }

  return blocks.join("\n");
}

// ---------------------------------------------------------------------------
// Minimal structural DOM types. These describe only the surface the manager
// needs, so real `Document`/`Window` objects and test fakes both satisfy them.
// ---------------------------------------------------------------------------

export interface StyleElementLike {
  id: string;
  textContent: string | null;
  remove?: (() => unknown) | undefined;
  parentNode?: { removeChild(child: StyleElementLike): unknown } | null | undefined;
}

export interface HeadLike {
  appendChild(child: StyleElementLike): unknown;
  removeChild?: ((child: StyleElementLike) => unknown) | undefined;
  readonly childNodes?: ArrayLike<unknown> | undefined;
  readonly children?: ArrayLike<unknown> | undefined;
}

export interface DocumentLike {
  readonly head: HeadLike | null;
  createElement(tagName: string): StyleElementLike;
  getElementById?: ((id: string) => StyleElementLike | null) | undefined;
}

export interface WindowLike {
  readonly document: DocumentLike;
}

export type WindowOrDocument = WindowLike | DocumentLike;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStyleElementLike(value: unknown): value is StyleElementLike {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    "textContent" in value
  );
}

function isHeadLike(value: unknown): value is HeadLike {
  return isRecord(value) && typeof value["appendChild"] === "function";
}

function isDocumentLike(value: unknown): value is DocumentLike {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value["createElement"] !== "function") {
    return false;
  }
  const head = value["head"];
  return head === null || head === undefined || isHeadLike(head);
}

function isWindowOrDocumentArray(
  value: unknown
): value is readonly WindowOrDocument[] {
  return Array.isArray(value);
}

function resolveDocument(input: WindowOrDocument): DocumentLike | null {
  if (isRecord(input) && "document" in input) {
    const doc = input["document"];
    if (isDocumentLike(doc)) {
      return doc;
    }
  }
  return isDocumentLike(input) ? input : null;
}

function globalDocument(): DocumentLike | null {
  if (isRecord(globalThis) && "document" in globalThis) {
    const doc = globalThis["document"];
    return isDocumentLike(doc) ? doc : null;
  }
  return null;
}

function findStyleElement(doc: DocumentLike): StyleElementLike | null {
  const getElementById = doc.getElementById;
  if (typeof getElementById === "function") {
    try {
      const found = getElementById.call(doc, STYLE_ELEMENT_ID);
      if (isStyleElementLike(found)) {
        return found;
      }
    } catch {
      // Fall through to scanning the head.
    }
  }
  const head = doc.head;
  if (head === null || head === undefined) {
    return null;
  }
  for (const collection of [head.childNodes, head.children]) {
    if (collection === undefined || collection === null) {
      continue;
    }
    for (let index = 0; index < collection.length; index += 1) {
      const candidate: unknown = collection[index];
      if (isStyleElementLike(candidate) && candidate.id === STYLE_ELEMENT_ID) {
        return candidate;
      }
    }
  }
  return null;
}

function ensureStyleElement(doc: DocumentLike): StyleElementLike | null {
  const existing = findStyleElement(doc);
  if (existing !== null) {
    return existing;
  }
  try {
    const created = doc.createElement("style");
    if (!isStyleElementLike(created)) {
      return null;
    }
    created.id = STYLE_ELEMENT_ID;
    return created;
  } catch {
    return null;
  }
}

function removeStyleElement(doc: DocumentLike): void {
  const element = findStyleElement(doc);
  if (element === null) {
    return;
  }
  const head = doc.head;
  try {
    if (head !== null && head !== undefined && typeof head.removeChild === "function") {
      head.removeChild(element);
      return;
    }
  } catch {
    // Try the element-level removal paths below.
  }
  if (typeof element.remove === "function") {
    try {
      element.remove();
      return;
    } catch {
      // Fall through to the parent-node path.
    }
  }
  const parent = element.parentNode;
  if (parent !== null && parent !== undefined && typeof parent.removeChild === "function") {
    try {
      parent.removeChild(element);
    } catch {
      // The element is already gone or was never attached; nothing to do.
    }
  }
}

/**
 * Keeps a single `<style id="font-manager-styles">` element as the last child
 * of `document.head` in every tracked document, so plugin CSS wins over app
 * stylesheets that appear earlier in the head.
 */
export class StyleSheetManager {
  readonly #documents = new Set<DocumentLike>();
  #lastCss = "";

  constructor(
    initial?: WindowOrDocument | readonly WindowOrDocument[] | null
  ) {
    if (initial === undefined || initial === null) {
      this.#trackDefaultDocument();
    } else if (isWindowOrDocumentArray(initial)) {
      for (const entry of initial) {
        this.#track(entry);
      }
      if (this.#documents.size === 0) {
        this.#trackDefaultDocument();
      }
    } else {
      this.#track(initial);
    }
  }

  attachWindow(win: WindowOrDocument): void {
    this.#track(win);
  }

  trackDocument(doc: DocumentLike): void {
    if (isDocumentLike(doc)) {
      this.#documents.add(doc);
    }
  }

  detachWindow(winOrDoc: WindowOrDocument): void {
    const doc = resolveDocument(winOrDoc);
    if (doc === null) {
      return;
    }
    removeStyleElement(doc);
    this.#documents.delete(doc);
  }

  detachDocument(doc: DocumentLike): void {
    if (!isDocumentLike(doc)) {
      return;
    }
    removeStyleElement(doc);
    this.#documents.delete(doc);
  }

  apply(css: string): void {
    this.#lastCss = css;
    if (this.#documents.size === 0) {
      this.#trackDefaultDocument();
    }
    for (const doc of this.#documents) {
      const head = doc.head;
      if (head === null || head === undefined || typeof head.appendChild !== "function") {
        continue;
      }
      const element = ensureStyleElement(doc);
      if (element === null) {
        continue;
      }
      element.textContent = css;
      try {
        // Real and fake `appendChild` both move an attached node to the end.
        head.appendChild(element);
      } catch {
        // A closed popout window can reject appends; skip that document.
      }
    }
  }

  getLastCss(): string {
    return this.#lastCss;
  }

  get lastCss(): string {
    return this.#lastCss;
  }

  dispose(): void {
    for (const doc of this.#documents) {
      removeStyleElement(doc);
    }
    this.#documents.clear();
  }

  #track(input: WindowOrDocument): void {
    const doc = resolveDocument(input);
    if (doc !== null) {
      this.#documents.add(doc);
    }
  }

  #trackDefaultDocument(): void {
    const doc = globalDocument();
    if (doc !== null) {
      this.#documents.add(doc);
    }
  }
}
