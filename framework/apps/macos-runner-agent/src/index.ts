import { createServer, type Server } from "node:http";
import {
  KmpOhosStackPack,
  probeTier1Targets,
} from "@client-agent-os/stack-pack-kmp-ohos";

/**
 * Lightweight macOS / Multi-Target Worker Daemon.
 * Bridges Linux Control Plane clusters to macOS Xcode/iOS Simulators, Android ADB devices,
 * and HarmonyOS (hvigorw + hdc + Hypium) targets over HTTP JSON.
 */
export function createMacosRunnerServer(): Server {
  const pack = new KmpOhosStackPack();

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname === "/health") {
      send(200, {
        ok: true,
        role: "macos-runner-agent",
        platform: process.platform,
        arch: process.arch,
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/devices") {
      const report = await probeTier1Targets();
      send(200, report);
      return;
    }

    if (req.method === "GET" && url.pathname === "/plan") {
      send(200, {
        stackPack: pack.id,
        plan: pack.planVerification(["android", "ios", "harmonyos"]),
      });
      return;
    }

    send(404, { error: "Not found" });
  });
}

export async function startMacosRunnerAgent(port = 4320): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = createMacosRunnerServer();
  await new Promise<void>((resolvePromise) => {
    server.listen(port, "127.0.0.1", () => resolvePromise());
  });
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    url: `http://127.0.0.1:${actualPort}`,
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((err) => (err ? rejectPromise(err) : resolvePromise()));
      }),
  };
}
