import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@client-agent-os/verifier-engine/native": resolve(__dirname, "packages/verifier-engine/native/runtime.ts"),
      "@client-agent-os/core-types": resolve(__dirname, "packages/core-types/src/index.ts"),
      "@client-agent-os/cli-drivers": resolve(__dirname, "packages/cli-drivers/src/index.ts"),
      "@client-agent-os/verifier-engine": resolve(__dirname, "packages/verifier-engine/src/index.ts"),
      "@client-agent-os/stack-pack-kmp-ohos": resolve(
        __dirname,
        "packages/stack-packs/kmp-ohos/src/index.ts",
      ),
      "@client-agent-os/durable-engine": resolve(__dirname, "packages/durable-engine/src/index.ts"),
      "@client-agent-os/mcp-connectors": resolve(__dirname, "packages/mcp-connectors/src/index.ts"),
      "@client-agent-os/platform-mcp-server": resolve(
        __dirname,
        "packages/platform-mcp-server/src/index.ts",
      ),
      "@client-agent-os/context-memory": resolve(
        __dirname,
        "packages/context-memory/src/index.ts",
      ),
      "@client-agent-os/macos-runner-agent": resolve(
        __dirname,
        "apps/macos-runner-agent/src/index.ts",
      ),
      "@client-agent-os/release-guardian": resolve(
        __dirname,
        "packages/release-guardian/src/index.ts",
      ),
      "@client-agent-os/enterprise-adapter-template": resolve(
        __dirname,
        "packages/enterprise-adapter-template/src/index.ts",
      ),
      "@client-agent-os/control-plane": resolve(__dirname, "apps/control-plane/src/index.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 90_000,
  },
});
