import { Plugin } from "obsidian";
import { parsePluginSettings } from "./settings";
import type { PluginSettings } from "./types";

export default class FontManagerPlugin extends Plugin {
  settings: PluginSettings = parsePluginSettings(null);

  async onload(): Promise<void> {
    const raw: unknown = await this.loadData();
    this.settings = parsePluginSettings(raw);
  }

  onunload(): void {
    // Cleanup implemented in Layer 3.
  }
}
