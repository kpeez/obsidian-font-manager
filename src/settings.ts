import {
  type FamilyAliasSetting,
  type PluginSettings,
  type RoleSetting,
  isFamilyId
} from "./types";

export const DEFAULT_PREVIEW_TEXT =
  "The quick brown fox jumps over the lazy dog 0123456789";

export const DEFAULT_FONTS_FOLDER = "fonts";

export const DEFAULT_SETTINGS: PluginSettings = {
  schemaVersion: 1,
  fontsFolder: DEFAULT_FONTS_FOLDER,
  roles: {
    interface: { primaryFamilyId: null, fallbackFamilyId: null },
    text: { primaryFamilyId: null, fallbackFamilyId: null },
    monospace: { primaryFamilyId: null, fallbackFamilyId: null }
  },
  aliases: {},
  forceStyle: false,
  emojiFallback: true,
  onboardingDismissed: false,
  previewText: DEFAULT_PREVIEW_TEXT
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRoleSetting(raw: unknown): RoleSetting {
  if (!isRecord(raw)) {
    return { primaryFamilyId: null, fallbackFamilyId: null };
  }
  const primary = isFamilyId(raw.primaryFamilyId) ? raw.primaryFamilyId : null;
  const fallbackRaw = isFamilyId(raw.fallbackFamilyId) ? raw.fallbackFamilyId : null;
  const fallback = fallbackRaw !== null && fallbackRaw !== primary ? fallbackRaw : null;
  return {
    primaryFamilyId: primary,
    fallbackFamilyId: fallback
  };
}

export function normalizeAliasName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const cleaned = raw.trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned : null;
}

function parseAliases(raw: unknown): Record<string, FamilyAliasSetting> {
  const result: Record<string, FamilyAliasSetting> = {};
  if (!isRecord(raw)) {
    return result;
  }
  for (const [key, entry] of Object.entries(raw)) {
    if (!isFamilyId(key) || !isRecord(entry)) {
      continue;
    }
    const customName = normalizeAliasName(
      typeof entry.customName === "string" ? entry.customName : null
    );
    const loadForPerNote = entry.loadForPerNote === true;
    if (customName !== null || loadForPerNote) {
      result[key] = { customName, loadForPerNote };
    }
  }
  return result;
}

export function parsePluginSettings(raw: unknown): PluginSettings {
  if (!isRecord(raw)) {
    return {
      ...DEFAULT_SETTINGS,
      roles: {
        interface: { ...DEFAULT_SETTINGS.roles.interface },
        text: { ...DEFAULT_SETTINGS.roles.text },
        monospace: { ...DEFAULT_SETTINGS.roles.monospace }
      },
      aliases: {}
    };
  }

  const fontsFolder =
    typeof raw.fontsFolder === "string" ? raw.fontsFolder.trim() : DEFAULT_FONTS_FOLDER;

  const rawRoles = isRecord(raw.roles) ? raw.roles : {};

  const previewText =
    typeof raw.previewText === "string" && raw.previewText.trim().length > 0
      ? raw.previewText.trim()
      : DEFAULT_PREVIEW_TEXT;

  return {
    schemaVersion: 1,
    fontsFolder,
    roles: {
      interface: parseRoleSetting(rawRoles.interface),
      text: parseRoleSetting(rawRoles.text),
      monospace: parseRoleSetting(rawRoles.monospace)
    },
    aliases: parseAliases(raw.aliases),
    forceStyle: raw.forceStyle === true,
    emojiFallback: raw.emojiFallback !== false,
    onboardingDismissed: raw.onboardingDismissed === true,
    previewText
  };
}
