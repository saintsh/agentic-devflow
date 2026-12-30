// Read-only setup check. Does not open the employee ledger, sign in, publish
// identifiers, issue tokens or grant delivery permission.
import { EnterpriseTrustSchema } from "@client-agent-os/core-types";
import { readReplayFile } from "../dist/quality-replay.js";

const handoff = ["requester", "rd", "designer", "qa"];
const moduleName = /^reference\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/;
export function teamSetup(modules, config = process.env.AOS_ENTERPRISE_FILE) {
  const result = { scope: "configuration-only", employeeLoginVerified: false, issues: [], modules: [] };
  if (!modules.length || new Set(modules).size !== modules.length || !modules.every((m) => moduleName.test(m))) {
    result.issues.push("invalid-module-list");
    return result;
  }
  if (!config) {
    result.issues.push("no-tenant-config");
    return result;
  }
  let trust;
  try {
    trust = EnterpriseTrustSchema.parse(readReplayFile(config));
  } catch {
    result.issues.push("unreadable-or-invalid-config");
    return result;
  }
  const host = new URL(trust.issuer).hostname;
  if (host.endsWith(".invalid") || trust.tenant === "isolated-reference") result.issues.push("isolated-directory");
  if (trust.version !== "reference.identity.v2") result.issues.push("federation-v2-required");
  if (!trust.login) result.issues.push("browser-login-not-configured");
  for (const module of modules) {
    const roles = new Set(
      trust.members.filter((person) => person.modules.includes(module)).map((person) => person.role)
    );
    const missing = handoff.filter((role) => !roles.has(role));
    result.modules.push({ module, missing });
  }
  if (result.modules.some((m) => m.missing.length)) result.issues.push("missing-handoff-role");
  return result;
}
if (import.meta.main) {
  const result = teamSetup(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  if (result.issues.length) process.exitCode = 2;
}
