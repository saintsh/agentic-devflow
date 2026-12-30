// Ephemeral structural samples for protocol tests. Never register these keys or bytes outside a private fixture.
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { digest, extension, sha256 } from "@client-agent-os/verifier-engine";
import type { PlatformRound, PlatformReceipt, VerificationProfile } from "@client-agent-os/core-types";
import { fixtureApp } from "./acceptance-fixture.js";

const cleanup: string[] = [];
afterEach(() => {
  while (cleanup.length) rmSync(cleanup.pop()!, { recursive: true, force: true });
});

export const embedded = { android: Buffer.from("android-fixture"), ios: Buffer.from("ios-fixture") };
export function platformFixture(reference = false) {
  const root = mkdtempSync(join(tmpdir(), "aos-platform-"));
  cleanup.push(root);
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ format: "pem", type: "spki" }).toString();
  const profile: VerificationProfile = { module: "reference/display", apiVersion: "local", baselines: [],
    targets: (["android", "ios"] as const).map(platform => ({ platform, appId: "app." + platform,
      signingIdentity: "fixture-key", channel: "internal", smokeMethod: "Device#launch", integrationMethod: "Device#api" })) };
  if (reference) for (const t of profile.targets) {
    t.appId = "org.example.reference";
    t.smokeMethod = "ReferenceSmoke#installAndLaunch";
  }
  const files = {
    android: fixtureApp(root, "android", { "assets/index.android.bundle": embedded.android }),
    ios: reference ? fixtureApp(root, "ios", {
      "Payload/Reference.app/EmbeddedRN/main.jsbundle": embedded.ios,
      "Payload/Reference.app/_CodeSignature/CodeResources": Buffer.from("fixture-resources"),
    }, "Reference") : fixtureApp(root, "ios", { "Payload/Demo.app/EmbeddedRN/main.jsbundle": embedded.ios }),
  };
  const path = (round: PlatformRound) => join(root, "verification", round.candidateId, "runs", round.attemptId);
  function write(round: PlatformRound, change?: (receipt: PlatformReceipt, dir: string) => void) {
    const dir = path(round);
    mkdirSync(dir, { recursive: true });
    const time = new Date().toISOString();
    const { reqId, revision, candidateId, manifestHash, treeHash, sourceHash, attemptId } = round;
    const receipt: PlatformReceipt = {
      schemaVersion: "m2.platform.receipt.v1", reqId, revision, candidateId, manifestHash, treeHash, sourceHash,
      attemptId, roundHash: digest(round), runner: "fixture", executedAt: time,
      reports: round.tasks.map(t => {
        const { platform, appId, signingIdentity, channel, buildTaskId } = t;
        if (platform === "harmonyos") throw Error("unexpected target");
        const bytes = files[platform], artifactSha256 = sha256(bytes), buildId = "build-" + platform;
        writeFileSync(join(dir, platform + "." + extension[platform]), bytes);
        const xml = Buffer.from('<testsuite name="' + platform + '"><testcase classname="Device" name="launch"/></testsuite>');
        writeFileSync(join(dir, sha256(xml) + ".xml"), xml);
        return { platform, appId, signingIdentity, channel, buildTaskId, artifactSha256, buildId, builtAt: time,
          toolchain: "fixture", target: "device", smoke: { target: "device", appId, buildId, artifactSha256,
            loadedBundleSha256: t.embedded?.sha256, device: "fixture", osVersion: "fixture", executedAt: time, junit: [sha256(xml)] } };
      }),
    };
    change?.(receipt, dir);
    const bytes = Buffer.from(JSON.stringify(receipt));
    writeFileSync(join(dir, "platform.json"), bytes);
    writeFileSync(join(dir, "platform.sig"), sign(null, bytes, keys.privateKey));
    return receipt;
  }
  return { root, files, write, publicKey, profile, path };
}
