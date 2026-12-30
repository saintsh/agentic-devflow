import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { AgenticConfigSchema, type AgenticConfig } from "./schemas.js";

export function createDefaultConfig(): AgenticConfig {
  return AgenticConfigSchema.parse({
    project: {},
    execution: {},
  });
}

export function loadAgenticConfig(configPath?: string): AgenticConfig {
  const candidates = configPath
    ? [resolve(configPath)]
    : [
        resolve(process.cwd(), "agentic.config.yaml"),
        resolve(process.cwd(), "agentic.config.example.yaml"),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const raw = readFileSync(candidate, "utf-8");
      const parsed = parseYaml(raw);
      return AgenticConfigSchema.parse(parsed);
    }
  }
  return createDefaultConfig();
}
