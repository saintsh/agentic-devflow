import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { digest, readDeviceReceipt, readPlatformReceipt } from "@client-agent-os/verifier-engine";
import { reviewFile } from "../apps/control-plane/src/review-files.js";
import { publicKey } from "./native-candidate-fixture.js";
import { publish, setup, trust } from "./device-fixture.js";

describe("Reference device acceptance", () => {
  it("keeps preflight immutable and denies embedded CI smoke, injected targets and code-key reuse", () => {
    const { store, scope, reqId, ready, ci, parent, open, review } = setup(null);
    expect(() =>
      store.openDeviceRound(reqId, { ...scope, previousDeviceAttemptId: null, targets: trust.targets })
    ).toThrow();
    const r = open();
    expect(r.execution).toEqual({ mode: "preflight" });
    expect(() => review(r.deviceAttemptId)).toThrow(/预检/);
    expect(ready()).toMatchObject({ codeVerified: true, readyForQa: false });
    expect(() => setup({ ...trust, publicKey }).open()).toThrow(/独立/);
    ci.write(parent, (r) => {
      r.runner = "reference-local-build-v1";
    });
    expect(() => readPlatformReceipt(ci.root, parent, ci.publicKey)).toThrow(/代签/);
  });

  it("grants QA only for a matching pair and revokes child downloads on rotation while preserving signed packages", () => {
    const { open, ci, scope, parent, store, reqId, review, ready } = setup();
    const round = open(),
      id = round.deviceAttemptId;
    expect(open()).toEqual(round);
    expect(() => review(id)).toThrow();
    publish(ci.root, round);
    const receipt = review(id);
    expect(review(id)).toEqual(receipt);
    expect(store.acceptanceHistory(reqId).filter((e) => e.kind === "device-reviewed")).toHaveLength(1);
    expect(ready()).toMatchObject({ readyForQa: true, readyForIntegration: false, readyForRelease: false });
    expect(store.buildWorkspaceOverview().previewBuilds.map((p) => p.attemptId)).toEqual([id, id]);
    const end = vi.fn(),
      res = { setHeader: vi.fn(), writeHead: vi.fn(), end } as unknown as ServerResponse;
    const fetchPackage = (attempt: string) => {
      const t = round.tasks.find((t) => t.platform === "android")!;
      return reviewFile(
        "/api/requirements/" + reqId + "/build/" + scope.candidateId + "/" + attempt + "/android/" + t.artifactSha256,
        res,
        store,
        ci.root
      );
    };
    expect(fetchPackage(id)).toBe(true);
    expect(end).toHaveBeenCalledWith(ci.files.android);
    expect(() => fetchPackage(parent.attemptId)).toThrow();
    const second = open(id);
    expect(second.tasks[0]!.taskId).not.toBe(round.tasks[0]!.taskId);
    expect(() => review(id)).toThrow();
    expect(() => fetchPackage(id)).toThrow();
    expect(store.buildWorkspaceOverview().previewBuilds).toEqual([]);
    expect(() => open()).toThrow();
    const { buildReceiptHash, ...selection } = scope;
    expect(store.reviewPlatformRound(reqId, selection).receiptHash).toBe(buildReceiptHash);
    expect(ready().readyForQa).toBe(false);
    const { attemptId, ...subject } = selection;
    store.openPlatformRound(reqId, { ...subject, previousAttemptId: attemptId });
    expect(store.getRequirement(reqId)!.candidate!.platformReview?.device).toBeUndefined();
    expect(() => review(second.deviceAttemptId)).toThrow();
  });

  it("refuses rebound signatures, observations, swapped targets, stale receipts and unrelated JUnit", () => {
    const { ci, open, review } = setup(),
      r = open(),
      submit = () => review(r.deviceAttemptId);
    for (const field of [
      "reqId",
      "attemptId",
      "deviceAttemptId",
      "roundHash",
      "buildReceiptHash",
      "manifestHash",
      "candidateId",
      "buildRoundHash",
    ] as const) {
      publish(ci.root, r, {
        change: (x) => {
          x[field] = digest(field);
        },
      });
      expect(submit).toThrow();
    }
    for (const android of [
      { taskId: "other" },
      { platform: "ios" },
      { target: "simulator" },
      { deviceHash: trust.targets.ios },
      { startedAt: "2000-01-01T00:00:00Z" },
      { installedAt: "2100-01-01T00:00:00Z" },
      { smokePassed: true },
    ]) {
      publish(ci.root, r, { android });
      expect(submit).toThrow();
    }
    for (const name of ["installAndLaunch", r.tasks[0]!.taskId]) {
      publish(ci.root, r, { xml: (xml) => xml.replace(name, "different") });
      expect(submit).toThrow();
    }
    publish(ci.root, r, {
      change: (x) => {
        x.reports[1]!.artifactSha256 = x.reports[0]!.artifactSha256;
      },
    });
    expect(submit).toThrow();
    const dir = publish(ci.root, r);
    writeFileSync(join(dir, "device.sig"), Buffer.alloc(64));
    expect(submit).toThrow();
  });

  it("distinguishes missing evidence, mismatch, skipped smoke and failed assertions even under a valid signature", () => {
    const { ci, open, review, current, ready, store } = setup(),
      r = open();
    const check = () => readDeviceReceipt(ci.root, r, trust.publicKey).platforms.find((p) => p.platform === "android");
    for (const android of [
      { foreground: false },
      { finalPid: 89 },
      { appId: "another" },
      { buildId: "1" },
      { source: "ios-rcthost-file" },
      { loadedBundleSha256: digest("metro") },
      { installedSha256: digest("different") },
    ]) {
      publish(ci.root, r, { android });
      expect(check()).toMatchObject({ failed: true, smokePassed: false });
    }
    for (const status of ["skipped", "failure", "error"]) {
      publish(ci.root, r, { xml: (x) => x.replace("</testcase>", "<" + status + "/></testcase>") });
      expect(check()).toMatchObject({ failed: status !== "skipped", smokePassed: false });
    }
    publish(ci.root, r, { blocked: true });
    expect(check()).toMatchObject({ failed: false, smokePassed: false });
    review(r.deviceAttemptId);
    expect(current().candidate!.checks.map((c) => c.smokePassed)).toEqual([false, true]);
    expect(ready().readyForQa).toBe(false);
    expect(store.buildWorkspaceOverview().previewBuilds).toEqual([]);
  });

  it("rechecks original runtime files and signed parent on read", () => {
    const { ci, open, review, ready, current, parent } = setup(),
      r = open();
    const dir = publish(ci.root, r);
    review(r.deviceAttemptId);
    for (const file of ["ios.json", "android.xml", "device.json", "device.sig"]) {
      const path = join(dir, file),
        prior = readFileSync(path);
      unlinkSync(path);
      expect(ready()).toMatchObject({ codeVerified: true, readyForQa: false });
      expect(current().candidate!.checks.every((c) => c.packageVerified)).toBe(true);
      writeFileSync(path, prior);
      expect(ready().readyForQa).toBe(true);
    }
    unlinkSync(join(ci.path(parent), "android.apk"));
    expect(ready().readyForQa).toBe(false);
    expect(current().candidate!.platformReview?.problem).toBeTruthy();
  });
});
