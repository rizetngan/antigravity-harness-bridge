import { copyFile, mkdir } from "node:fs/promises";
import { build } from "esbuild";

await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["src/extension.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  outfile: "dist/extension.cjs",
});
await copyFile("src/renderer/renderer.js", "dist/renderer.js");
await copyFile("src/acp/hostToolMcpServer.mjs", "dist/host-tool-mcp.mjs");
await Promise.all([
  build({ entryPoints: ["scripts/installer.mjs"], bundle: true, platform: "node", format: "cjs", outfile: "dist/installer.cjs" }),
  build({ entryPoints: ["scripts/restart-cursor.mjs"], bundle: true, platform: "node", format: "esm", outfile: "dist/restart-cursor.mjs" }),
]);
console.log("Built the Workbench renderer bridge, installer and restart helper.");
