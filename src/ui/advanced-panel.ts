import { FONT_ROLES } from "../types";
import type { FontManagerHostPort } from "../types";
import { FontPicker } from "./font-picker";
import type { MountedComponent } from "./library-panel";

export type { MountedComponent };

export interface AdvancedPanelOptions {
  registerPicker?(picker: FontPicker): void;
  onPickerOpen?(picker: FontPicker): void;
}

let specimenInputCounter = 0;

export function mountAdvancedPanel(
  container: HTMLElement,
  host: FontManagerHostPort,
  options?: AdvancedPanelOptions
): MountedComponent {
  let disposed = false;
  const disposers: Array<() => void> = [];
  const pickers: FontPicker[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const element = document.createElement("details");
  element.className = "fm-advanced";
  element.setAttribute("data-testid", "advanced-panel");
  element.removeAttribute("open");

  const summary = document.createElement("summary");
  summary.className = "fm-advanced-summary";
  summary.textContent = "Advanced";
  element.appendChild(summary);

  const body = document.createElement("div");
  body.className = "fm-advanced-body";
  element.appendChild(body);

  function listen(
    target: EventTarget,
    type: string,
    handler: EventListener
  ): void {
    target.addEventListener(type, handler);
    disposers.push(() => {
      target.removeEventListener(type, handler);
    });
  }

  function createToggleRow(
    testId: string,
    labelText: string,
    checked: boolean,
    onChange: (checked: boolean) => void
  ): HTMLInputElement {
    const row = document.createElement("div");
    row.className = "fm-advanced-row";
    const label = document.createElement("label");
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.setAttribute("data-testid", testId);
    toggle.checked = checked;
    listen(toggle, "change", () => {
      onChange(toggle.checked);
    });
    const labelSpan = document.createElement("span");
    labelSpan.textContent = labelText;
    label.appendChild(toggle);
    label.appendChild(labelSpan);
    row.appendChild(label);
    body.appendChild(row);
    return toggle;
  }

  const initialSettings = host.getSettings();

  const forceStyleToggle = createToggleRow(
    "force-style-toggle",
    "Force style",
    initialSettings.forceStyle,
    (checked) => {
      void host.setForceStyle(checked);
    }
  );

  for (const role of FONT_ROLES) {
    const roleLabel =
      role === "interface"
        ? "Interface"
        : role === "text"
          ? "Text"
          : "Monospace";
    const wrapper = document.createElement("div");
    wrapper.className = "fm-advanced-fallback";
    wrapper.setAttribute("data-role", role);
    body.appendChild(wrapper);

    const pickerRef: { current: FontPicker | null } = { current: null };
    const picker = new FontPicker({
      role,
      label: `${roleLabel} fallback`,
      mode: "fallback",
      host,
      onCommit: (selection) => host.setRoleSelection(role, selection),
      onOpenChange: (open) => {
        if (open && pickerRef.current !== null) {
          options?.onPickerOpen?.(pickerRef.current);
        }
      }
    });
    pickerRef.current = picker;
    pickers.push(picker);
    picker.mount(wrapper);
    options?.registerPicker?.(picker);
  }

  const emojiFallbackToggle = createToggleRow(
    "emoji-fallback-toggle",
    "Emoji fallback",
    initialSettings.emojiFallback,
    (checked) => {
      void host.setEmojiFallback(checked);
    }
  );

  const specimenRow = document.createElement("div");
  specimenRow.className = "fm-advanced-row";
  const specimenLabel = document.createElement("label");
  specimenInputCounter += 1;
  const specimenInputId = `fm-specimen-text-input-${specimenInputCounter}`;
  specimenLabel.htmlFor = specimenInputId;
  specimenLabel.textContent = "Preview text";
  const specimenInput = document.createElement("input");
  specimenInput.type = "text";
  specimenInput.id = specimenInputId;
  specimenInput.className = "fm-specimen-text-input";
  specimenInput.setAttribute("data-testid", "specimen-text-input");
  specimenInput.value = initialSettings.previewText;
  specimenRow.appendChild(specimenLabel);
  specimenRow.appendChild(specimenInput);
  body.appendChild(specimenRow);

  function clearPendingCommit(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function commitSpecimen(): void {
    if (disposed) {
      return;
    }
    clearPendingCommit();
    const value = specimenInput.value;
    void host.setPreviewText(
      value.trim().length > 0 ? value : host.getSettings().previewText
    );
  }

  listen(specimenInput, "input", () => {
    clearPendingCommit();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      commitSpecimen();
    }, 300);
  });
  listen(specimenInput, "keydown", (event) => {
    if ((event as KeyboardEvent).key === "Enter") {
      event.preventDefault();
      commitSpecimen();
    }
  });
  let specimenFocused = false;
  listen(specimenInput, "focus", () => {
    specimenFocused = true;
  });
  listen(specimenInput, "blur", () => {
    specimenFocused = false;
    commitSpecimen();
  });

  const diagnosticsPanel = document.createElement("div");
  diagnosticsPanel.className = "fm-diagnostics";
  diagnosticsPanel.setAttribute("data-testid", "diagnostics-panel");

  function createDiagnosticsRow(
    labelText: string,
    testId: string
  ): HTMLSpanElement {
    const row = document.createElement("div");
    row.className = "fm-diagnostics-row";
    const labelSpan = document.createElement("span");
    labelSpan.className = "fm-diagnostics-label";
    labelSpan.textContent = labelText;
    const valueSpan = document.createElement("span");
    valueSpan.setAttribute("data-testid", testId);
    row.appendChild(labelSpan);
    row.appendChild(valueSpan);
    diagnosticsPanel.appendChild(row);
    return valueSpan;
  }

  const loadedCountValue = createDiagnosticsRow(
    "Loaded faces",
    "diagnostics-loaded-count"
  );
  const scanCountValue = createDiagnosticsRow(
    "Scans",
    "diagnostics-scan-count"
  );
  const scanTimeValue = createDiagnosticsRow(
    "Last scan",
    "diagnostics-scan-time"
  );
  const cacheStatusValue = createDiagnosticsRow(
    "Cache",
    "diagnostics-cache-status"
  );

  function updateDiagnostics(): void {
    const diagnostics = host.getSnapshot().diagnostics;
    loadedCountValue.textContent = String(diagnostics.loadedFaceCount);
    scanCountValue.textContent = String(diagnostics.scanCount);
    scanTimeValue.textContent = `${diagnostics.lastScanMs} ms`;
    cacheStatusValue.textContent = diagnostics.cacheStatus;
  }

  updateDiagnostics();
  body.appendChild(diagnosticsPanel);

  function refresh(): void {
    if (disposed) {
      return;
    }
    const settings = host.getSettings();
    forceStyleToggle.checked = settings.forceStyle;
    emojiFallbackToggle.checked = settings.emojiFallback;
    if (!specimenFocused && (container.ownerDocument ?? document).activeElement !== specimenInput) {
      specimenInput.value = settings.previewText;
    }
    updateDiagnostics();
    for (const picker of pickers) {
      picker.refresh();
    }
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    clearPendingCommit();
    for (const disposeListener of disposers) {
      disposeListener();
    }
    disposers.length = 0;
    for (const picker of pickers) {
      picker.dispose();
    }
    pickers.length = 0;
    element.remove();
  }

  container.appendChild(element);

  return {
    element,
    refresh,
    dispose
  };
}
