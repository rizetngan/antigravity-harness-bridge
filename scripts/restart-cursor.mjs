import { spawn } from "node:child_process";
import { unlink } from "node:fs/promises";
import { waitForCursorExit } from "../src/platform.ts";

const [pidArg, lockPath, executable, ...args] = process.argv.slice(2);
const pid = Number(pidArg);
if (!Number.isSafeInteger(pid) || pid <= 1 || !lockPath || !executable) process.exit(1);

try {
  if (await waitForCursorExit(pid)) {
    const env = { ...process.env };
    for (const key of ["ELECTRON_RUN_AS_NODE", "VSCODE_PID", "VSCODE_IPC_HOOK", "VSCODE_IPC_HOOK_CLI", "VSCODE_ESM_ENTRYPOINT", "VSCODE_CWD", "VSCODE_NLS_CONFIG"]) delete env[key];
    // Cursor.exe is a GUI executable. Hide the Node helper only, so the
    // new Electron window opens visibly on Windows.
    const child = spawn(executable, args, { detached: true, stdio: "ignore", env });
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  }
} finally {
  await unlink(lockPath);
}
