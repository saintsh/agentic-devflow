import { statSync } from "node:fs";
import { startControlPlane } from "./index.js";

const port = Number(process.env.AOS_PORT ?? 4310);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid AOS_PORT");
const configPath = process.env.AOS_CONFIG;
if (configPath !== undefined && (!configPath || !statSync(configPath).isFile())) {
  throw new Error("AOS_CONFIG must point to a local file");
}
const service = await startControlPlane({
  port, host: "127.0.0.1",
  seedDemo: process.env.AOS_SEED_DEMO !== "0",
  configPath,
});
console.log("ClientAgentOS · " + service.url + "/inbox");
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await service.close();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
