import { describe, expect, it } from "vitest";
import {
  DEFAULT_FONTS_FOLDER,
  DEFAULT_PREVIEW_TEXT,
  normalizeAliasName,
  parsePluginSettings
} from "../src/settings";
import { classifyFolderPath, parseAbsolutePath, parseVaultPath } from "../src/types";

describe("settings boundary parser", () => {
  it("returns safe defaults for malformed or missing input", () => {
    const parsed = parsePluginSettings(null);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.fontsFolder).toBe(DEFAULT_FONTS_FOLDER);
    expect(parsed.emojiFallback).toBe(true);
    expect(parsed.forceStyle).toBe(false);
    expect(parsed.onboardingDismissed).toBe(false);
    expect(parsed.previewText).toBe(DEFAULT_PREVIEW_TEXT);
    expect(parsed.roles.interface).toEqual({ primaryFamilyId: null, fallbackFamilyId: null });
  });

  it("drops invalid family IDs and deduplicates identical role fallback IDs", () => {
    const validId = "f1-0123456789abcdef";
    const secondId = "f1-fedcba9876543210";
    const parsed = parsePluginSettings({
      fontsFolder: "  custom/fonts  ",
      roles: {
        interface: { primaryFamilyId: validId, fallbackFamilyId: validId },
        text: { primaryFamilyId: validId, fallbackFamilyId: secondId },
        monospace: { primaryFamilyId: "not-a-valid-id", fallbackFamilyId: 42 }
      },
      aliases: {
        [validId]: { customName: "  Geist   Serif  ", loadForPerNote: true },
        badKey: { customName: "Ignored", loadForPerNote: true },
        [secondId]: { customName: "   ", loadForPerNote: false }
      },
      forceStyle: true,
      emojiFallback: false,
      onboardingDismissed: true,
      previewText: "  Sample 123  "
    });

    expect(parsed.fontsFolder).toBe("custom/fonts");
    expect(parsed.roles.interface).toEqual({ primaryFamilyId: validId, fallbackFamilyId: null });
    expect(parsed.roles.text).toEqual({ primaryFamilyId: validId, fallbackFamilyId: secondId });
    expect(parsed.roles.monospace).toEqual({ primaryFamilyId: null, fallbackFamilyId: null });
    expect(parsed.aliases).toEqual({
      [validId]: { customName: "Geist Serif", loadForPerNote: true }
    });
    expect(parsed.forceStyle).toBe(true);
    expect(parsed.emojiFallback).toBe(false);
    expect(parsed.onboardingDismissed).toBe(true);
    expect(parsed.previewText).toBe("Sample 123");
  });

  it("normalizes alias whitespace and rejects empty strings", () => {
    expect(normalizeAliasName("  IBM   Plex\tSans  ")).toBe("IBM Plex Sans");
    expect(normalizeAliasName("   ")).toBeNull();
    expect(normalizeAliasName(undefined)).toBeNull();
  });
});

describe("folder path classification", () => {
  it("classifies vault-relative and absolute desktop paths cleanly", () => {
    expect(classifyFolderPath("fonts/")).toEqual({ kind: "vault", path: "fonts" });
    expect(classifyFolderPath("./assets\\fonts/")).toEqual({ kind: "vault", path: "assets/fonts" });
    expect(classifyFolderPath("/Users/example/Library/Fonts/")).toEqual({
      kind: "absolute",
      path: "/Users/example/Library/Fonts"
    });
    expect(classifyFolderPath("~/Library/Fonts/")).toEqual({
      kind: "absolute",
      path: "~/Library/Fonts"
    });
    expect(classifyFolderPath("C:\\Windows\\Fonts\\")).toEqual({
      kind: "absolute",
      path: "C:\\Windows\\Fonts"
    });
  });

  it("rejects traversal, empty, and NUL paths", () => {
    expect(parseVaultPath("../outside")).toBeNull();
    expect(parseVaultPath(".")).toBeNull();
    expect(parseVaultPath("/abs/path")).toBeNull();
    expect(parseAbsolutePath("relative/path")).toBeNull();
    expect(parseAbsolutePath("/bad\0path")).toBeNull();
    expect(classifyFolderPath("   ")).toBeNull();
  });
});
