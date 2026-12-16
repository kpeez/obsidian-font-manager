import { FONT_ROLES, type FontManagerHostPort, type FontRole } from "../types";
import { mountAdvancedPanel } from "./advanced-panel";
import { FontPicker } from "./font-picker";
import { mountFolderBar } from "./folder-bar";
import { mountLibraryPanel } from "./library-panel";
import { mountOnboarding, type MountedComponent } from "./onboarding";

const ROLE_LABELS: Readonly<Record<FontRole, string>> = {
  interface: "Interface",
  text: "Text",
  monospace: "Monospace"
};

/**
 * Settings content, mounted once per mount() call.
 *
 * Sections mount in a fixed order and are refreshed in place afterwards;
 * refresh() never rebuilds the DOM. All pickers (the primary role pickers
 * and the fallback pickers the advanced panel registers) share one rule:
 * opening one closes every other.
 */
export class FontManagerSettingsView {
  private container: HTMLElement | null = null;
  private onboarding: MountedComponent | null = null;
  private folderBar: MountedComponent | null = null;
  private rolesSection: HTMLElement | null = null;
  private library: MountedComponent | null = null;
  private advanced: MountedComponent | null = null;
  private readonly pickers = new Set<FontPicker>();
  private readonly unsubscribes: Array<() => void> = [];

  constructor(private readonly host: FontManagerHostPort) {}

  mount(container: HTMLElement): void {
    if (this.container !== null) {
      return;
    }
    this.container = container;
    container.classList.add("font-manager-settings");

    this.onboarding = mountOnboarding(container, this.host);
    this.folderBar = mountFolderBar(container, this.host);
    this.rolesSection = this.mountRolesSection(container);
    this.library = mountLibraryPanel(container, this.host);
    this.advanced = mountAdvancedPanel(container, this.host, {
      registerPicker: (picker) => {
        this.pickers.add(picker);
      },
      onPickerOpen: (picker) => {
        this.closeOtherPickers(picker);
      }
    });

    this.unsubscribes.push(
      this.host.subscribeLibrary(() => {
        this.refresh();
      }),
      this.host.subscribeScanStatus(() => {
        this.refresh();
      })
    );
  }

  refresh(): void {
    this.onboarding?.refresh();
    this.folderBar?.refresh();
    for (const picker of [...this.pickers]) {
      picker.refresh();
    }
    this.library?.refresh();
    this.advanced?.refresh();
  }

  dispose(): void {
    const container = this.container;
    if (container === null) {
      return;
    }
    this.container = null;

    for (const unsubscribe of this.unsubscribes.splice(0)) {
      unsubscribe();
    }

    const pickers = [...this.pickers];
    this.pickers.clear();
    for (const picker of pickers) {
      picker.dispose();
    }

    const onboarding = this.onboarding;
    const folderBar = this.folderBar;
    const rolesSection = this.rolesSection;
    const library = this.library;
    const advanced = this.advanced;
    this.onboarding = null;
    this.folderBar = null;
    this.rolesSection = null;
    this.library = null;
    this.advanced = null;

    advanced?.dispose();
    library?.dispose();
    folderBar?.dispose();
    onboarding?.dispose();

    advanced?.element.remove();
    library?.element.remove();
    rolesSection?.remove();
    folderBar?.element.remove();
    onboarding?.element.remove();

    container.classList.remove("font-manager-settings");
  }

  private mountRolesSection(container: HTMLElement): HTMLElement {
    const section = document.createElement("section");
    const heading = document.createElement("h2");
    heading.className = "fm-section-heading";
    heading.textContent = "Fonts by role";
    section.appendChild(heading);
    container.appendChild(section);

    for (const role of FONT_ROLES) {
      const pickerRef: { current: FontPicker | null } = { current: null };
      const picker = new FontPicker({
        role,
        label: ROLE_LABELS[role],
        mode: "primary",
        host: this.host,
        onCommit: (sel) => this.host.setRoleSelection(role, sel),
        onOpenChange: (open) => {
          if (open && pickerRef.current !== null) {
            this.closeOtherPickers(pickerRef.current);
          }
        }
      });
      pickerRef.current = picker;
      this.pickers.add(picker);
      picker.mount(section);
    }
    return section;
  }

  private closeOtherPickers(openPicker: FontPicker): void {
    for (const picker of [...this.pickers]) {
      if (picker !== openPicker) {
        picker.close();
      }
    }
  }
}
