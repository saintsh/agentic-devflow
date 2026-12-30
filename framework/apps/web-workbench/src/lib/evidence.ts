import type { ProductReadiness } from "../../../../packages/core-types/src/product-review";
import type { RequirementView } from "../types";
import type { BuildView } from "../views/ReleaseBuildPanel";
import type { DeviceView } from "../views/ReleaseDevicePanel";

const flags = {
  missing: "待核验",
  verified: "已核验",
  signed: "已签收",
  pending: "待签收",
  unknown: "未提供",
  simulated: "仅演示",
  expired: "已失效",
  incomplete: "未齐",
  preflight: "仅预检",
  smoke: "冒烟通过",
  unavailable: "待生成",
};
type Flag = keyof typeof flags;
export type Evidence = { platform: string; build: Flag; device: Flag; designer: Flag; qa: Flag };
export function flagLabel(value: Flag) {
  const tone = ["verified", "signed", "smoke"].includes(value)
    ? "good"
    : ["expired", "incomplete", "missing", "pending"].includes(value)
      ? "warn"
      : undefined;
  return { text: flags[value], tone };
}

export function candidateEvidence(req: RequirementView): Evidence[] {
  const rc = req.candidate;
  const empty = (flag: Flag): Evidence[] =>
    req.platforms.map((platform) => ({ platform, build: flag, device: flag, designer: "unknown", qa: "unknown" }));
  if (!rc) return empty("unavailable");
  if (rc.legacy || rc.revision !== req.revision) return empty("expired");
  if (rc.simulated) return empty("simulated");
  if (!rc.attemptId || !req.readiness.codeVerified || !rc.manifestHash) return empty("missing");

  const review = rc.platformReview,
    round = review?.round,
    device = review?.device;
  const direct = !round && !rc.native && rc.origin === "signed-ci";
  if (!direct && (!round || !["signed-jvm", "signed-rn", "signed-ci"].includes(rc.origin ?? "")))
    return empty("missing");
  if (
    round &&
    (review?.problem ||
      round.reqId !== req.reqId ||
      round.revision !== req.revision ||
      round.candidateId !== rc.id ||
      round.manifestHash !== rc.manifestHash ||
      round.sourceHash !== rc.sourceHash)
  ) {
    return empty("expired");
  }
  const physical =
    device?.round.execution.mode === "physical" &&
    !!device.receiptHash &&
    !device.problem &&
    device.round.attemptId === round?.attemptId &&
    device.round.buildReceiptHash === review?.receiptHash;

  return req.platforms.map((platform): Evidence => {
    const checks = rc.checks.filter((c) => c.platform === platform);
    const check = checks.length === 1 ? checks[0] : undefined;
    const file = check?.build;
    const bound =
      !!file &&
      file.reqId === req.reqId &&
      file.version === rc.id &&
      file.platform === platform &&
      file.sha256 === check?.artifactSha256 &&
      file.attemptId === (device?.round.deviceAttemptId ?? round?.attemptId ?? rc.attemptId);
    const build =
      !!check?.artifactSha256 &&
      (direct
        ? bound && check.qaReady
        : !!review?.receiptHash && check.packageVerified && round?.tasks.some((t) => t.platform === platform));
    // Native status stays BLOCKED until QA signs off, even when the device smoke run succeeded.
    const smoke = build && bound && check?.qaReady && check.smokePassed && (!device || physical);
    const signed = (role: string): Flag => {
      if (!rc.native || rc.origin !== "signed-rn" || !req.native?.scope) return "unknown";
      if (!smoke || !physical || !req.readiness.readyForQa || req.nativeRepair) return "pending";
      const valid = req.nativeReviews?.some(
        (r) =>
          r.platform === platform &&
          r.role === role &&
          r.reviewer &&
          r.scope === req.native?.scope &&
          r.revision === req.revision &&
          r.candidateId === rc.id &&
          r.attemptId === rc.attemptId &&
          r.manifestHash === rc.manifestHash,
      );
      return valid ? "signed" : "pending";
    };
    return {
      platform,
      build: build ? "verified" : "missing",
      device: device?.problem
        ? "expired"
        : !build
          ? "missing"
          : device?.round.execution.mode === "preflight"
            ? "preflight"
            : smoke
              ? "smoke"
              : "missing",
      designer: signed("designer"),
      qa: signed("qa"),
    };
  });
}

export function versionEvidence(current: boolean, build?: BuildView, device?: DeviceView): Evidence[] {
  return ["android", "ios"].map((platform): Evidence => {
    const reports = build?.review?.receipt.reports.filter((r) => r.platform === platform);
    const valid =
      current &&
      build?.packagesVerified &&
      build.status === "verified" &&
      build.review?.receiptHash &&
      reports?.length === 1 &&
      reports[0]?.artifactSha256;
    const runs = device?.review?.platforms.filter((p) => p.platform === platform);
    const passed =
      valid &&
      device?.status === "verified" &&
      device.readyForQa &&
      device.round?.execution.mode === "physical" &&
      device.review?.receiptHash &&
      runs?.length === 1 &&
      runs[0]?.smokePassed &&
      !runs[0].blockers.length;
    return {
      platform,
      build: valid ? "verified" : "missing",
      device: passed ? "smoke" : valid && device?.status === "preflight" ? "preflight" : "missing",
      designer: "unknown",
      qa: "unknown",
    };
  });
}

// The product API supplies aggregate gates only. It cannot certify individual signers.
export function productEvidence(gate: ProductReadiness): Evidence[] {
  const build = gate.nativeBuild && !gate.blockers.includes("build") && !gate.blockers.includes("mismatch");
  const devices = build && gate.runtime && !gate.blockers.includes("devices");
  return ["android", "ios"].map((platform) => ({
    platform,
    build: build ? "verified" : "incomplete",
    device: devices ? "verified" : "incomplete",
    designer: "unknown",
    qa: "unknown",
  }));
}
