import { filterFamilies, familyBadges, familyMetaLine } from "./filter";
import { createIconElement } from "./icons";
import type {
  FamilyId,
  FontFamilyRecord,
  FontFilter,
  FontManagerHostPort,
  FontRole,
  PreviewState,
  RoleSetting
} from "../types";

export const RENDER_CHUNK = 60;

export interface FontPickerOptions {
  readonly role: FontRole;
  readonly label: string;
  readonly mode: "primary" | "fallback";
  readonly host: FontManagerHostPort;
  readonly onCommit: (selection: RoleSetting) => void | Promise<void>;
  readonly onOpenChange?: (open: boolean) => void;
}

const DEFAULT_FAMILY_LABEL = "Default (Obsidian default)";

const FILTER_OPTIONS: readonly { readonly value: FontFilter; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "variable", label: "Variable" },
  { value: "multi-weight", label: "Multi-weight" },
  { value: "monospace", label: "Monospace" }
];

let nextFontPickerId = 1;

function quoteFamilyName(name: string): string {
  return `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function setSpecimenFontFamily(element: HTMLElement, fontFamily: string): void {
  element.setCssProps({ "--fm-specimen-font": fontFamily });
}

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string
): HTMLElementTagNameMap[K] {
  const element = createEl(tag);
  if (className.length > 0) {
    element.className = className;
  }
  return element;
}

export class FontPicker {
  readonly element: HTMLElement;

  private readonly options: FontPickerOptions;
  private readonly instanceId: number;
  private readonly listboxId: string;
  private readonly defaultOptionId: string;
  private readonly labelElement: HTMLElement;
  private readonly triggerElement: HTMLElement;
  private readonly specimenElement: HTMLElement;
  private readonly familyNameElement: HTMLElement;
  private readonly badgesElement: HTMLElement;
  private readonly clearElement: HTMLButtonElement;
  private readonly chevronElement: HTMLElement;

  private query = "";
  private filter: FontFilter = "all";
  private filteredFamilies: readonly FontFamilyRecord[] = [];
  private renderedCount = RENDER_CHUNK;
  private highlightedFamilyId: FamilyId | null = null;
  private highlightedSlug: string | null = null;
  private popoverOpen = false;
  private disposed = false;
  private mounted = false;

  private popoverElement: HTMLElement | null = null;
  private searchInputElement: HTMLInputElement | null = null;
  private optionsListElement: HTMLElement | null = null;
  private previewSpecimenElement: HTMLElement | null = null;
  private previewMetaElement: HTMLElement | null = null;
  private filterButtonElements: { readonly value: FontFilter; readonly element: HTMLButtonElement }[] = [];
  private sentinelElement: HTMLElement | null = null;
  private previewObserver: IntersectionObserver | null = null;
  private sentinelObserver: IntersectionObserver | null = null;
  private previewUnsubscribe: (() => void) | null = null;
  private pinnedFamilyId: FamilyId | null = null;
  private hoverTimer: number | null = null;
  private searchRafId: number | null = null;
  private searchGeneration = 0;

  private readonly handleDocumentPointerDown = (event: Event): void => {
    if (this.disposed || !this.popoverOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (target !== null && typeof target === "object" && "nodeType" in target && this.element.contains(target)) {
      return;
    }
    this.closeInternal({ returnFocus: false });
  };

  private readonly handleTriggerClick = (): void => {
    if (this.disposed) {
      return;
    }
    if (this.popoverOpen) {
      this.closeInternal({ returnFocus: false });
    } else {
      this.openPicker();
    }
  };

  private readonly handleTriggerKeydown = (event: KeyboardEvent): void => {
    if (this.disposed || event.target !== this.triggerElement) {
      return;
    }
    if (
      event.key === "Enter" ||
      event.key === " " ||
      event.key === "Spacebar" ||
      event.key === "ArrowDown"
    ) {
      event.preventDefault();
      if (!this.popoverOpen) {
        this.openPicker();
      }
    }
  };

  private readonly handleClearClick = (event: Event): void => {
    event.stopPropagation();
    event.preventDefault();
    if (this.disposed) {
      return;
    }
    this.commitSelection(null);
  };

  private readonly handleSearchInput = (): void => {
    if (!this.searchInputElement || this.disposed) {
      return;
    }
    this.query = this.searchInputElement.value;
    this.scheduleSearchRebuild();
  };

  constructor(options: FontPickerOptions) {
    this.options = options;
    this.instanceId = nextFontPickerId;
    nextFontPickerId += 1;
    this.listboxId = `fm-font-picker-${this.instanceId}-listbox`;
    this.defaultOptionId = `fm-font-picker-${this.instanceId}-option-default`;

    this.element = makeElement("div", "fm-role-picker");
    this.element.setAttribute("data-testid", "role-picker");
    this.element.setAttribute("data-role", options.role);
    this.element.setAttribute("data-picker-kind", options.mode);

    this.labelElement = makeElement("div", "fm-role-picker-label");
    this.labelElement.textContent = options.label;

    this.triggerElement = makeElement("div", "fm-picker-trigger");
    this.triggerElement.setAttribute("data-testid", "role-picker-trigger");
    this.triggerElement.setAttribute("role", "button");
    this.triggerElement.setAttribute("tabindex", "0");
    this.triggerElement.setAttribute("aria-haspopup", "listbox");
    this.triggerElement.setAttribute("aria-expanded", "false");
    this.triggerElement.addEventListener("click", this.handleTriggerClick);
    this.triggerElement.addEventListener("keydown", this.handleTriggerKeydown);

    this.specimenElement = makeElement("span", "fm-picker-specimen");
    this.specimenElement.setAttribute("data-testid", "role-picker-specimen");

    this.familyNameElement = makeElement("span", "fm-picker-family-name");

    this.badgesElement = makeElement("span", "fm-picker-badges");
    this.badgesElement.setAttribute("data-testid", "role-picker-badges");

    this.clearElement = makeElement("button", "fm-picker-clear");
    this.clearElement.type = "button";
    this.clearElement.setAttribute("data-testid", "role-picker-clear");
    this.clearElement.setAttribute("aria-label", "Clear selection");
    this.clearElement.appendChild(createIconElement("x"));
    this.clearElement.addEventListener("click", this.handleClearClick);

    this.chevronElement = makeElement("span", "fm-picker-chevron");
    this.chevronElement.appendChild(createIconElement("chevron-down"));

    this.triggerElement.appendChild(this.specimenElement);
    this.triggerElement.appendChild(this.familyNameElement);
    this.triggerElement.appendChild(this.badgesElement);
    this.triggerElement.appendChild(this.chevronElement);

    this.element.appendChild(this.labelElement);
    this.element.appendChild(this.triggerElement);

    this.renderTrigger();

    try {
      const unsubscribe = this.options.host.previews.subscribe((familyId, state) => {
        this.handlePreviewChange(familyId, state);
      });
      this.previewUnsubscribe = typeof unsubscribe === "function" ? unsubscribe : null;
    } catch {
      this.previewUnsubscribe = null;
    }
  }

  mount(container: HTMLElement): void {
    if (this.disposed || this.mounted) {
      return;
    }
    this.mounted = true;
    container.appendChild(this.element);
    this.renderTrigger();
  }

  refresh(): void {
    if (this.disposed) {
      return;
    }
    this.renderTrigger();
    if (!this.popoverOpen) {
      return;
    }
    const previousId = this.highlightedFamilyId;
    const previousSlug = this.highlightedSlug;
    this.filteredFamilies = filterFamilies(
      this.options.host.getSnapshot().families,
      this.query,
      this.filter
    );
    let nextId: FamilyId | null;
    if (previousId !== null && this.filteredFamilies.some((family) => family.familyId === previousId)) {
      nextId = previousId;
    } else if (previousSlug !== null) {
      const bySlug = this.filteredFamilies.find((family) => family.slug === previousSlug);
      nextId = bySlug ? bySlug.familyId : this.fallbackHighlight();
    } else if (previousId === null) {
      nextId = null;
    } else {
      nextId = this.fallbackHighlight();
    }
    this.assignHighlight(nextId);
    this.updateFilterPillStates();
    this.renderOptions();
  }

  close(): void {
    if (this.disposed) {
      return;
    }
    this.closeInternal({ returnFocus: false });
  }

  isOpen(): boolean {
    return this.popoverOpen && !this.disposed;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.closeInternal({ returnFocus: false, notify: false });
    const unsubscribe = this.previewUnsubscribe;
    this.previewUnsubscribe = null;
    if (unsubscribe !== null) {
      unsubscribe();
    }
  }

  private getCommittedFamilyId(): FamilyId | null {
    const roleSetting: RoleSetting = this.options.host.getSettings().roles[this.options.role];
    return this.options.mode === "primary" ? roleSetting.primaryFamilyId : roleSetting.fallbackFamilyId;
  }

  private getCommittedFamily(): FontFamilyRecord | null {
    const familyId = this.getCommittedFamilyId();
    return familyId !== null ? this.getFamilyById(familyId) : null;
  }

  private getFamilyById(familyId: FamilyId): FontFamilyRecord | null {
    const snapshot = this.options.host.getSnapshot();
    const byId = snapshot.byId.get(familyId);
    if (byId) {
      return byId;
    }
    const inFiltered = this.filteredFamilies.find((family) => family.familyId === familyId);
    if (inFiltered) {
      return inFiltered;
    }
    return snapshot.families.find((family) => family.familyId === familyId) ?? null;
  }

  // "open" highlights the committed row, or Default when nothing is committed, so
  // Enter on a fresh popover keeps the current selection. "filter" (query/pill
  // change) highlights the first match when the committed family is filtered out.
  private fallbackHighlight(mode: "open" | "filter" = "filter"): FamilyId | null {
    const committedId = this.getCommittedFamilyId();
    if (
      committedId !== null &&
      this.filteredFamilies.some((family) => family.familyId === committedId)
    ) {
      return committedId;
    }
    if (mode === "open" && committedId === null) {
      return null;
    }
    const first = this.filteredFamilies[0];
    return first ? first.familyId : null;
  }

  private setHighlightFields(familyId: FamilyId | null): void {
    this.highlightedFamilyId = familyId;
    this.highlightedSlug =
      familyId !== null ? (this.getFamilyById(familyId)?.slug ?? null) : null;
  }

  private assignHighlight(familyId: FamilyId | null): boolean {
    const changed = familyId !== this.highlightedFamilyId;
    this.setHighlightFields(familyId);
    if (changed) {
      this.pinEnsureHighlighted();
    }
    return changed;
  }

  private applyHighlight(
    familyId: FamilyId | null,
    filteredIndex: number,
    scrollIntoView: boolean
  ): void {
    this.cancelHoverTimer();
    const needsExpand = filteredIndex >= this.renderedCount;
    if (needsExpand) {
      this.renderedCount = filteredIndex + 1;
    }
    const changed = familyId !== this.highlightedFamilyId;
    this.setHighlightFields(familyId);
    if (changed) {
      this.pinEnsureHighlighted();
    }
    if (needsExpand) {
      this.renderOptions();
    } else {
      this.updateHighlightAttributes();
    }
    this.updatePreviewStrip();
    this.updateActiveDescendant();
    if (scrollIntoView) {
      this.scrollHighlightedIntoView();
    }
  }

  private pinEnsureHighlighted(): void {
    const familyId = this.highlightedFamilyId;
    this.setPinned(familyId);
    if (familyId !== null) {
      const family = this.getFamilyById(familyId);
      if (family !== null) {
        this.ensurePreviewSafe(family, "high");
      }
    }
  }

  private setPinned(familyId: FamilyId | null): void {
    if (this.pinnedFamilyId === familyId) {
      return;
    }
    if (this.pinnedFamilyId !== null) {
      this.unpinSafe(this.pinnedFamilyId);
    }
    this.pinnedFamilyId = familyId;
    if (familyId !== null) {
      this.pinSafe(familyId);
    }
  }

  private getPreviewStateSafe(familyId: FamilyId): PreviewState {
    try {
      return this.options.host.previews.getPreviewState(familyId) ?? { kind: "idle" };
    } catch {
      return { kind: "idle" };
    }
  }

  private ensurePreviewSafe(family: FontFamilyRecord, priority: "high" | "normal"): void {
    try {
      void this.options.host.previews.ensurePreview(family, priority);
    } catch {
      return;
    }
  }

  private pinSafe(familyId: FamilyId): void {
    try {
      this.options.host.previews.pin(familyId);
    } catch {
      return;
    }
  }

  private unpinSafe(familyId: FamilyId): void {
    try {
      this.options.host.previews.unpin(familyId);
    } catch {
      return;
    }
  }

  private styleSpecimen(element: HTMLElement, family: FontFamilyRecord | null): void {
    if (family === null) {
      setSpecimenFontFamily(element, "");
      return;
    }
    const state = this.getPreviewStateSafe(family.familyId);
    setSpecimenFontFamily(
      element,
      state.kind === "ready" ? state.cssFamily : quoteFamilyName(family.effectiveName)
    );
  }

  private renderTrigger(): void {
    const committedId = this.getCommittedFamilyId();
    const family =
      committedId !== null ? this.getFamilyById(committedId) : null;
    this.specimenElement.textContent = this.options.host.getSettings().previewText;
    this.styleSpecimen(this.specimenElement, family);
    this.familyNameElement.textContent = family !== null ? family.effectiveName : DEFAULT_FAMILY_LABEL;
    this.badgesElement.textContent = family !== null ? familyBadges(family).join(" · ") : "";
    if (committedId !== null) {
      if (!this.triggerElement.contains(this.clearElement)) {
        this.triggerElement.insertBefore(this.clearElement, this.chevronElement);
      }
    } else if (this.clearElement.parentNode !== null) {
      this.clearElement.remove();
    }
    this.triggerElement.setAttribute("aria-expanded", this.popoverOpen ? "true" : "false");
  }

  private syncTriggerSpecimen(): void {
    this.styleSpecimen(this.specimenElement, this.getCommittedFamily());
  }

  private openPicker(): void {
    if (this.disposed || this.popoverOpen) {
      return;
    }
    this.cancelSearchRebuild();
    this.query = "";
    this.filter = "all";
    this.renderedCount = RENDER_CHUNK;
    this.filteredFamilies = filterFamilies(
      this.options.host.getSnapshot().families,
      this.query,
      this.filter
    );
    this.setHighlightFields(this.fallbackHighlight("open"));
    this.buildPopover();
    this.popoverOpen = true;
    this.createObservers();
    this.renderOptions({ preserveScroll: false });
    this.pinEnsureHighlighted();
    this.triggerElement.setAttribute("aria-expanded", "true");
    const ownerDoc = this.element.ownerDocument ?? activeDocument;
    ownerDoc.addEventListener("pointerdown", this.handleDocumentPointerDown, true);
    if (this.searchInputElement !== null) {
      this.searchInputElement.focus();
    }
    this.options.onOpenChange?.(true);
  }

  private buildPopover(): void {
    const popover = makeElement("div", "fm-picker-popover");
    popover.setAttribute("data-testid", "font-picker-popover");
    popover.addEventListener("keydown", (event) => {
      if (event.target === input) {
        return;
      }
      if (
        event.key === "Escape" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End" ||
        event.key === "Tab"
      ) {
        this.handleSearchKeydown(event);
      }
    });

    const searchRow = makeElement("div", "fm-picker-search-row");
    const searchIcon = makeElement("span", "fm-picker-search-icon");
    searchIcon.appendChild(createIconElement("search"));

    const input = makeElement("input", "fm-picker-search-input");
    input.type = "text";
    input.setAttribute("data-testid", "font-picker-search");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", this.listboxId);
    input.setAttribute("aria-activedescendant", "");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("placeholder", "Search fonts…");
    input.setAttribute("aria-label", "Search fonts");
    input.spellcheck = false;
    input.addEventListener("input", this.handleSearchInput);
    input.addEventListener("keydown", (event) => {
      this.handleSearchKeydown(event);
    });

    searchRow.appendChild(searchIcon);
    searchRow.appendChild(input);

    const filtersRow = makeElement("div", "fm-picker-filters");
    filtersRow.setAttribute("role", "group");
    filtersRow.setAttribute("aria-label", "Filter fonts");
    const buttons: { readonly value: FontFilter; readonly element: HTMLButtonElement }[] = [];
    for (const option of FILTER_OPTIONS) {
      const button = makeElement("button", "fm-picker-filter-pill");
      button.type = "button";
      button.setAttribute("data-testid", "font-picker-filter");
      button.setAttribute("data-filter", option.value);
      button.setAttribute("aria-pressed", option.value === this.filter ? "true" : "false");
      button.textContent = option.label;
      button.addEventListener("click", () => {
        this.setFilterAndRebuild(option.value);
      });
      buttons.push({ value: option.value, element: button });
      filtersRow.appendChild(button);
    }
    this.filterButtonElements = buttons;

    const preview = makeElement("div", "fm-picker-preview");
    preview.setAttribute("data-testid", "font-picker-preview");
    const previewSpecimen = makeElement("span", "fm-picker-preview-specimen");
    const previewMeta = makeElement("span", "fm-picker-preview-meta");
    preview.appendChild(previewSpecimen);
    preview.appendChild(previewMeta);

    const list = makeElement("div", "fm-picker-options");
    list.setAttribute("role", "listbox");
    list.setAttribute("id", this.listboxId);
    list.setAttribute("aria-label", this.options.label);

    popover.appendChild(searchRow);
    popover.appendChild(filtersRow);
    popover.appendChild(preview);
    popover.appendChild(list);

    this.popoverElement = popover;
    this.searchInputElement = input;
    this.optionsListElement = list;
    this.previewSpecimenElement = previewSpecimen;
    this.previewMetaElement = previewMeta;

    this.element.appendChild(popover);
  }

  private closeInternal(closeOptions: {
    readonly returnFocus?: boolean;
    readonly notify?: boolean;
  }): void {
    const wasOpen = this.popoverOpen;
    this.popoverOpen = false;
    this.cancelHoverTimer();
    this.cancelSearchRebuild();
    this.disconnectObservers();
    const ownerDoc = this.element.ownerDocument ?? activeDocument;
    ownerDoc.removeEventListener("pointerdown", this.handleDocumentPointerDown, true);
    this.setPinned(null);
    if (this.popoverElement !== null) {
      this.popoverElement.remove();
    }
    this.popoverElement = null;
    this.searchInputElement = null;
    this.optionsListElement = null;
    this.previewSpecimenElement = null;
    this.previewMetaElement = null;
    this.filterButtonElements = [];
    this.sentinelElement = null;
    this.triggerElement.setAttribute("aria-expanded", "false");
    if (wasOpen && closeOptions.notify !== false) {
      this.options.onOpenChange?.(false);
    }
    if (closeOptions.returnFocus === true && !this.disposed) {
      this.triggerElement.focus();
    }
  }

  private commitSelection(familyId: FamilyId | null): void {
    if (this.disposed) {
      return;
    }
    const current: RoleSetting = this.options.host.getSettings().roles[this.options.role];
    const selection: RoleSetting =
      this.options.mode === "primary"
        ? { primaryFamilyId: familyId, fallbackFamilyId: current.fallbackFamilyId }
        : { primaryFamilyId: current.primaryFamilyId, fallbackFamilyId: familyId };
    void this.options.onCommit(selection);
    this.renderTrigger();
    this.closeInternal({ returnFocus: true });
  }

  private handleSearchKeydown(event: KeyboardEvent): void {
    if (this.disposed) {
      return;
    }
    if (
      this.searchRafId !== null &&
      (event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Home" ||
        event.key === "End" ||
        event.key === "Enter")
    ) {
      this.cancelSearchRebuild();
      this.rebuildForSearch();
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        this.moveHighlight(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.moveHighlight(-1);
        break;
      case "Home":
        event.preventDefault();
        this.moveHighlightToCombinedIndex(0);
        break;
      case "End":
        event.preventDefault();
        this.moveHighlightToCombinedIndex(this.filteredFamilies.length);
        break;
      case "Enter":
        event.preventDefault();
        if (this.filteredFamilies.length === 0) {
          return;
        }
        this.commitSelection(this.highlightedFamilyId);
        break;
      case "Escape":
        event.preventDefault();
        if (this.query.length > 0) {
          this.query = "";
          if (this.searchInputElement !== null) {
            this.searchInputElement.value = "";
          }
          this.setFilterAndRebuild("all");
        } else {
          this.closeInternal({ returnFocus: true });
        }
        break;
      case "Tab":
        event.preventDefault();
        this.closeInternal({ returnFocus: true });
        break;
      default:
        break;
    }
  }

  private moveHighlight(delta: number): void {
    if (this.filteredFamilies.length === 0) {
      return;
    }
    const total = this.filteredFamilies.length + 1;
    const current = this.combinedIndexOfHighlight();
    const next = (current + delta + total) % total;
    this.moveHighlightToCombinedIndex(next);
  }

  private combinedIndexOfHighlight(): number {
    if (this.highlightedFamilyId === null) {
      return 0;
    }
    const index = this.filteredFamilies.findIndex(
      (family) => family.familyId === this.highlightedFamilyId
    );
    return index >= 0 ? index + 1 : 0;
  }

  private moveHighlightToCombinedIndex(combinedIndex: number): void {
    if (this.filteredFamilies.length === 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(combinedIndex, this.filteredFamilies.length));
    const filteredIndex = clamped - 1;
    const target =
      filteredIndex < 0 ? null : (this.filteredFamilies[filteredIndex]?.familyId ?? null);
    this.applyHighlight(target, filteredIndex, true);
  }

  private scheduleSearchRebuild(): void {
    this.searchGeneration += 1;
    const generation = this.searchGeneration;
    const ownerWin = this.element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const raf = ownerWin?.requestAnimationFrame?.bind(ownerWin) ?? (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
    const cancelRaf = ownerWin?.cancelAnimationFrame?.bind(ownerWin) ?? (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);
    if (this.searchRafId !== null && cancelRaf !== null) {
      cancelRaf(this.searchRafId);
      this.searchRafId = null;
    }
    if (raf === null) {
      this.rebuildForSearch();
      return;
    }
    this.searchRafId = raf(() => {
      this.searchRafId = null;
      if (generation !== this.searchGeneration) {
        return;
      }
      this.rebuildForSearch();
    });
  }

  private cancelSearchRebuild(): void {
    this.searchGeneration += 1;
    const ownerWin = this.element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const cancelRaf = ownerWin?.cancelAnimationFrame?.bind(ownerWin) ?? (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);
    if (this.searchRafId !== null && cancelRaf !== null) {
      cancelRaf(this.searchRafId);
      this.searchRafId = null;
    }
  }

  private rebuildForSearch(): void {
    if (this.disposed || !this.popoverOpen) {
      return;
    }
    this.renderedCount = RENDER_CHUNK;
    this.filteredFamilies = filterFamilies(
      this.options.host.getSnapshot().families,
      this.query,
      this.filter
    );
    this.assignHighlight(this.fallbackHighlight());
    this.renderOptions({ preserveScroll: false });
  }

  private setFilterAndRebuild(nextFilter: FontFilter): void {
    if (this.disposed || !this.popoverOpen) {
      return;
    }
    this.cancelSearchRebuild();
    this.filter = nextFilter;
    this.updateFilterPillStates();
    this.renderedCount = RENDER_CHUNK;
    this.filteredFamilies = filterFamilies(
      this.options.host.getSnapshot().families,
      this.query,
      this.filter
    );
    this.assignHighlight(this.fallbackHighlight());
    this.renderOptions({ preserveScroll: false });
  }

  private updateFilterPillStates(): void {
    for (const entry of this.filterButtonElements) {
      const pressed = entry.value === this.filter;
      entry.element.setAttribute("aria-pressed", pressed ? "true" : "false");
      entry.element.classList.toggle("is-active", pressed);
    }
  }

  private renderOptions(renderOptions?: { readonly preserveScroll?: boolean }): void {
    const list = this.optionsListElement;
    if (list === null) {
      return;
    }
    const preserveScroll = renderOptions?.preserveScroll ?? true;
    const previousScrollTop = list.scrollTop;
    this.previewObserver?.disconnect();
    this.sentinelObserver?.disconnect();
    this.sentinelElement = null;
    list.replaceChildren();

    if (this.filteredFamilies.length === 0) {
      const empty = makeElement("div", "fm-picker-empty");
      empty.setAttribute("data-testid", "font-picker-empty");
      const activeLabel = FILTER_OPTIONS.find((option) => option.value === this.filter)?.label;
      empty.textContent =
        this.filter === "all" || activeLabel === undefined
          ? `No fonts match "${this.query}"`
          : `No fonts match "${this.query}" (${activeLabel})`;
      list.appendChild(empty);
      list.scrollTop = preserveScroll ? previousScrollTop : 0;
      this.updateActiveDescendant();
      this.updatePreviewStrip();
      return;
    }

    list.appendChild(this.createDefaultRow());

    const count = Math.min(this.renderedCount, this.filteredFamilies.length);
    for (let index = 0; index < count; index += 1) {
      const family = this.filteredFamilies[index];
      if (family === undefined) {
        continue;
      }
      const row = this.createFamilyRow(family, index);
      list.appendChild(row);
      this.previewObserver?.observe(row);
    }

    if (this.renderedCount < this.filteredFamilies.length) {
      const sentinel = makeElement("div", "fm-picker-sentinel");
      sentinel.setAttribute("aria-hidden", "true");
      this.sentinelElement = sentinel;
      list.appendChild(sentinel);
      this.sentinelObserver?.observe(sentinel);
    }

    list.scrollTop = preserveScroll ? previousScrollTop : 0;
    this.updateActiveDescendant();
    this.updatePreviewStrip();
  }

  private createDefaultRow(): HTMLElement {
    const committedId = this.getCommittedFamilyId();
    const row = makeElement("div", "fm-picker-option fm-picker-option-default");
    row.setAttribute("data-testid", "font-picker-option");
    row.setAttribute("data-family-id", "");
    row.setAttribute("data-slug", "");
    row.setAttribute("data-is-default", "true");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", committedId === null ? "true" : "false");
    row.setAttribute("id", this.defaultOptionId);
    if (this.highlightedFamilyId === null) {
      row.setAttribute("data-highlighted", "true");
    }
    const label = makeElement("span", "fm-option-name");
    label.textContent = DEFAULT_FAMILY_LABEL;
    row.appendChild(label);
    if (committedId === null) {
      row.appendChild(createIconElement("check"));
    }
    this.attachRowListeners(row, null);
    return row;
  }

  private createFamilyRow(family: FontFamilyRecord, filteredIndex: number): HTMLElement {
    const committedId = this.getCommittedFamilyId();
    const row = makeElement("div", "fm-picker-option");
    row.setAttribute("data-testid", "font-picker-option");
    row.setAttribute("data-family-id", family.familyId);
    row.setAttribute("data-slug", family.slug);
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", committedId === family.familyId ? "true" : "false");
    row.setAttribute("id", this.optionIdForFilteredIndex(filteredIndex));
    if (this.highlightedFamilyId === family.familyId) {
      row.setAttribute("data-highlighted", "true");
    }

    const specimen = makeElement("span", "fm-option-specimen");
    specimen.textContent = this.options.host.getSettings().previewText;
    const state = this.getPreviewStateSafe(family.familyId);
    if (state.kind === "ready") {
      setSpecimenFontFamily(specimen, state.cssFamily);
    }

    const name = makeElement("span", "fm-option-name");
    name.textContent = family.effectiveName;

    const meta = makeElement("span", "fm-option-meta");
    meta.textContent = familyMetaLine(family);

    row.appendChild(specimen);
    row.appendChild(name);
    row.appendChild(meta);
    if (committedId === family.familyId) {
      row.appendChild(createIconElement("check"));
    }
    this.attachRowListeners(row, family.familyId);
    return row;
  }

  private attachRowListeners(row: HTMLElement, familyId: FamilyId | null): void {
    row.addEventListener("mouseenter", () => {
      this.cancelHoverTimer();
      const hoveredId = familyId;
      this.hoverTimer = window.setTimeout(() => {
        this.hoverTimer = null;
        if (this.disposed || !this.popoverOpen) {
          return;
        }
        const filteredIndex =
          hoveredId === null
            ? -1
            : this.filteredFamilies.findIndex((family) => family.familyId === hoveredId);
        this.applyHighlight(hoveredId, filteredIndex, false);
      }, 80);
    });
    row.addEventListener("mouseleave", () => {
      this.cancelHoverTimer();
    });
    row.addEventListener("click", () => {
      this.cancelHoverTimer();
      this.commitSelection(familyId);
    });
  }

  private cancelHoverTimer(): void {
    if (this.hoverTimer !== null) {
      window.clearTimeout(this.hoverTimer);
      this.hoverTimer = null;
    }
  }

  private updateHighlightAttributes(): void {
    const list = this.optionsListElement;
    if (list === null) {
      return;
    }
    const rows = list.querySelectorAll('[data-testid="font-picker-option"]');
    rows.forEach((row) => {
      if (row.nodeType !== 1) {
        return;
      }
      const familyId = row.getAttribute("data-family-id") ?? "";
      const highlighted =
        this.highlightedFamilyId === null
          ? familyId === ""
          : familyId === this.highlightedFamilyId;
      if (highlighted) {
        row.setAttribute("data-highlighted", "true");
      } else {
        row.removeAttribute("data-highlighted");
      }
    });
  }

  private findRowByFamilyId(familyId: FamilyId | null): HTMLElement | null {
    const list = this.optionsListElement;
    if (list === null) {
      return null;
    }
    const selector =
      familyId === null
        ? '[data-testid="font-picker-option"][data-family-id=""]'
        : `[data-testid="font-picker-option"][data-family-id="${familyId}"]`;
    const row = list.querySelector(selector);
    return row !== null && row.nodeType === 1 ? (row as HTMLElement) : null;
  }

  private updateActiveDescendant(): void {
    const input = this.searchInputElement;
    if (input === null) {
      return;
    }
    if (!this.popoverOpen || this.optionsListElement === null) {
      input.setAttribute("aria-activedescendant", "");
      return;
    }
    const row = this.findRowByFamilyId(this.highlightedFamilyId);
    input.setAttribute("aria-activedescendant", row !== null ? row.id : "");
  }

  private scrollHighlightedIntoView(): void {
    const row = this.findRowByFamilyId(this.highlightedFamilyId);
    if (row !== null && typeof row.scrollIntoView === "function") {
      try {
        row.scrollIntoView({ block: "nearest" });
      } catch {
        return;
      }
    }
  }

  private updatePreviewStrip(): void {
    const specimen = this.previewSpecimenElement;
    const meta = this.previewMetaElement;
    if (specimen === null || meta === null) {
      return;
    }
    const previewText = this.options.host.getSettings().previewText;
    const highlightedId = this.highlightedFamilyId;
    const family = highlightedId !== null ? this.getFamilyById(highlightedId) : null;
    if (family !== null) {
      specimen.textContent = previewText;
      this.styleSpecimen(specimen, family);
      meta.textContent = `${family.effectiveName} · ${familyMetaLine(family)}`;
    } else {
      specimen.textContent = `${DEFAULT_FAMILY_LABEL} ${previewText}`;
      setSpecimenFontFamily(specimen, "");
      meta.textContent = "Obsidian default";
    }
  }

  private createObservers(): void {
    this.disconnectObservers();
    const list = this.optionsListElement;
    const ownerWin = this.element.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
    const IntersectionObs = ownerWin?.IntersectionObserver ?? (typeof IntersectionObserver !== "undefined" ? IntersectionObserver : null);
    if (list === null || IntersectionObs === null) {
      return;
    }
    this.previewObserver = new IntersectionObs(
      (entries) => {
        if (this.disposed) {
          return;
        }
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.target.nodeType !== 1) {
            continue;
          }
          const familyId = entry.target.getAttribute("data-family-id");
          if (familyId === null || familyId.length === 0) {
            continue;
          }
          const family = this.getFamilyById(familyId as FamilyId);
          if (family !== null) {
            this.ensurePreviewSafe(family, "normal");
          }
        }
      },
      { root: list, rootMargin: "240px" }
    );
    this.sentinelObserver = new IntersectionObs(
      (entries) => {
        if (this.disposed) {
          return;
        }
        for (const entry of entries) {
          if (
            entry.isIntersecting &&
            entry.target === this.sentinelElement &&
            this.renderedCount < this.filteredFamilies.length
          ) {
            this.renderedCount += RENDER_CHUNK;
            this.renderOptions();
            break;
          }
        }
      },
      { root: list, rootMargin: "240px" }
    );
  }

  private disconnectObservers(): void {
    if (this.previewObserver !== null) {
      this.previewObserver.disconnect();
      this.previewObserver = null;
    }
    if (this.sentinelObserver !== null) {
      this.sentinelObserver.disconnect();
      this.sentinelObserver = null;
    }
    this.sentinelElement = null;
  }

  private optionIdForFilteredIndex(filteredIndex: number): string {
    return `fm-font-picker-${this.instanceId}-option-${filteredIndex + 1}`;
  }

  private handlePreviewChange(familyId: FamilyId, state: PreviewState): void {
    if (this.disposed) {
      return;
    }
    if (this.getCommittedFamilyId() === familyId) {
      this.syncTriggerSpecimen();
      if (state.kind === "ready") {
        setSpecimenFontFamily(this.specimenElement, state.cssFamily);
      }
    }
    if (!this.popoverOpen || this.optionsListElement === null) {
      return;
    }
    const row = this.findRowByFamilyId(familyId);
    if (row !== null) {
      const specimen = row.querySelector(".fm-option-specimen");
      if (specimen !== null && specimen.nodeType === 1) {
        setSpecimenFontFamily(
          specimen as HTMLElement,
          state.kind === "ready" ? state.cssFamily : ""
        );
      }
    }
    if (this.highlightedFamilyId === familyId) {
      this.updatePreviewStrip();
      if (state.kind === "ready" && this.previewSpecimenElement !== null) {
        setSpecimenFontFamily(this.previewSpecimenElement, state.cssFamily);
      }
    }
  }
}
