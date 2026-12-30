import { randomUUID } from "node:crypto";
import {
  OpenReleaseDeviceSchema,
  ReviewReleaseDeviceSchema,
  RestoreReleaseSchema,
  type ReleaseDeviceRound,
  type ReleaseTicket,
  type DeviceTrust,
  type ReleaseBuildRound,
} from "@client-agent-os/core-types";
import {
  DeliveryError,
  type NativeReleases,
  type RuntimeEvent,
  type ReleaseAttempt,
} from "@client-agent-os/durable-engine";
import {
  digest,
  readEvidenceFile,
  evidenceDirectory,
  freezeReleaseDeviceRound,
  readReleaseBuild,
  releaseDeviceSelection,
  preflightDevicePackages,
  readReleaseDeviceReceipt,
  type ReleaseBuildReview,
} from "@client-agent-os/verifier-engine";
import type { BuildTrust } from "./release-build-input.js";
import type { Registry } from "./native-registry.js";

type Build = { round?: ReleaseBuildRound; review?: ReleaseBuildReview; packagesVerified: boolean };
type Pair = { round: ReleaseBuildRound; review: ReleaseBuildReview; trust: BuildTrust };
type View = {
  status: "pending" | "invalid" | "superseded" | "preflight" | "blocked" | "failed" | "verified";
  activation: string;
  previousDeviceAttemptId: string | null;
  deviceVerified: boolean;
  readyForQa: boolean;
  history: { id: string; at: string; stage: string }[];
  round?: ReleaseDeviceRound;
  preflight?: RuntimeEvent["preflight"];
  review?: RuntimeEvent["review"];
  roundHash?: string;
  runEvidence: "missing" | "signed";
  reason?: string;
};

export function releaseCodeKeys(reg: Registry) {
  return [
    reg.config.publicKey,
    ...reg.profiles.flatMap((o) => [o.authority.publicKey, ...(o.authority.previousKeys ?? [])]),
  ];
}
export class ReleaseDevices {
  constructor(
    private releases: NativeReleases,
    private reg: Registry,
    private trust: BuildTrust | undefined,
    private devices: DeviceTrust | undefined,
    private currentBuild: (t: ReleaseTicket) => Build
  ) {}
  private pair(t: ReleaseTicket, build = this.currentBuild(t)): Pair {
    if (!this.trust || !build.packagesVerified || !build.round || !build.review)
      throw new DeliveryError("请先核验当前封版的双端原包");
    return { round: build.round, review: build.review, trust: this.trust };
  }
  private fullCheck({ round, review, trust }: Pair) {
    try {
      if (digest(readReleaseBuild(trust.artifactsDir, round, trust.publicKey)) !== digest(review)) throw Error();
    } catch {
      throw new DeliveryError("双端原包或构建签名已变化");
    }
  }
  private freeze(
    pair: Pair,
    identity: Pick<ReleaseDeviceRound, "activation" | "issuedAt" | "deviceAttemptId" | "previousDeviceAttemptId">,
    trust?: DeviceTrust
  ) {
    try {
      return freezeReleaseDeviceRound(
        pair.trust.artifactsDir,
        pair.round,
        pair.review,
        identity,
        releaseCodeKeys(this.reg),
        trust
      );
    } catch {
      throw new DeliveryError("验收计划与版本范围、签名配置或安装包不匹配");
    }
  }
  private validate(t: ReleaseTicket, round: ReleaseDeviceRound, build?: Build) {
    const pair = this.pair(t, build);
    if (
      this.releases.runtime.current(t) !== round.activation ||
      digest(this.freeze(pair, round, round.execution.mode === "physical" ? this.devices : undefined)) !== digest(round)
    )
      throw new DeliveryError("验收轮次、成员或版本包已变化");
    return pair;
  }
  private evidence(pair: Pair, round: ReleaseDeviceRound) {
    if (!this.devices || round.execution.mode !== "physical") throw new DeliveryError("预检轮次不能签收设备运行结果");
    try {
      return readReleaseDeviceReceipt(pair.trust.artifactsDir, round, this.devices.publicKey);
    } catch {
      throw new DeliveryError("未找到有效的本轮双端运行证据");
    }
  }
  view(t: ReleaseTicket, build = this.currentBuild(t)): View {
    const rows = this.releases.runtime.history(t.id),
      prior = rows[0];
    const { id, activation, invalid, event } = this.releases.runtime.position(t.version);
    const base: View = {
      status: "pending",
      activation,
      previousDeviceAttemptId: prior?.round.deviceAttemptId ?? null,
      deviceVerified: false,
      readyForQa: false,
      runEvidence: "missing",
      history: rows.map((r) => ({ id: r.round.deviceAttemptId, at: r.at, stage: r.review ? "review" : "preflight" })),
    };
    if (id !== t.id || invalid || (!build.packagesVerified && prior))
      return { ...base, status: "invalid", reason: "封版、成员或构建已失效" };
    if (
      (prior && (prior.round.activation !== activation || prior.round.attemptId !== build.round?.attemptId)) ||
      (!prior && event?.kind === "restore")
    )
      return { ...base, status: "superseded", reason: "已切换版本或构建，请重新预检" };
    if (!prior) return base;
    try {
      const { round, preflight, review } = prior;
      const pair = this.validate(t, round, build);
      if (preflight.roundHash !== digest(round)) throw Error();
      const state = { ...base, round, preflight, roundHash: digest(round) };
      if (!review) return { ...state, status: "preflight" };
      const actual = this.evidence(pair, round);
      if (digest(actual) !== digest(review)) throw Error();
      const pass = actual.platforms.every((p) => p.smokePassed);
      return {
        ...state,
        status: pass ? "verified" : actual.platforms.some((p) => p.failed) ? "failed" : "blocked",
        review,
        deviceVerified: pass,
        readyForQa: pass,
        runEvidence: "signed",
      };
    } catch {
      return { ...base, status: "invalid", reason: "原包、运行证据或验收配置已变化" };
    }
  }
  download(t: ReleaseTicket, attempt: string, platform: string, hash: string) {
    const build = this.currentBuild(t),
      state = this.view(t, build);
    if (
      !state.readyForQa ||
      state.round?.deviceAttemptId !== attempt ||
      !state.round.tasks.some((p) => p.platform === platform && p.artifactSha256 === hash)
    )
      throw new DeliveryError("只能下载当前已通过双端运行验证的版本包", 404);
    const pair = this.pair(t, build);
    this.fullCheck(pair);
    const filename = platform === "android" ? "android.apk" : "ios.ipa";
    try {
      const dir = evidenceDirectory(pair.trust.artifactsDir, t.id, pair.round.attemptId);
      const bytes = readEvidenceFile(dir, filename, hash, 512 * 1024 * 1024);
      if (digest(this.view(t)) !== digest(state)) throw Error();
      return { bytes, filename: t.id + "-" + filename };
    } catch {
      throw new DeliveryError("版本包或验收状态已变化");
    }
  }
  open(t: ReleaseTicket, body: unknown) {
    const input = OpenReleaseDeviceSchema.parse(body);
    const runtime = this.releases.runtime;
    const activation = runtime.current(t);
    const prior = runtime.history(t.id)[0]?.round.deviceAttemptId ?? null;
    if (input.activation !== activation || prior !== input.previousDeviceAttemptId)
      throw new DeliveryError("版本选择或验收轮次已变化");
    const pair = this.pair(t),
      { round: build, review, trust } = pair;
    if (
      input.attemptId !== build.attemptId ||
      input.buildReceiptHash !== review.receiptHash ||
      input.integrationHash !== build.integrationHash
    )
      throw new DeliveryError("构建或集成回执不属于当前版本");
    this.fullCheck(pair);
    const round = this.freeze(
      pair,
      {
        activation,
        previousDeviceAttemptId: prior,
        deviceAttemptId: "rd-" + randomUUID(),
        issuedAt: new Date().toISOString(),
      },
      this.devices
    );
    let report;
    try {
      const dir = evidenceDirectory(trust.artifactsDir, t.id, build.attemptId);
      report = preflightDevicePackages({ round, dir });
      if (report.packages.some((p, i) => p.version !== build.appVersion || p.size !== review.receipt.reports[i]!.size))
        throw Error();
    } catch {
      throw new DeliveryError("双端原包预检失败");
    }
    runtime.open(t, round, report, () => this.validate(t, round));
    return this.view(t);
  }
  review(t: ReleaseTicket, body: unknown) {
    const selected = ReviewReleaseDeviceSchema.parse(body);
    const runtime = this.releases.runtime;
    const round = runtime.history(t.id)[0]?.round;
    if (!round || digest(selected) !== digest(releaseDeviceSelection(round)))
      throw new DeliveryError("请指定当前版本及设备轮次");
    const pair = this.validate(t, round);
    if (round.execution.mode !== "physical") throw new DeliveryError("预检轮次不能签收设备运行结果");
    this.fullCheck(pair);
    const review = this.evidence(pair, round);
    runtime.review(t, round, review, () => this.validate(t, round));
    return this.view(t);
  }
  restoration(r: ReleaseAttempt) {
    const t = r.ticket,
      { id, activation, invalid } = this.releases.runtime.position(t.version);
    if (
      !id ||
      invalid ||
      id === t.id ||
      r.receipt?.proof.status !== "verified" ||
      !this.releases.runtime.canRestore(t.version, t.id)
    )
      return;
    const b = this.releases.builds.history(t.id)[0];
    if (b?.status !== "verified" || !b.review) return;
    return {
      previous: id,
      activation,
      attemptId: b.round.attemptId,
      integrationHash: digest(r.receipt),
      buildReceiptHash: b.review.receiptHash,
    };
  }
  restore(t: ReleaseTicket, body: unknown) {
    const input = RestoreReleaseSchema.parse(body);
    return this.releases.runtime.restore(t, input, () => {
      const pair = this.pair(t);
      if (
        input.integrationHash !== pair.round.integrationHash ||
        input.attemptId !== pair.round.attemptId ||
        input.buildReceiptHash !== pair.review.receiptHash
      )
        throw new DeliveryError("目标版本或构建回执不一致");
      this.fullCheck(pair);
    });
  }
}
