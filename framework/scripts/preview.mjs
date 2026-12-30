// The normal service persists its own records. This entry isolates a disposable
// demonstration and browser regression checks from all registered workspaces.
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function preview(port = 0) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const staticDir = join(root, "apps/web-workbench/dist");
  await access(join(staticDir, "index.html"));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("AOS_") || key.startsWith("FIGMA_")) delete process.env[key];
  }
  process.chdir(root);
  const { startControlPlane } = await import("../apps/control-plane/dist/index.js");
  const folder = await mkdtemp(join(tmpdir(), "devflow-preview-"));
  const clean = () => rm(folder, { recursive: true, force: true });
  try {
    const service = await startControlPlane({
      port, host: "127.0.0.1", staticDir, seedDemo: true, exampleOnly: true,
      configPath: join(root, "agentic.config.example.yaml"),
      sqlitePath: join(folder, "demo.sqlite"), artifactsDir: join(folder, "artifacts"),
    });
    return { url: service.url, async close() {
      try { await service.close(); } finally { await clean(); }
    } };
  } catch (error) { await clean(); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] || 4310);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid port");
  const service = await preview(port);
  console.log("临时示例库，关闭后清空 · " + service.url + "/inbox");
  const stop = async () => { await service.close(); process.exit(0); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
