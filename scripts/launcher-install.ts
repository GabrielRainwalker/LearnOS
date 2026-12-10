/**
 * S-202 — `npm run launcher:install` / `npm run launcher:uninstall`.
 *
 * Windows: "Learning_OS.lnk" on the Desktop and in the Start menu, pointing at
 * the PowerShell launcher with the original mark (`launcher/learning-os.ico`).
 * macOS/Linux: one `.command` or `.desktop` file that starts the web server
 * (which writes the instance file) and lets it open the browser. No tray there.
 *
 * The layout is a pure function of the injected paths, and the writer is
 * injectable: CI cannot run PowerShell's `WScript.Shell`, so the test writes a
 * placeholder file into a temp Desktop/Start menu instead.
 *
 * No key is read or written here. The shortcut never carries a token; the
 * launcher reads it from `<data>/web-instance.json` at run time.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The Windows shortcut name, identical on the Desktop and in the Start menu. */
export const WINDOWS_SHORTCUT_NAME = "Learning_OS.lnk";
export const MACOS_LAUNCHER_NAME = "Learning_OS.command";
export const LINUX_LAUNCHER_NAME = "learning-os.desktop";

/** One shortcut to create. The writer decides how the platform stores it. */
export interface ShortcutSpec {
  path: string;
  target: string;
  args: string[];
  workingDirectory: string;
  icon: string;
  description: string;
}

export type ShortcutWriter = (spec: ShortcutSpec) => void;

export interface LauncherOptions {
  repoRoot: string;
  platform?: NodeJS.Platform | undefined;
  env?: NodeJS.ProcessEnv | undefined;
  /** Injected for tests; defaults to the current user's home. */
  home?: string | undefined;
  desktopDir?: string | undefined;
  startMenuDir?: string | undefined;
  writeShortcut?: ShortcutWriter | undefined;
}

export interface ShortcutPaths {
  desktop: string;
  /** `null` off Windows: those platforms get one launcher file, no tray. */
  startMenu: string | null;
}

export interface LauncherInstallResult {
  files: string[];
}

export interface LauncherUninstallResult {
  removed: string[];
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function homeDirectory(options: LauncherOptions): string {
  if (options.home !== undefined) return options.home;
  const env = options.env ?? process.env;
  return nonEmpty(env["USERPROFILE"]) ?? nonEmpty(env["HOME"]) ?? homedir();
}

/**
 * Where the shortcuts live. Windows has both the Desktop and the Start menu;
 * macOS and Linux only the Desktop launcher the spec names.
 */
export function shortcutPaths(options: LauncherOptions): ShortcutPaths {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = homeDirectory(options);

  if (platform === "win32") {
    const desktopDir = options.desktopDir ?? join(home, "Desktop");
    const appData = nonEmpty(env["APPDATA"]) ?? join(home, "AppData", "Roaming");
    const startMenuDir = options.startMenuDir ?? join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
    return {
      desktop: join(desktopDir, WINDOWS_SHORTCUT_NAME),
      startMenu: join(startMenuDir, WINDOWS_SHORTCUT_NAME),
    };
  }

  const desktopDir = options.desktopDir ?? join(home, "Desktop");
  const name = platform === "darwin" ? MACOS_LAUNCHER_NAME : LINUX_LAUNCHER_NAME;
  return { desktop: join(desktopDir, name), startMenu: null };
}

function launcherFiles(options: LauncherOptions): { script: string; icon: string } {
  const root = resolve(options.repoRoot);
  return {
    script: join(root, "launcher", "learning-os.ps1"),
    icon: join(root, "launcher", "learning-os.ico"),
  };
}

function windowsPowerShell(env: NodeJS.ProcessEnv): string {
  const systemRoot = nonEmpty(env["SystemRoot"]) ?? nonEmpty(env["SYSTEMROOT"]);
  if (systemRoot === undefined) return "powershell.exe";
  return join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/**
 * The exact shortcuts `install` creates. Windows runs the launcher through
 * PowerShell (the same command line the spec documents); macOS/Linux run Node
 * directly, so the server itself performs steps 1 and 2.
 */
function plannedShortcuts(options: LauncherOptions, paths: ShortcutPaths): ShortcutSpec[] {
  const platform = options.platform ?? process.platform;
  const root = resolve(options.repoRoot);
  const { script, icon } = launcherFiles(options);

  if (platform === "win32") {
    const env = options.env ?? process.env;
    const spec: ShortcutSpec = {
      path: paths.desktop,
      target: windowsPowerShell(env),
      args: ["-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", script],
      workingDirectory: root,
      icon,
      description: "Learning_OS",
    };
    return paths.startMenu === null ? [spec] : [spec, { ...spec, path: paths.startMenu }];
  }

  return [
    {
      path: paths.desktop,
      target: process.execPath,
      args: ["--import", "tsx", join(root, "web", "server.ts"), "--open"],
      workingDirectory: root,
      icon,
      description: "Learning_OS",
    },
  ];
}

function quotePowerShell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** One Windows command line: only an argument with whitespace needs quotes. */
function windowsArguments(args: readonly string[]): string {
  return args.map((argument) => (/\s/.test(argument) ? `"${argument}"` : argument)).join(" ");
}

/** The real Windows writer: `WScript.Shell.CreateShortcut`, through PowerShell. */
function writeWindowsShortcut(spec: ShortcutSpec): void {
  const script = [
    "$shell = New-Object -ComObject WScript.Shell",
    `$shortcut = $shell.CreateShortcut(${quotePowerShell(spec.path)})`,
    `$shortcut.TargetPath = ${quotePowerShell(spec.target)}`,
    `$shortcut.Arguments = ${quotePowerShell(windowsArguments(spec.args))}`,
    `$shortcut.WorkingDirectory = ${quotePowerShell(spec.workingDirectory)}`,
    `$shortcut.IconLocation = ${quotePowerShell(spec.icon)}`,
    `$shortcut.Description = ${quotePowerShell(spec.description)}`,
    "$shortcut.Save()",
  ].join("; ");
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { stdio: "ignore", windowsHide: true },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`powershell could not create '${spec.path}'`);
}

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function unixLauncherText(spec: ShortcutSpec): string {
  const command = [quoteShell(spec.target), ...spec.args.map(quoteShell)].join(" ");
  if (spec.path.endsWith(".command")) {
    return `#!/bin/sh\n# Learning_OS — starts the local web server and opens the browser.\ncd ${quoteShell(spec.workingDirectory)}\nexec ${command}\n`;
  }
  // A .desktop file: the Exec value is one line, quoted arguments included.
  const exec = [spec.target, ...spec.args].map((argument) => `"${argument.replaceAll('"', '\\"')}"`).join(" ");
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=Learning_OS",
    "Comment=Learning_OS — tutor local",
    `Exec=${exec}`,
    `Path=${spec.workingDirectory}`,
    `Icon=${spec.icon}`,
    "Terminal=false",
    "Categories=Education;",
    "",
  ].join("\n");
}

/** The real macOS/Linux writer: a plain launcher file, executable. */
function writeUnixLauncher(spec: ShortcutSpec): void {
  writeFileSync(spec.path, unixLauncherText(spec), { encoding: "utf8", mode: 0o755 });
}

function defaultWriter(spec: ShortcutSpec): void {
  mkdirSync(dirname(spec.path), { recursive: true });
  if (spec.path.endsWith(".lnk")) writeWindowsShortcut(spec);
  else writeUnixLauncher(spec);
}

/** Creates the shortcuts; returns every path that was written. */
export function installLauncher(options: LauncherOptions): LauncherInstallResult {
  const specs = plannedShortcuts(options, shortcutPaths(options));
  const write = options.writeShortcut ?? defaultWriter;
  for (const spec of specs) {
    mkdirSync(dirname(spec.path), { recursive: true });
    write(spec);
  }
  return { files: specs.map((spec) => spec.path) };
}

/** Removes exactly the shortcuts `installLauncher` would create. */
export function uninstallLauncher(options: LauncherOptions): LauncherUninstallResult {
  const removed: string[] = [];
  for (const spec of plannedShortcuts(options, shortcutPaths(options))) {
    if (!existsSync(spec.path)) continue;
    rmSync(spec.path, { force: true });
    removed.push(spec.path);
  }
  return { removed };
}

function repoRoot(): string {
  return resolve(fileURLToPath(new URL("../", import.meta.url)));
}

async function main(argv: readonly string[]): Promise<void> {
  const options: LauncherOptions = { repoRoot: repoRoot(), platform: process.platform, env: process.env };
  if (argv.includes("--uninstall")) {
    const { removed } = uninstallLauncher(options);
    if (removed.length === 0) process.stdout.write("Learning_OS: nenhum atalho para remover.\n");
    else process.stdout.write(`Learning_OS: atalhos removidos:\n${removed.join("\n")}\n`);
    return;
  }
  const { files } = installLauncher(options);
  process.stdout.write(`Learning_OS: atalhos criados:\n${files.join("\n")}\n`);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "failed to install the launcher";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
