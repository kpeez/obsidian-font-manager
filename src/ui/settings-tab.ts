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
}

export class FontManagerSettingsTab extends PluginSettingTab {
  private readonly hostPlugin: FontHostPlugin;
  private view: FontManagerSettingsView | null = null;

  constructor(app: App, plugin: FontHostPlugin) {
    super(app, plugin);
    this.hostPlugin = plugin;
  }

  override display(): void {
    this.view ??= new FontManagerSettingsView(this.hostPlugin.fontManagerHost);
    this.view.mount(this.containerEl);
  }

  override hide(): void {
    this.view?.dispose();
    this.view = null;
  }
}
