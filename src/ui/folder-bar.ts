import {
  type FontManagerHostPort,
  type ScanStatus,
  isAbsolutePathString
} from "../types";
import { createIconElement } from "./icons";

export interface MountedComponent {
  readonly element: HTMLElement;
  refresh(): void;
  dispose(): void;
}

let nextFolderInputId = 1;

function statusText(status: ScanStatus): string {
  switch (status.kind) {
    case "idle":
      return "Idle";
    case "pending":
      return "Waiting to scan";
    case "scanning":
      return "Scanning\u2026";
    case "done":
      return "Done";
    case "error":
      return `Failed: ${status.message}`;
  }
}

export function mountFolderBar(
  container: HTMLElement,
  host: FontManagerHostPort
): MountedComponent {
  const wrapper = document.createElement("div");
  wrapper.className = "fm-folder-bar";
  wrapper.setAttribute("data-testid", "fonts-folder-bar");
  container.appendChild(wrapper);

  const controller = new AbortController();
  const { signal } = controller;
  let disposed = false;
  let pendingOverride = false;
  let inputFocused = false;
  let lastImmediateValue: string | null = host.getSettings().fontsFolder;

  function ignoreRejection(run: () => Promise<unknown>): void {
    try {
      void Promise.resolve(run()).catch(() => undefined);
    } catch {
      return;
    }
  }

  const inputId = `fm-fonts-folder-input-${nextFolderInputId}`;
  nextFolderInputId += 1;

  const label = document.createElement("label");
  label.htmlFor = inputId;
  label.textContent = "Fonts folder";

  const input = document.createElement("input");
  input.id = inputId;
  input.type = "text";
  input.setAttribute("data-testid", "fonts-folder-input");
  input.value = host.getSettings().fontsFolder;

  const badge = document.createElement("span");
  badge.setAttribute("data-testid", "fonts-folder-path-badge");
  badge.textContent = "Desktop only";

  const statusSpan = document.createElement("span");
  statusSpan.setAttribute("data-testid", "fonts-folder-reload-state");

  function renderStatus(status: ScanStatus): void {
    statusSpan.dataset.state = status.kind;
    statusSpan.textContent = statusText(status);
  }

  function updateStatusFromHost(): void {
    const status = host.getScanStatus();
    if (pendingOverride && status.kind === "idle") {
      renderStatus({ kind: "pending" });
      return;
    }
    pendingOverride = false;
    renderStatus(status);
  }

  function updateBadge(): void {
    if (isAbsolutePathString(input.value)) {
      if (badge.parentElement !== wrapper || badge.previousElementSibling !== input) {
        input.after(badge);
      }
      return;
    }
    badge.remove();
  }

  function commitImmediate(): void {
    const value = input.value;
    lastImmediateValue = value;
    ignoreRejection(() => host.setFontsFolder(value, true));
  }

  function commitOnBlur(): void {
    const value = input.value;
    if (value === lastImmediateValue) {
      return;
    }
    lastImmediateValue = value;
    ignoreRejection(() => host.setFontsFolder(value, true));
  }

  input.addEventListener(
    "input",
    () => {
      const value = input.value;
      const wasIdle = host.getScanStatus().kind === "idle";
      ignoreRejection(() => host.setFontsFolder(value, false));
      updateBadge();
      if (wasIdle) {
        pendingOverride = true;
        renderStatus({ kind: "pending" });
      }
    },
    { signal }
  );

  input.addEventListener(
    "keydown",
    (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        commitImmediate();
      }
    },
    { signal }
  );

  input.addEventListener(
    "focus",
    () => {
      inputFocused = true;
    },
    { signal }
  );

  input.addEventListener(
    "blur",
    () => {
      inputFocused = false;
      commitOnBlur();
    },
    { signal }
  );

  let browseButton: HTMLButtonElement | null = null;
  if (host.isDesktop) {
    browseButton = document.createElement("button");
    browseButton.type = "button";
    browseButton.setAttribute("data-testid", "fonts-folder-browse");
    const browseLabel = document.createElement("span");
    browseLabel.textContent = "Browse";
    browseButton.appendChild(browseLabel);
    browseButton.addEventListener(
      "click",
      () => {
        ignoreRejection(async (): Promise<void> => {
          const path = await host.browseFontsFolder();
          if (path === null) {
            return;
          }
          input.value = path;
          lastImmediateValue = path;
          updateBadge();
          ignoreRejection(() => host.setFontsFolder(path, true));
        });
      },
      { signal }
    );
  }

  const importButton = document.createElement("button");
  importButton.type = "button";
  importButton.setAttribute("data-testid", "fonts-folder-import");
  const importLabel = document.createElement("span");
  importLabel.textContent = "Import";
  importButton.appendChild(importLabel);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.accept = ".ttf,.otf,.woff,.woff2,.ttc";
  fileInput.hidden = true;
  fileInput.style.display = "none";

  importButton.addEventListener(
    "click",
    () => {
      fileInput.click();
    },
    { signal }
  );

  fileInput.addEventListener(
    "change",
    () => {
      const files = fileInput.files;
      const selectedFiles = files === null ? [] : Array.from(files);
      ignoreRejection(async () => {
        const result = await host.importFontFiles(selectedFiles);
        const parts: string[] = [];
        if (result.imported.length > 0) {
          parts.push(`Imported ${result.imported.length}`);
        }
        if (result.skippedExisting.length > 0) {
          parts.push(`${result.skippedExisting.length} existing skipped`);
        }
        if (result.skippedUnsupported.length > 0) {
          parts.push(`${result.skippedUnsupported.length} unsupported skipped`);
        }
        if (result.failed.length > 0) {
          parts.push(`${result.failed.length} failed`);
        }
        if (parts.length > 0) {
          host.notify(`Font import: ${parts.join(", ")}.`);
        }
      });
      fileInput.value = "";
    },
    { signal }
  );

  const openButton = document.createElement("button");
  openButton.type = "button";
  openButton.setAttribute("data-testid", "fonts-folder-open");
  openButton.setAttribute("aria-label", "Open folder");
  openButton.title = "Open folder";
  openButton.appendChild(createIconElement("folder-open"));
  openButton.addEventListener(
    "click",
    () => {
      ignoreRejection(() => host.openFontsFolder());
    },
    { signal }
  );

  const reloadButton = document.createElement("button");
  reloadButton.type = "button";
  reloadButton.setAttribute("data-testid", "fonts-folder-reload");
  reloadButton.setAttribute("aria-label", "Reload fonts");
  reloadButton.title = "Reload fonts";
  reloadButton.appendChild(createIconElement("rotate-ccw"));
  reloadButton.addEventListener(
    "click",
    () => {
      ignoreRejection(() => host.reloadFonts());
    },
    { signal }
  );

  wrapper.appendChild(label);
  wrapper.appendChild(input);
  updateBadge();
  if (browseButton !== null) {
    wrapper.appendChild(browseButton);
  }
  wrapper.appendChild(importButton);
  wrapper.appendChild(fileInput);
  wrapper.appendChild(openButton);
  wrapper.appendChild(reloadButton);
  wrapper.appendChild(statusSpan);

  updateStatusFromHost();

  const unsubscribe = host.subscribeScanStatus((status) => {
    if (disposed) {
      return;
    }
    pendingOverride = false;
    renderStatus(status);
  });

  return {
    element: wrapper,
    refresh(): void {
      if (disposed) {
        return;
      }
      if (!inputFocused && (container.ownerDocument ?? document).activeElement !== input) {
        const nextFolder = host.getSettings().fontsFolder;
        input.value = nextFolder;
        lastImmediateValue = nextFolder;
      }
      updateBadge();
      pendingOverride = false;
      updateStatusFromHost();
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      unsubscribe();
      controller.abort();
      wrapper.replaceChildren();
    }
  };
}
