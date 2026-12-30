#!/usr/bin/env node
import { createInterface } from "node:readline";
import { PlatformMcpServer, type JsonRpcRequest } from "./server.js";

const server = new PlatformMcpServer();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed) as JsonRpcRequest;
    const response = await server.handleRequest(req);
    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: err instanceof Error ? err.message : "Parse error",
        },
      })}\n`,
    );
  }
});
