import type { FontFamilyRecord, FontManagerHostPort } from "../types";
import { familyBadges, filterFamilies } from "./filter";
import { createIconElement } from "./icons";

export interface MountedComponent {
  readonly element: HTMLElement;
  refresh(): void;
  dispose(): void;
}

function cleanAliasValue(raw: string): string | null {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  return cleaned.length > 0 ? cleaned : null;
}

interface FocusedAliasState {
  readonly familyId: string;
  readonly value: string;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
}

function readSelection(input: HTMLInputElement): {
  selectionStart: number | null;
  selectionEnd: number | null;
} {
  try {
    return {
      selectionStart: input.selectionStart,
      selectionEnd: input.selectionEnd
    };
  } catch {
    return { selectionStart: null, selectionEnd: null };
  }
}

export function mountLibraryPanel(
  container: HTMLElement,
  host: FontManagerHostPort
): MountedComponent {
  let disposed = false;
  let query = "";
  let filterInput: HTMLInputElement | null = null;
  let rowDisposers: Array<() => void> = [];
  let filterDisposers: Array<() => void> = [];
  let focusedAliasState: FocusedAliasState | null = null;

  const element = document.createElement("div");
  element.className = "fm-library";
  element.setAttribute("data-testid", "font-library");

  const heading = document.createElement("h3");
  heading.className = "fm-library-heading";
  heading.textContent = "Font Library & Per-Note CSS";
  element.appendChild(heading);

  const rowsContainer = document.createElement("div");
  rowsContainer.className = "fm-library-rows";
  element.appendChild(rowsContainer);

  const emptyWarning = document.createElement("div");
  emptyWarning.className = "fm-library-empty-warning";
  emptyWarning.setAttribute("data-testid", "fonts-empty-warning");
  emptyWarning.textContent =
    "No fonts found in this folder yet. Add font files to the folder or import some, then reload.";

  function listen(
    target: EventTarget,
    type: string,
    handler: EventListener,
    bucket: Array<() => void>
  ): void {
    target.addEventListener(type, handler);
    bucket.push(() => {
      target.removeEventListener(type, handler);
    });
  }

  async function copyText(text: string, kind: string): Promise<void> {
    const ownerDoc = container.ownerDocument ?? document;
    const ownerWin = ownerDoc.defaultView;
    try {
      const clipboard = ownerWin?.navigator?.clipboard ?? navigator.clipboard;
      if (clipboard && typeof clipboard.writeText === "function") {
        await clipboard.writeText(text);
        host.notify(`Copied ${kind}`);
        return;
      }
    } catch {
      // Fall through to the textarea fallback below.
    }

    const textarea = ownerDoc.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    (ownerDoc.body ?? ownerDoc.documentElement).appendChild(textarea);
    let copied = false;
    try {
      textarea.select();
      copied =
        typeof ownerDoc.execCommand === "function"
          ? ownerDoc.execCommand("copy")
          : false;
    } catch {
      copied = false;
    } finally {
      textarea.remove();
    }

    if (copied) {
      host.notify(`Copied ${kind}`);
    } else {
      host.notify("Copy failed. Select the text and copy manually.");
    }
  }

  function createCopyButton(
    testId: string,
    label: string,
    text: string,
    kind: string
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fm-copy-button";
    button.setAttribute("data-testid", testId);
    button.appendChild(createIconElement("copy"));
    const labelSpan = document.createElement("span");
    labelSpan.textContent = label;
    button.appendChild(labelSpan);
    listen(
      button,
      "click",
      () => {
        void copyText(text, kind);
      },
      rowDisposers
    );
    return button;
  }

  function createRow(family: FontFamilyRecord): HTMLElement {
    const row = document.createElement("div");
    row.className = "fm-library-row";
    row.setAttribute("data-testid", "library-row");
    row.setAttribute("data-family-id", family.familyId);
    row.setAttribute("data-slug", family.slug);

    const nameSpan = document.createElement("span");
    nameSpan.className = "fm-library-row-name";
    nameSpan.setAttribute("data-testid", "library-row-name");
    nameSpan.textContent = family.effectiveName;
    row.appendChild(nameSpan);

    const aliasInput = document.createElement("input");
    aliasInput.type = "text";
    aliasInput.className = "fm-library-alias-input";
    aliasInput.setAttribute("data-testid", "library-alias-input");
    aliasInput.setAttribute(
      "aria-label",
      `Custom CSS name for ${family.effectiveName}`
    );
    const initialValue = family.customName ?? family.effectiveName;
    aliasInput.value = initialValue;
    let lastCommitted: string | null = cleanAliasValue(initialValue);
    const commitAlias = (): void => {
      if (aliasInput.parentElement === null) {
        // The row is being torn down by a rebuild; a blur caused by the
        // removal must not commit the in-progress edit.
        return;
      }
      const cleaned = cleanAliasValue(aliasInput.value);
      if (cleaned === lastCommitted) {
        return;
      }
      lastCommitted = cleaned;
      void host.setFamilyAlias(family.familyId, { customName: cleaned });
    };
    listen(
      aliasInput,
      "keydown",
      (event) => {
        if ((event as KeyboardEvent).key === "Enter") {
          event.preventDefault();
          commitAlias();
        }
      },
      rowDisposers
    );
    listen(
      aliasInput,
      "focus",
      () => {
        const selection = readSelection(aliasInput);
        focusedAliasState = {
          familyId: family.familyId,
          value: aliasInput.value,
          selectionStart: selection.selectionStart,
          selectionEnd: selection.selectionEnd
        };
      },
      rowDisposers
    );
    listen(
      aliasInput,
      "input",
      () => {
        if (focusedAliasState?.familyId === family.familyId) {
          const selection = readSelection(aliasInput);
          focusedAliasState = {
            familyId: family.familyId,
            value: aliasInput.value,
            selectionStart: selection.selectionStart,
            selectionEnd: selection.selectionEnd
          };
        }
      },
      rowDisposers
    );
    listen(
      aliasInput,
      "blur",
      () => {
        if (focusedAliasState?.familyId === family.familyId) {
          focusedAliasState = null;
        }
        commitAlias();
      },
      rowDisposers
    );
    row.appendChild(aliasInput);

    const badgesSpan = document.createElement("span");
    badgesSpan.className = "fm-library-row-badges";
    badgesSpan.setAttribute("data-testid", "library-row-badges");
    badgesSpan.textContent = familyBadges(family).join(" · ");
    row.appendChild(badgesSpan);

    row.appendChild(
      createCopyButton(
        "copy-frontmatter-button",
        "Frontmatter",
        `cssclasses: [font-${family.slug}]`,
        "frontmatter snippet"
      )
    );
    row.appendChild(
      createCopyButton(
        "copy-css-class-button",
        "CSS class",
        `.font-${family.slug}`,
        "CSS class"
      )
    );
    const escapedFamilyName = family.effectiveName.replace(/"/g, '\\"');
    row.appendChild(
      createCopyButton(
        "copy-font-family-button",
        "CSS family",
        `"${escapedFamilyName}"`,
        "CSS family"
      )
    );

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "fm-switch";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.setAttribute("data-testid", "library-load-per-note-toggle");
    toggle.checked = family.loadForPerNote;
    listen(
      toggle,
      "change",
      () => {
        void host.setFamilyAlias(family.familyId, {
          loadForPerNote: toggle.checked
        });
      },
      rowDisposers
    );
    const toggleText = document.createElement("span");
    toggleText.textContent = "Load for per-note CSS";
    toggleLabel.appendChild(toggle);
    toggleLabel.appendChild(toggleText);
    row.appendChild(toggleLabel);

    return row;
  }

  function render(): void {
    if (disposed) {
      return;
    }
    const snapshot = host.getSnapshot();
    const families = snapshot.families;

    // Capture alias-input focus so it can be restored after the rebuild.
    let focusedFamilyId: string | null = null;
    let focusedValue: string | null = null;
    let focusedSelectionStart: number | null = null;
    let focusedSelectionEnd: number | null = null;
    const active = (container.ownerDocument ?? document).activeElement;
    if (
      active !== null &&
      active.tagName === "INPUT" &&
      active.getAttribute("data-testid") === "library-alias-input"
    ) {
      const activeInput = active as HTMLInputElement;
      const activeRow = active.closest("[data-family-id]");
      focusedFamilyId =
        activeRow !== null ? activeRow.getAttribute("data-family-id") : null;
      focusedValue = activeInput.value;
      const activeSelection = readSelection(activeInput);
      focusedSelectionStart = activeSelection.selectionStart;
      focusedSelectionEnd = activeSelection.selectionEnd;
    } else if (focusedAliasState !== null) {
      focusedFamilyId = focusedAliasState.familyId;
      focusedValue = focusedAliasState.value;
      focusedSelectionStart = focusedAliasState.selectionStart;
      focusedSelectionEnd = focusedAliasState.selectionEnd;
    }

    for (const disposeRowListener of rowDisposers) {
      disposeRowListener();
    }
    rowDisposers = [];
    rowsContainer.replaceChildren();

    const shouldShowFilter = families.length > 10;
    if (shouldShowFilter) {
      if (filterInput === null) {
        filterInput = document.createElement("input");
        filterInput.type = "text";
        filterInput.className = "fm-library-filter-input";
        filterInput.setAttribute("data-testid", "library-filter-input");
        filterInput.placeholder = "Filter library…";
        const createdFilterInput = filterInput;
        listen(
          createdFilterInput,
          "input",
          () => {
            query = createdFilterInput.value;
            render();
          },
          filterDisposers
        );
        element.insertBefore(filterInput, rowsContainer);
      }
      if (filterInput.value !== query) {
        filterInput.value = query;
      }
    } else if (filterInput !== null) {
      for (const disposeFilterListener of filterDisposers) {
        disposeFilterListener();
      }
      filterDisposers = [];
      filterInput.remove();
      filterInput = null;
    }

    if (families.length === 0) {
      if (emptyWarning.parentElement !== element) {
        element.appendChild(emptyWarning);
      }
    } else {
      emptyWarning.remove();
      const displayed = shouldShowFilter
        ? filterFamilies(families, query, "all")
        : families;
      for (const family of displayed) {
        rowsContainer.appendChild(createRow(family));
      }
    }

    if (focusedFamilyId !== null) {
      let restored = false;
      for (const rowElement of Array.from(rowsContainer.children)) {
        if (rowElement.getAttribute("data-family-id") !== focusedFamilyId) {
          continue;
        }
        const restoredInput = rowElement.querySelector(
          "input[data-testid='library-alias-input']"
        ) as HTMLInputElement | null;
        if (restoredInput !== null) {
          if (focusedValue !== null && focusedValue.trim().length > 0) {
            restoredInput.value = focusedValue;
          }
          restoredInput.focus();
          try {
            if (
              focusedSelectionStart !== null &&
              focusedSelectionEnd !== null
            ) {
              restoredInput.setSelectionRange(
                focusedSelectionStart,
                focusedSelectionEnd
              );
            }
          } catch {
            // Selection restore is best-effort (some input types reject it).
          }
          focusedAliasState = {
            familyId: focusedFamilyId,
            value: restoredInput.value,
            selectionStart: focusedSelectionStart,
            selectionEnd: focusedSelectionEnd
          };
          restored = true;
        }
        break;
      }
      if (!restored) {
        focusedAliasState = null;
      }
    }
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const disposeRowListener of rowDisposers) {
      disposeRowListener();
    }
    rowDisposers = [];
    for (const disposeFilterListener of filterDisposers) {
      disposeFilterListener();
    }
    filterDisposers = [];
    focusedAliasState = null;
    rowsContainer.replaceChildren();
    emptyWarning.remove();
    if (filterInput !== null) {
      filterInput.remove();
      filterInput = null;
    }
    element.remove();
  }

  render();
  container.appendChild(element);

  return {
    element,
    refresh: render,
    dispose
  };
}
