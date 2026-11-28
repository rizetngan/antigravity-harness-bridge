import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { platformPaths, isCursorResources, powershellQuote, probeDirectoryWritable, bundledNodePath, cursorRestartCommand, windowsCommandLineArgs, waitForCursorExit, reserveCursorRestart } from "../src/platform.ts";
test("Windows uses local app data, roaming Cursor profile and official agy.exe", () => {
  const home = "C:\\Users\\Test User";
  const x = platformPaths("win32", {LOCALAPPDATA: "D:\\Local Data", APPDATA: "D:\\Roaming Data"}, home);
  assert.equal(x.support, "D:\\Local Data\\Antigravity for Cursor");
  assert.equal(x.cursorUserData, "D:\\Roaming Data\\Cursor");
  assert.equal(x.agy, "D:\\Local Data\\agy\\bin\\agy.exe");
  assert.equal(platformPaths("win32", {}, home).agy, home + "\\AppData\\Local\\agy\\bin\\agy.exe");
});
test("macOS support paths remain unchanged", () => {
  assert.equal(platformPaths("darwin", {}, "/Users/test").support, "/Users/test/Library/Application Support/Antigravity for Cursor");
});
test("filters platform resource roots and quotes login executables safely", () => {
  assert.equal(isCursorResources("E:\\cursor\\resources\\app"), true);
  assert.equal(isCursorResources("/Applications/Cursor.app/Contents/Resources/app"), true);
  assert.equal(isCursorResources("E:\\workspace"), false);
  assert.equal(powershellQuote("C:\\O'Neil\\agy.exe"), "'C:\\O''Neil\\agy.exe'");
});

test("write probe tests real create permission rather than advisory W_OK", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "antigravity-write-probe-"));
  try {
    assert.equal(await probeDirectoryWritable(directory), true);
    assert.equal(await probeDirectoryWritable(path.join(directory, "missing")), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Windows PowerShell array splatting preserves paths with spaces and apostrophes", { skip: process.platform !== "win32" }, () => {
  const args = ["D:/Cursor Space/cursor/resources/app", "D:/Antigravity for Cursor", "D:/O'Neil/renderer.js"];
  const script = "$a = @(" + args.map(powershellQuote).join(", ") + "); & " + powershellQuote(process.execPath) + " -e 'console.log(JSON.stringify(process.argv.slice(1)))' @a";
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const output = execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(output.trim()), args);
});

test("uses Cursor bundled helper layout on custom drives and macOS app paths",()=>{
 assert.equal(bundledNodePath("D:/Cursor Space/resources/app","win32"),"D:\\Cursor Space\\resources\\app\\resources\\helpers\\node.exe");
 assert.equal(bundledNodePath("/Applications/Cursor.app/Contents/Resources/app","darwin").replaceAll("\\","/"),"/Applications/Cursor.app/Contents/Resources/app/resources/helpers/node");
});

test("Windows restart preserves the isolated executable, profile directories and workspace", () => {
  const command = '"D:\\Cursor Test\\Cursor.exe" --user-data-dir "D:\\QA Profile" --extensions-dir="D:\\Test Exts" "D:\\Old Project"';
  const [execPath, ...launchArgs] = windowsCommandLineArgs(command);
  assert.deepEqual(cursorRestartCommand({
    platform: "win32", appRoot: "D:\\Cursor Test\\resources\\app", execPath, launchArgs,
    workspacePath: "E:\\Workspace With Spaces\\Test.code-workspace", glass: true,
  }), {
    file: "D:\\Cursor Test\\Cursor.exe",
    args: ["--user-data-dir", "D:\\QA Profile", "--extensions-dir", "D:\\Test Exts", "--glass", "E:\\Workspace With Spaces\\Test.code-workspace"],
  });
  assert.equal(cursorRestartCommand({
    platform: "win32", appRoot: "D:\\Cursor Test\\resources\\app", execPath: "C:\\Cursor\\Cursor.exe", launchArgs: [],
  }).file, "D:\\Cursor Test\\Cursor.exe");
});

test("macOS restarts the actual application bundle and forwards the separate Glass profile", () => {
  const bundle = "/Users/qa/Applications/Cursor Test.app";
  const workspacePath = "/Users/qa/My Project";
  const launchArgs = ["--user-data-dir", "/Users/qa/Test Profile", "--extensions-dir=/Users/qa/Test Extensions", "--glass", "--new-window"];
  assert.deepEqual(cursorRestartCommand({
    platform: "darwin", appRoot: bundle + "/Contents/Resources/app", execPath: "/usr/bin/node", launchArgs, workspacePath,
  }), {
    file: "/usr/bin/open",
    args: ["-n", "-a", bundle, "--args", "--user-data-dir", "/Users/qa/Test Profile", "--extensions-dir", "/Users/qa/Test Extensions", "--glass", "--new-window", workspacePath],
  });
  assert.deepEqual(cursorRestartCommand({
    platform: "darwin", appRoot: "/Applications/Cursor.app/Contents/Resources/app", execPath: "/usr/bin/node", launchArgs: [],
  }).args, ["-n", "-a", "/Applications/Cursor.app"]);
});

test("restart times out when the original process remains open", async () => {
  assert.equal(await waitForCursorExit(10, 15, () => true), false);
  assert.equal(await waitForCursorExit(10, 15, () => false), true);
});

test("only one Desktop/Glass restart helper spawns a replacement after the original process exits", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "antigravity-restart-test-"));
  const target = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  try {
    await once(target, "spawn");
    const helper = fileURLToPath(new URL("../scripts/restart-cursor.mjs", import.meta.url));
    const lock = path.join(directory, "restart.lock");
    const marker = path.join(directory, "launched");
    const args = ["--experimental-strip-types", helper, String(target.pid), lock, process.execPath,
      "-e", "require('fs').appendFileSync(process.argv[1], 'started\\n')", marker];
    const reservations = await Promise.all([reserveCursorRestart(lock), reserveCursorRestart(lock)]);
    assert.equal(reservations.filter(Boolean).length, 1);
    const done = once(spawn(process.execPath, args, { stdio: "ignore" }), "exit");
    await assert.rejects(access(marker), { code: "ENOENT" });
    target.kill();
    assert.deepEqual(await done, [0, null]);
    for (let attempt = 0; attempt < 40; attempt++) {
      if (await access(marker).then(() => true, () => false)) break;
      await delay(50);
    }
    assert.equal(await readFile(marker, "utf8"), "started\n");
  } finally {
    target.kill();
    await rm(directory, { recursive: true, force: true });
  }
});
