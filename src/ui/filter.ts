import type { FontFamilyRecord, FontFilter } from "../types";

export function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function matchesFilter(family: FontFamilyRecord, filter: FontFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "variable":
      return family.isVariable;
    case "multi-weight":
      return family.isMultiWeight;
    case "monospace":
      return family.isMonospace;
  }
}

export function filterFamilies(
  families: readonly FontFamilyRecord[],
  query: string,
  filter: FontFilter
): FontFamilyRecord[] {
  const normalizedQuery = normalizeSearchText(query);
  return families.filter((family) => {
    if (!matchesFilter(family, filter)) {
      return false;
    }
    if (normalizedQuery.length === 0) {
      return true;
    }
    const haystack = normalizeSearchText(
      `${family.searchText} ${family.effectiveName} ${family.displayName} ${family.slug}`
    );
    return haystack.includes(normalizedQuery);
  });
}

function distinctWeights(family: FontFamilyRecord): number[] {
  return [...new Set(family.weights)];
}

export function formatWeightList(family: FontFamilyRecord): string {
  const weights = distinctWeights(family).sort((a, b) => a - b);
  if (weights.length === 0) {
    return "Regular";
  }
  return weights.join(", ");
}

export function formatFaceCount(family: FontFamilyRecord): string {
  const count = family.activeFaces.length;
  return count === 1 ? "1 face" : `${count} faces`;
}

export function familyBadges(family: FontFamilyRecord): string[] {
  const badges: string[] = [];
  if (family.isVariable) {
    badges.push("Variable");
  }
  if (family.isMonospace) {
    badges.push("Monospace");
  }
  const weightCount = distinctWeights(family).length;
  if (weightCount > 1) {
    badges.push(`${weightCount} weights`);
  }
  if (family.hasItalic) {
    badges.push("Italic");
  }
  return badges;
}

export function familyMetaLine(family: FontFamilyRecord): string {
  const metaLine = `${formatFaceCount(family)} · ${formatWeightList(family)}`;
  return family.isVariable ? `${metaLine} · Variable` : metaLine;
}
