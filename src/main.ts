import {
  FileSystemAdapter,
  Notice,
  Platform,
  Plugin,
  normalizePath
} from "obsidian";
import { StyleSheetManager } from "./css/engine";
import { ActiveFontLoader, PreviewFontLoader } from "./fonts/loader";
import { expandHome, loadFsPromises } from "./fonts/node-gate";
import { FontScanner } from "./fonts/scanner";
import { DEFAULT_FONTS_FOLDER, parsePluginSettings } from "./settings";
import {
  classifyFolderPath,
  type FontManagerHostPort,
  type PluginSettings
} from "./types";
import { PluginController } from "./plugin-controller";
import { FontManagerSettingsTab, type FontHostPlugin } from "./ui/settings-tab";

interface ElectronDialogLike {
  showOpenDialog(options: {
    properties: string[];
    title?: string;
  }): Promise<{ canceled: boolean; filePaths: string[] }>;
}

interface ElectronShellLike {
  openPath(path: string): Promise<string>;
}

interface ElectronModuleLike {
  shell?: ElectronShellLike;
  remote?: {
    dialog?: ElectronDialogLike;
  };
}

interface InternalSettingApi {
  open?: () => void;
  openTabById?: (id: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function loadDesktopModule(name: string): unknown {
  if (!Platform.isDesktopApp) {
    return null;
  }
  try {
    const req: unknown =
      typeof window !== "undefined" && "require" in window
        ? (window as { require?: unknown }).require
        : typeof require === "function"
          ? require
          : undefined;
    if (typeof req !== "function") {
      return null;
    }
    return (req as (id: string) => unknown)(name);
  } catch {
    return null;
  }
}

function loadElectron(): ElectronModuleLike | null {
  const mod = loadDesktopModule("electron");
  if (!isRecord(mod)) {
    return null;
  }
  return mod;
}

function loadElectronRemoteDialog(): ElectronDialogLike | null {
  const electron = loadElectron();
  if (electron?.remote?.dialog && typeof electron.remote.dialog.showOpenDialog === "function") {
    return electron.remote.dialog;
  }
  const remote = loadDesktopModule("@electron/remote");
  if (isRecord(remote) && isRecord(remote.dialog) && typeof remote.dialog.showOpenDialog === "function") {
    return remote.dialog as unknown as ElectronDialogLike;
  }
  return null;
}

function toVaultRelativeIfInside(selectedPath: string, vaultBasePath: string | null): string {
  if (vaultBasePath === null) {
    return selectedPath;
  }
  const normSelected = selectedPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const normBase = vaultBasePath.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normSelected === normBase) {
    return DEFAULT_FONTS_FOLDER;
  }
  if (normSelected.startsWith(`${normBase}/`)) {
    return normalizePath(normSelected.slice(normBase.length + 1));
  }
  return selectedPath;
}

export default class FontManagerPlugin extends Plugin implements FontHostPlugin {
  private scanner!: FontScanner;
  private controller!: PluginController;
  private activeWatchedFolder: string | null = null;
  private readonly workspaceWindows = new Set<Window>();

  get fontManagerHost(): FontManagerHostPort {
    return this.controller;
  }

  attachSettingsWindow(win: Window | null): void {
    if (win === null || (typeof window !== "undefined" && win === window)) {
      return;
    }
    void this.controller?.attachWindow(win);
  }

  detachSettingsWindow(win: Window | null): void {
    if (
      win === null ||
      (typeof window !== "undefined" && win === window) ||
      this.workspaceWindows.has(win)
    ) {
      return;
    }
    void this.controller?.detachWindow(win);
  }

  async onload(): Promise<void> {
    const raw: unknown = await this.loadData();
    const initialSettings: PluginSettings = parsePluginSettings(raw);
    const manifestDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;

    this.scanner = new FontScanner({
      app: this.app,
      manifestDir,
      isDesktop: Platform.isDesktopApp,
      onWarning: (message) => {
        console.warn(`[font-manager] ${message}`);
      }
    });

    const readBinary = (source: Parameters<FontScanner["readFaceBinary"]>[0]): Promise<ArrayBuffer> =>
      this.scanner.readFaceBinary(source);

    const activeLoader = new ActiveFontLoader({
      readBinary,
      window: typeof window !== "undefined" ? window : null
    });
    const previewLoader = new PreviewFontLoader({
      readBinary,
      window: typeof window !== "undefined" ? window : null
    });
    const styleManager = new StyleSheetManager();

    this.controller = new PluginController({
      initialSettings,
      isDesktop: Platform.isDesktopApp,
      storage: {
        save: async (next: PluginSettings) => {
          await this.saveData(next);
        }
      },
      scanner: {
        scan: async ({ fontsFolder }) => {
          const snapshot = await this.scanner.scan(
            fontsFolder,
            {},
            undefined,
            (updated) => {
              void this.controller.applyExternalSnapshot(updated);
            }
          );
          this.refreshWatcher(fontsFolder);
          return snapshot;
        }
      },
      activeLoader,
      previewLoader,
      styleManager,
      platform: {
        isDesktop: Platform.isDesktopApp,
        browseFontsFolder: () => this.browseFontsFolder(),
        openFontsFolder: () => this.openFontsFolder(),
        importFontFiles: (files) =>
          this.scanner.importFiles(this.controller.getSettings().fontsFolder, files),
        notify: (message) => {
          new Notice(message);
        }
      }
    });

    this.addSettingTab(new FontManagerSettingsTab(this.app, this));

    this.addCommand({
      id: "reload-fonts",
      name: "Reload custom fonts",
      callback: () => {
        void this.controller.reloadFonts().then(() => {
          new Notice("Fonts reloaded.");
        });
      }
    });

    this.addCommand({
      id: "open-settings",
      name: "Open settings",
      callback: () => {
        const settingApi = (this.app as unknown as { setting?: InternalSettingApi }).setting;
        settingApi?.open?.();
        settingApi?.openTabById?.(this.manifest.id);
      }
    });

    this.registerEvent(
      this.app.workspace.on("window-open", (_workspaceWindow, win) => {
        this.workspaceWindows.add(win);
        void this.controller.attachWindow(win);
      })
    );
    this.registerEvent(
      this.app.workspace.on("window-close", (_workspaceWindow, win) => {
        this.workspaceWindows.delete(win);
        void this.controller.detachWindow(win);
      })
    );

    this.app.workspace.onLayoutReady(() => {
      void this.controller.initialize();
    });
  }

  onunload(): void {
    this.activeWatchedFolder = null;
    this.workspaceWindows.clear();
    this.scanner?.dispose();
    this.controller?.dispose();
  }

  private refreshWatcher(fontsFolder: string): void {
    if (this.activeWatchedFolder === fontsFolder) {
      return;
    }
    this.activeWatchedFolder = fontsFolder;
    this.scanner.startWatching(fontsFolder, {}, (updated) => {
      void this.controller.applyExternalSnapshot(updated);
    });
  }

  private getVaultBasePath(): string | null {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    return null;
  }

  private async browseFontsFolder(): Promise<string | null> {
    if (!Platform.isDesktopApp) {
      new Notice("Browsing OS folders is available on desktop. Enter a vault path or use import.");
      return null;
    }
    const dialog = loadElectronRemoteDialog();
    if (dialog === null) {
      new Notice("Folder picker is unavailable in this Obsidian build. Type a folder path instead.");
      return null;
    }
    try {
      const result = await dialog.showOpenDialog({
        title: "Select fonts folder",
        properties: ["openDirectory", "createDirectory"]
      });
      if (result.canceled || result.filePaths.length === 0) {
        return null;
      }
      const chosen = result.filePaths[0];
      if (!chosen) {
        return null;
      }
      return toVaultRelativeIfInside(chosen, this.getVaultBasePath());
    } catch {
      new Notice("Could not open folder picker.");
      return null;
    }
  }

  private async openFontsFolder(): Promise<void> {
    if (!Platform.isDesktopApp) {
      new Notice("Opening folders in the file manager is available on desktop.");
      return;
    }
    const shell = loadElectron()?.shell;
    if (typeof shell?.openPath !== "function") {
      new Notice("Cannot open folders on this platform.");
      return;
    }
    const configured = this.controller.getSettings().fontsFolder.trim();
    const classified = classifyFolderPath(configured);

    let targetPath: string | null = null;
    if (classified !== null && classified.kind === "absolute") {
      targetPath = expandHome(classified.path);
      const fsPromises = loadFsPromises();
      if (fsPromises !== null && "mkdir" in fsPromises && typeof (fsPromises as { mkdir?: unknown }).mkdir === "function") {
        try {
          await (fsPromises as unknown as { mkdir: (p: string, o: { recursive: boolean }) => Promise<unknown> }).mkdir(
            targetPath,
            { recursive: true }
          );
        } catch {
          // Directory may already exist or be read-only.
        }
      }
    } else {
      const vaultRel = classified !== null ? classified.path : DEFAULT_FONTS_FOLDER;
      try {
        await this.app.vault.adapter.mkdir(vaultRel);
      } catch {
        // Directory may already exist.
      }
      const basePath = this.getVaultBasePath();
      if (basePath !== null) {
        targetPath = `${basePath.replace(/[\\/]+$/, "")}/${vaultRel}`;
      }
    }

    if (targetPath === null) {
      new Notice("Could not resolve the fonts folder path.");
      return;
    }
    const errorMessage = await shell.openPath(targetPath);
    if (typeof errorMessage === "string" && errorMessage.length > 0) {
      new Notice(`Could not open folder: ${errorMessage}`);
    }
  }
}
