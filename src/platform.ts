import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

export function platformPaths(platform = process.platform, env = process.env, home = homedir()) {
  const p = platform === "win32" ? path.win32 : path.posix;
  const local = env.LOCALAPPDATA || p.join(home, "AppData", "Local");
  const roaming = env.APPDATA || p.join(home, "AppData", "Roaming");
  return {
    support: platform === "win32" ? p.join(local, "Antigravity for Cursor") : p.join(home, "Library", "Application Support", "Antigravity for Cursor"),
    cursorUserData: platform === "win32" ? p.join(roaming, "Cursor") : p.join(home, "Library", "Application Support", "Cursor"),
    agy: platform === "win32" ? p.join(local, "agy", "bin", "agy.exe") : p.join(home, ".local", "bin", "agy"),
  };
}

export function resolveAgyExecutable(): string {
  if (process.env.AGY_PATH) return process.env.AGY_PATH;
  const candidate = platformPaths().agy;
  if (existsSync(candidate)) return candidate;
  if (process.platform === "win32") {
    try {
      const found = execFileSync("where.exe", ["agy.exe"], { encoding: "utf8", windowsHide: true }).split(/\r?\n/).find((line) => line.trim());
      if (found) return found.trim();
    } catch { /* fallback to a normal executable lookup */ }
    return "agy.exe";
  }
  try {
    const found = execFileSync("/bin/zsh", ["-lc", "command -v agy"], { encoding: "utf8" }).trim();
    if (found) return found;
  } catch { /* fallback to PATH */ }
  return "agy";
}

export function isCursorResources(candidate: string): boolean {
  return /(?:^|[\\/])(?:contents[\\/])?resources[\\/]app(?:[\\/]|$)/i.test(candidate);
}

export async function probeDirectoryWritable(directory: string): Promise<boolean> {
  const probe = path.join(directory, ".antigravity-write-probe-" + randomBytes(8).toString("hex") + ".tmp");
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(probe, "wx", 0o600);
    await handle.close();
    handle = undefined;
    await fs.unlink(probe);
    return true;
  } catch {
    await handle?.close().catch(() => undefined);
    await fs.unlink(probe).catch(() => undefined);
    return false;
  }
}

export function bundledNodePath(appRoot: string, platform = process.platform): string {
  const p = platform === "win32" ? path.win32 : path.posix;
  return p.join(appRoot, "resources", "helpers", platform === "win32" ? "node.exe" : "node");
}

export function resolveNodeExecutable(appRoot?: string): string {
  if (appRoot) {
    const bundled = bundledNodePath(appRoot);
    if (existsSync(bundled)) return bundled;
  }
  if (process.platform !== "win32") {
    try {
      const found = execFileSync("/bin/zsh", ["-lc", "command -v node"], { encoding: "utf8" }).trim();
      if (found) return found;
    } catch { /* allow the actual execution to report the missing runtime */ }
    return "node";
  }
  try {
    const candidates = execFileSync("where.exe", ["node.exe"], { encoding: "utf8", windowsHide: true })
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);
    const found = candidates.find((candidate) => existsSync(candidate));
    if (found) return found;
  } catch { /* fall through to the standard system installation */ }
  const fallback = path.win32.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe");
  return existsSync(fallback) ? fallback : "node.exe";
}

export function powershellQuote(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}

// Use OS path semantics for identity, never alter the actual path used for I/O.
export function pathIdentity(value: string, platform = process.platform): string {
  const resolved = (platform === "win32" ? path.win32 : path).resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function samePath(a: string, b: string, platform = process.platform): boolean {
  return pathIdentity(a, platform) === pathIdentity(b, platform);
}

export const cursorRestartTimeoutMs = 15_000;

export async function reserveCursorRestart(lockPath: string): Promise<boolean> {
  try {
    const lock = await fs.open(lockPath, "wx", 0o600);
    await lock.close();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  }
}

export function windowsCommandLineArgs(commandLine: string): string[] {
  const args: string[] = [];
  const token = /[ \t]+|\\*"|[^\\" \t]+|\\+/g;
  let value = "", quoted = false, started = false;
  for (const [part] of commandLine.matchAll(token)) {
    if (!quoted && /^[ \t]/.test(part)) {
      if (started) args.push(value);
      value = "";
      started = false;
      continue;
    }
    started = true;
    if (part.endsWith('"')) {
      const slashes = part.length - 1;
      value += "\\".repeat(Math.floor(slashes / 2));
      if (slashes % 2) value += '"';
      else quoted = !quoted;
    } else {
      value += part;
    }
  }
  if (started) args.push(value);
  return args;
}

export function cursorRestartCommand(options: {
  platform: NodeJS.Platform;
  appRoot: string;
  execPath: string;
  launchArgs: string[];
  workspacePath?: string;
  glass?: boolean;
}): { file: string; args: string[] } {
  const { platform, appRoot, execPath, launchArgs, workspacePath, glass } = options;
  const p = platform === "win32" ? path.win32 : path.posix;
  const args: string[] = [];
  for (const flag of ["--user-data-dir", "--extensions-dir", "--profile"]) {
    const index = launchArgs.findIndex(arg => arg === flag || arg.startsWith(flag + "="));
    if (index < 0) continue;
    const value = launchArgs[index] === flag ? launchArgs[index + 1] : launchArgs[index].slice(flag.length + 1);
    if (value && !value.startsWith("--")) args.push(flag, value);
  }
  if (glass || launchArgs.includes("--glass")) args.push("--glass");
  if (launchArgs.includes("--new-window")) args.push("--new-window");
  if (workspacePath) args.push(workspacePath);

  if (platform === "win32" && /[\\/]resources[\\/]app$/i.test(appRoot)) {
    const install = p.resolve(appRoot, "..", "..");
    const file = /^cursor\.exe$/i.test(p.basename(execPath)) && samePath(p.dirname(execPath), install, platform)
      ? execPath
      : p.join(install, "Cursor.exe");
    return { file, args };
  }
  if (platform === "darwin" && /\.app\/Contents\/Resources\/app$/.test(appRoot)) {
    return { file: "/usr/bin/open", args: ["-n", "-a", p.resolve(appRoot, "..", "..", ".."), ...(args.length ? ["--args", ...args] : [])] };
  }
  throw new Error("无法识别当前 Cursor 的安装路径。");
}

export async function scheduleCursorRestart(options: {
  appRoot: string;
  helperPath: string;
  storagePath: string;
  extensionsPath?: string;
  workspacePath?: string;
  glass: boolean;
}) {
  const pid = Number(process.env.VSCODE_PID);
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid || !processAlive(pid)) {
    throw new Error("无法识别当前 Cursor 主进程。");
  }

  const run = promisify(execFile);
  let launchArgs: string[];
  if (process.platform === "win32") {
    const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "ProcessId=' +
      pid + '" | Select-Object ExecutablePath, CommandLine | ConvertTo-Json -Compress';
    const { stdout } = await run(shell, ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 5_000 });
    const main = JSON.parse(stdout) as { ExecutablePath: string; CommandLine: string };
    const expected = cursorRestartCommand({ ...options, platform: "win32", execPath: process.execPath, launchArgs: [] });
    if (!main.ExecutablePath || !samePath(main.ExecutablePath, expected.file) || !main.CommandLine) {
      throw new Error("当前 Cursor 主进程与扩展安装路径不匹配。");
    }
    launchArgs = windowsCommandLineArgs(main.CommandLine).slice(1);
  } else if (process.platform === "darwin") {
    const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], { timeout: 5_000 });
    const bundle = path.resolve(options.appRoot, "..", "..", "..");
    if (!stdout.trimStart().startsWith(bundle + "/Contents/MacOS/")) {
      throw new Error("当前 Cursor 主进程与扩展安装路径不匹配。");
    }
    // ps flattens argv on macOS. Recover the directory values from the active
    // extension/profile paths so spaces in isolation directories survive.
    launchArgs = [];
    const flags = stdout.slice(bundle.length);
    const userData = /^(.*)\/User\/(?:profiles\/[^/]+\/)?globalStorage\/[^/]+$/.exec(options.storagePath)?.[1];
    for (const [flag, value] of [
      ["--user-data-dir", userData], ["--extensions-dir", options.extensionsPath],
    ] as const) {
      if (new RegExp("(?:^|\\s)" + flag + "(?=[=\\s]|$)").test(flags)) {
        if (!value) throw new Error("无法定位当前 Cursor 的 " + flag + " 参数。");
        launchArgs.push(flag, value);
      }
    }
    for (const flag of ["--glass", "--new-window"]) {
      if (new RegExp("(?:^|\\s)" + flag + "(?=\\s|$)").test(flags)) launchArgs.push(flag);
    }
  } else {
    throw new Error("当前系统不支持自动重启 Cursor。");
  }

  const command = cursorRestartCommand({ ...options, platform: process.platform, execPath: process.execPath, launchArgs });
  const restartDirectory = path.join(platformPaths().support, "restart");
  await fs.mkdir(restartDirectory, { recursive: true });
  await fs.access(options.helperPath);
  const bundled = bundledNodePath(options.appRoot);
  const separateNode = existsSync(bundled);
  const lockPath = path.join(restartDirectory, pid + ".lock");
  // Reserve before spawning so a late helper cannot race with the new Cursor.
  if (!await reserveCursorRestart(lockPath)) return;
  try {
    const child = spawn(separateNode ? bundled : process.execPath, [
      options.helperPath, String(pid), lockPath, command.file, ...command.args,
    ], {
      detached: true, stdio: "ignore", windowsHide: true,
      env: separateNode ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
    return child;
  } catch (error) {
    await fs.unlink(lockPath).catch(() => undefined);
    throw error;
  }
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

export async function waitForCursorExit(
  pid: number,
  timeoutMs = cursorRestartTimeoutMs,
  alive = processAlive,
): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (!alive(pid)) return true;
    await delay(Math.min(200, Math.max(0, deadline - performance.now())));
  }
  return false;
}

function identityKey(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

// A previously patched Workbench embeds its original gateway port and token.
// Adopt its existing journal/key instead of orphaning that installation on upgrade.
export function installationKey(support: string, appRoot: string, platform = process.platform): string {
  const canonical = identityKey(pathIdentity(appRoot, platform));
  if (platform !== "win32") return canonical;
  const root = path.join(support, "compatibility");
  const matches: { key: string; installed: boolean; modified: number }[] = [];
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{16}$/.test(entry.name)) continue;
      const journal = path.join(root, entry.name, "compatibility.json");
      try {
        const data = JSON.parse(readFileSync(journal, "utf8"));
        if (typeof data.appRoot !== "string" || !samePath(data.appRoot, appRoot, platform)) continue;
        matches.push({ key: entry.name, installed: data.state === "installed" || data.state === "prepared", modified: statSync(journal).mtimeMs });
      } catch { /* unrelated or incomplete journals do not block discovery */ }
    }
  } catch { /* a new installation has no journal yet */ }
  matches.sort((a, b) => Number(b.installed) - Number(a.installed) || b.modified - a.modified || a.key.localeCompare(b.key));
  return matches[0]?.key ?? canonical;
}
