import { app, BrowserWindow, Menu, dialog, shell, type MenuItemConstructorOptions } from "electron";
import fs from "node:fs";
import path from "node:path";
import { findExistingJotsProject, type ProjectPaths } from "../core/project.js";
import { initJotProject } from "../core/init.js";
import { initOpenSpec, resolveBundledOpenSpecBin, resolveOpenSpecCli } from "../core/openspec.js";
import type { RunningJotServer } from "../server/index.js";
import { loadLoginShellPath } from "./shellEnv.js";
import { renderWelcomePage, type RecentProject } from "./welcome.js";

const isMac = process.platform === "darwin";

// Name the app (menu, userData folder) after the product, not the npm package
app.setName("Jot");
const MAX_RECENT = 10;
const FIRST_PORT = 47310;

interface ProjectWindow {
  window: BrowserWindow;
  server: RunningJotServer;
}

const projectWindows = new Map<string, ProjectWindow>();
let welcomeWindow: BrowserWindow | null = null;
let quitting = false;

/* ---------------- recent projects ---------------- */

function recentFile(): string {
  return path.join(app.getPath("userData"), "recent-projects.json");
}

function readRecent(): RecentProject[] {
  try {
    const list = JSON.parse(fs.readFileSync(recentFile(), "utf8")) as RecentProject[];
    return list.filter((p) => typeof p.path === "string" && fs.existsSync(p.path));
  } catch {
    return [];
  }
}

function rememberRecent(projectRoot: string): void {
  const next = [
    { path: projectRoot, name: path.basename(projectRoot), openedAt: new Date().toISOString() },
    ...readRecent().filter((p) => p.path !== projectRoot),
  ].slice(0, MAX_RECENT);
  fs.mkdirSync(path.dirname(recentFile()), { recursive: true });
  fs.writeFileSync(recentFile(), JSON.stringify(next, null, 2));
  app.addRecentDocument(projectRoot);
  buildMenu();
}

/* ---------------- OpenSpec in the terminal ---------------- */

/**
 * The bundled OpenSpec CLI is a Node script, and users may not have Node
 * installed. Write a tiny `openspec` shim that runs it with Electron's own
 * Node, and append its folder to the terminal's PATH (after the user's own,
 * so a globally installed `openspec` still wins).
 */
function installOpenSpecShim(): void {
  try {
    const binPath = resolveBundledOpenSpecBin();
    if (!binPath) return;
    const shimDir = path.join(app.getPath("userData"), "bin");
    fs.mkdirSync(shimDir, { recursive: true });
    if (process.platform === "win32") {
      fs.writeFileSync(
        path.join(shimDir, "openspec.cmd"),
        `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${binPath}" %*\r\n`
      );
    } else {
      const shimPath = path.join(shimDir, "openspec");
      fs.writeFileSync(shimPath, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${binPath}" "$@"\n`);
      fs.chmodSync(shimPath, 0o755);
    }
    process.env.JOT_TERMINAL_EXTRA_PATH = shimDir;
  } catch {
    // OpenSpec not bundled; plans stay optional
  }
}

/* ---------------- windows ---------------- */

function baseWindowOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    backgroundColor: "#ffffff",
    show: false,
    ...(isMac
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 13 } }
      : { autoHideMenuBar: true }),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };
}

/** Open http(s) links in the browser; never let the app window navigate away. */
function lockNavigation(win: BrowserWindow, allowedOrigin: string | null): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (allowedOrigin && url.startsWith(allowedOrigin)) return;
    event.preventDefault();
    if (url.startsWith("jot-action://")) {
      void handleWelcomeAction(url);
    } else if (/^https?:\/\//.test(url)) {
      void shell.openExternal(url);
    }
  });
}

function showWelcome(error?: string): void {
  const html = renderWelcomePage({
    recent: readRecent(),
    version: app.getVersion(),
    platform: process.platform,
    error,
  });
  const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

  if (welcomeWindow && !welcomeWindow.isDestroyed()) {
    void welcomeWindow.loadURL(url);
    welcomeWindow.show();
    welcomeWindow.focus();
    return;
  }

  welcomeWindow = new BrowserWindow({
    ...baseWindowOptions(),
    width: 720,
    height: 560,
    resizable: false,
    fullscreenable: false,
    backgroundColor: "#fafaf9",
    title: "jot",
  });
  lockNavigation(welcomeWindow, null);
  welcomeWindow.once("ready-to-show", () => welcomeWindow?.show());
  welcomeWindow.on("closed", () => {
    welcomeWindow = null;
  });
  void welcomeWindow.loadURL(url);
}

async function handleWelcomeAction(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.host === "new-project") {
    await promptNewProject();
  } else if (parsed.host === "open-folder") {
    await promptOpenFolder();
  } else if (parsed.host === "open-recent") {
    const target = parsed.searchParams.get("path");
    if (target) await openProject(target);
  }
}

async function promptOpenFolder(): Promise<void> {
  const parent = BrowserWindow.getFocusedWindow();
  const options: Electron.OpenDialogOptions = {
    title: "Open a project",
    buttonLabel: "Open",
    properties: ["openDirectory", "createDirectory"],
  };
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (!result.canceled && result.filePaths[0]) {
    await openProject(result.filePaths[0]);
  }
}

/** Pick (or make) a folder for a new project, set jot up in it and open it. */
async function promptNewProject(): Promise<void> {
  const parent = BrowserWindow.getFocusedWindow();
  const options: Electron.OpenDialogOptions = {
    title: "Choose a folder for the new project",
    message: "Choose an empty folder, or make one, for your new jot project.",
    buttonLabel: "Create Project Here",
    defaultPath: app.getPath("documents"),
    properties: ["openDirectory", "createDirectory", "promptToCreate"],
  };
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  const dir = !result.canceled ? result.filePaths[0] : undefined;
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    showWelcome(`Couldn't create ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  // A folder that's already part of a jot project just opens it
  await openProject(dir, { isNew: true });
}

/** Find the project's jots/ (walking up), or offer to set one up. */
async function resolveProject(dir: string, isNew = false): Promise<ProjectPaths | null> {
  const existing = findExistingJotsProject(dir);
  if (existing) return existing;

  const openspecAvailable = resolveOpenSpecCli() !== null;
  const parent = welcomeWindow ?? BrowserWindow.getFocusedWindow();
  const options: Electron.MessageBoxOptions = {
    type: "question",
    buttons: [isNew ? "Create Project" : "Set up jot", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    message: isNew ? `Create a jot project in “${path.basename(dir)}”?` : `Set up jot in “${path.basename(dir)}”?`,
    detail: `This creates a jots/ folder and the /jot-attach and /jot-plan Claude Code skills in the project.`,
    ...(openspecAvailable ? { checkboxLabel: "Also set up OpenSpec for plans", checkboxChecked: true } : {}),
  };
  const { response, checkboxChecked } = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options);
  if (response !== 0) return null;

  const result = initJotProject(dir);
  const paths = findExistingJotsProject(result.projectRoot) ?? result;
  if (openspecAvailable && checkboxChecked) {
    try {
      await initOpenSpec(paths);
    } catch (err) {
      dialog.showErrorBox("OpenSpec setup failed", err instanceof Error ? err.message : String(err));
    }
  }
  return paths;
}

async function openProject(dir: string, opts: { isNew?: boolean } = {}): Promise<void> {
  let paths: ProjectPaths | null;
  try {
    paths = await resolveProject(dir, opts.isNew);
  } catch (err) {
    showWelcome(`Couldn't open ${dir}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  if (!paths) return;

  const open = projectWindows.get(paths.projectRoot);
  if (open) {
    open.window.show();
    open.window.focus();
    welcomeWindow?.close();
    return;
  }

  let server: RunningJotServer;
  try {
    // Loaded lazily so a broken native module (node-pty) shows up as an error, not a blank app
    const { startJotServer } = await import("../server/index.js");
    server = await startJotServer({ paths, port: FIRST_PORT });
  } catch (err) {
    showWelcome(`Couldn't start jot for ${paths.projectRoot}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const win = new BrowserWindow({
    ...baseWindowOptions(),
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 520,
    title: `${path.basename(paths.projectRoot)} — jot`,
  });
  const projectRoot = paths.projectRoot;
  projectWindows.set(projectRoot, { window: win, server });
  lockNavigation(win, server.url);
  win.on("page-title-updated", (event) => event.preventDefault());
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    projectWindows.delete(projectRoot);
    void server.close();
    if (projectWindows.size === 0 && !isMac && !quitting) showWelcome();
  });

  rememberRecent(projectRoot);
  welcomeWindow?.close();
  await win.loadURL(`${server.url}/?desktop=${process.platform}`);
}

/* ---------------- menu ---------------- */

function buildMenu(): void {
  const recent = readRecent();
  const fileMenu: MenuItemConstructorOptions = {
    label: "File",
    submenu: [
      { label: "New Project…", accelerator: "CmdOrCtrl+Shift+N", click: () => void promptNewProject() },
      { label: "Open Project…", accelerator: "CmdOrCtrl+O", click: () => void promptOpenFolder() },
      {
        label: "Open Recent",
        submenu: recent.length
          ? [
              ...recent.map((p) => ({ label: p.path, click: () => void openProject(p.path) })),
              { type: "separator" as const },
              {
                label: "Clear Recent",
                click: () => {
                  fs.rmSync(recentFile(), { force: true });
                  app.clearRecentDocuments();
                  buildMenu();
                },
              },
            ]
          : [{ label: "No recent projects", enabled: false }],
      },
      { label: "Welcome", click: () => showWelcome() },
      { type: "separator" },
      {
        label: "Reveal Project in " + (isMac ? "Finder" : "File Manager"),
        click: () => {
          const focused = BrowserWindow.getFocusedWindow();
          for (const [root, entry] of projectWindows) {
            if (entry.window === focused) void shell.openPath(root);
          }
        },
      },
      { type: "separator" },
      isMac ? { role: "close" } : { role: "quit" },
    ],
  };

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    fileMenu,
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "jot on GitHub", click: () => void shell.openExternal("https://github.com/dillondesilva/jot") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------------- lifecycle ---------------- */

/** A folder passed on the command line, e.g. `jot-desktop ~/code/my-app`. */
function folderFromArgv(argv: string[]): string | null {
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (arg.startsWith("-")) continue;
    const resolved = path.resolve(arg);
    // Unpackaged (`electron .`), the app's own folder is an argument too
    if (resolved === path.resolve(app.getAppPath())) continue;
    try {
      if (fs.statSync(resolved).isDirectory()) return resolved;
    } catch {
      // not a folder
    }
  }
  return null;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv, workingDirectory) => {
    const folder = folderFromArgv(argv.map((a) => (path.isAbsolute(a) ? a : path.resolve(workingDirectory, a))));
    if (folder) {
      void openProject(folder);
    } else {
      const first = [...projectWindows.values()][0]?.window ?? welcomeWindow;
      if (first) {
        if (first.isMinimized()) first.restore();
        first.focus();
      } else {
        showWelcome();
      }
    }
  });

  // macOS: dropping a folder on the Dock icon, or File > Open Recent from the Dock menu
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    if (app.isReady()) void openProject(filePath);
  });

  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) showWelcome();
  });

  app.on("before-quit", () => {
    quitting = true;
    for (const { server } of projectWindows.values()) void server.close();
  });

  void app.whenReady().then(async () => {
    await loadLoginShellPath();
    installOpenSpecShim();
    buildMenu();

    // Start by asking whether to make a new project or open one, unless a folder was passed in
    const target = folderFromArgv(process.argv);
    if (target) {
      await openProject(target);
      if (projectWindows.size === 0 && !welcomeWindow) showWelcome();
    } else {
      showWelcome();
    }
  });
}
