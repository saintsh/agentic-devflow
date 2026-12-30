import { referenceTarget } from "@client-agent-os/core-types";
import {
  PublicationManifestSchema,
  type ReleaseBuildRound,
  type ReleaseBuildReceipt,
  type ReleaseDeviceRound,
  type ReleaseTicket,
  type VerificationProfile,
} from "@client-agent-os/core-types";

type Preflight = {
  roundHash: string;
  deviceAttemptId: string;
  buildReceiptHash: string;
  packages: (ReleaseDeviceRound["tasks"][number] & { version: string; size: number; packageVerified: boolean })[];
};
type VerifiedDelivery = {
  ticket: Pick<ReleaseTicket, "id" | "version" | "channel" | "included">;
  build: ReleaseBuildRound;
  receipt: ReleaseBuildReceipt;
  buildReceiptHash: string;
  integrationHash: string;
  device: ReleaseDeviceRound;
  preflight: Preflight;
  deviceRoundHash: string;
  memberHash: string;
  deliveryHash: string;
  deviceVerified: boolean;
  blockers: string[];
};

// The control plane verifies signatures and bytes. This policy checks the *destination*
// against the registered project profile, signed CI report and independently inspected packages.
export function guardLocalPublication(d: VerifiedDelivery, profile: VerificationProfile) {
  const { ticket, build, receipt, device, preflight } = d;
  if (
    profile.module !== "reference/release" ||
    profile.apiVersion !== "reference-local-build-v1" ||
    profile.targets.length !== 2 ||
    ticket.channel !== "internal" ||
    [build, receipt, device].some(
      (x) => x.releaseId !== ticket.id || x.integrationHash !== d.integrationHash || x.attemptId !== build.attemptId
    ) ||
    [build, receipt].some(
      (x) => x.version !== ticket.version || x.buildId !== build.buildId || x.appVersion !== build.appVersion
    ) ||
    receipt.roundHash !== device.buildRoundHash ||
    device.memberHash !== d.memberHash ||
    device.buildReceiptHash !== d.buildReceiptHash ||
    preflight.buildReceiptHash !== d.buildReceiptHash ||
    preflight.deviceAttemptId !== device.deviceAttemptId ||
    preflight.roundHash !== d.deviceRoundHash ||
    preflight.packages.length !== 2 ||
    (device.execution.mode === "physical") !== d.deviceVerified ||
    build.members.length !== ticket.included.length ||
    build.members.some((m, i) => m.reqId !== ticket.included[i])
  )
    throw Error("封版范围、构建或预检与目标不一致");
  const packages = (["android", "ios"] as const).map((platform, i) => {
    const target = profile.targets.find((p) => p.platform === platform);
    const task = build.tasks[i]!,
      report = receipt.reports[i]!,
      observed = preflight.packages[i]!,
      probe = device.tasks[i]!;
    const channel = platform === "android" ? "reference-develop-debug" : "reference-iphoneos-development";
    if (
      !target ||
      target.appId !== referenceTarget.appId ||
      target.channel !== channel ||
      !/^sha256:[a-f0-9]{64}$/.test(target.signingIdentity) ||
      observed.packageVerified !== true ||
      report.target !== "device" ||
      observed.version !== build.appVersion ||
      observed.size !== report.size ||
      report.embedded.sha256 !== task.embedded.sha256 ||
      [task, report, probe, observed].some(
        (p) =>
          p.platform !== platform ||
          p.appId !== target.appId ||
          p.signingIdentity !== target.signingIdentity ||
          p.channel !== target.channel ||
          p.buildTaskId !== task.buildTaskId
      ) ||
      [probe, observed].some(
        (p) =>
          p.artifactSha256 !== report.artifactSha256 ||
          p.embeddedSha256 !== task.embedded.sha256 ||
          p.buildId !== build.buildId
      ) ||
      report.buildId !== build.buildId ||
      observed.taskId !== probe.taskId ||
      observed.installedSha256 !== probe.installedSha256 ||
      observed.executableSha256 !== probe.executableSha256
    )
      throw Error(platform + " 原包与演练渠道不匹配");
    const { appId, signingIdentity, buildTaskId, artifactSha256, embeddedSha256, size } = observed;
    return { platform, channel, appId, signingIdentity, buildTaskId, artifactSha256, embeddedSha256, size };
  });
  return PublicationManifestSchema.parse({
    schemaVersion: "m5.publication.v1",
    executor: "local-archive-v1",
    destination: "reference-local-rehearsal",
    releaseId: ticket.id,
    version: ticket.version,
    appVersion: build.appVersion,
    buildId: build.buildId,
    activation: device.activation,
    integrationHash: d.integrationHash,
    attemptId: build.attemptId,
    buildReceiptHash: d.buildReceiptHash,
    buildRoundHash: device.buildRoundHash,
    memberHash: d.memberHash,
    deviceAttemptId: device.deviceAttemptId,
    deviceRoundHash: d.deviceRoundHash,
    deliveryHash: d.deliveryHash,
    members: build.members,
    packages,
    deviceVerified: d.deviceVerified,
    productionBlockers: [...d.blockers, "双端使用开发签名，仅限本地演练", "缺少正式性能基线、隐私检查与渠道授权"],
    readyForRelease: false,
    released: false,
  });
}
