import { PluginSettingTab, type App, type Plugin } from "obsidian";
import type { FontManagerHostPort } from "../types";
import { FontManagerSettingsView } from "./settings-view";

/**
 * The plugin surface the settings tab needs.
 *
 * Extending Plugin lets the tab hand the real plugin to
 * PluginSettingTab's constructor (app, plugin) with no cast. The
 * concrete plugin class exposes its host as `fontManagerHost`. The
 * installed typings declare no `plugin` field on PluginSettingTab, so
 * the tab keeps its own reference to the plugin.
 */
export interface FontHostPlugin extends Plugin {
  readonly fontManagerHost: FontManagerHostPort;
  attachSettingsWindow?(win: Window | null): void;
  detachSettingsWindow?(win: Window | null): void;
}

export class FontManagerSettingsTab extends PluginSettingTab {
  private readonly hostPlugin: FontHostPlugin;
  private view: FontManagerSettingsView | null = null;
  private attachedWindow: Window | null = null;

  constructor(app: App, plugin: FontHostPlugin) {
    super(app, plugin);
    this.hostPlugin = plugin;
  }

  override getSettingDefinitions() {
    return [];
  }

  override display(): void {
    const ownerWin = this.containerEl.ownerDocument?.defaultView ?? null;
    if (ownerWin !== null && ownerWin !== this.attachedWindow) {
      if (this.attachedWindow !== null) {
        this.hostPlugin.detachSettingsWindow?.(this.attachedWindow);
      }
      this.attachedWindow = ownerWin;
      this.hostPlugin.attachSettingsWindow?.(ownerWin);
    }
    if (this.view === null) {
      this.containerEl.empty();
      this.view = new FontManagerSettingsView(this.hostPlugin.fontManagerHost);
      this.view.mount(this.containerEl);
    } else {
      this.view.refresh();
    }
  }

  override hide(): void {
    this.view?.dispose();
    this.view = null;
    if (this.attachedWindow !== null) {
      this.hostPlugin.detachSettingsWindow?.(this.attachedWindow);
      this.attachedWindow = null;
    }
  }
}
