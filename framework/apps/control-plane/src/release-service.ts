import {
  LocalCanaryCommandSchema,
  PublicationCommandSchema,
  ReleaseRequestSchema,
  OpenReleaseBuildSchema,
  ReviewReleaseBuildSchema,
  ClaimReleaseBuildSchema,
  type ReleaseBuildRound,
  type ReleaseItem,
  type ReleaseTicket,
  type ReleaseReceipt,
  type ReleaseWork,
  type DeviceTrust,
} from "@client-agent-os/core-types";
import {
  DeliveryError,
  computeReleaseReadiness,
  nativeScope,
  planScope,
  mergedPatch,
  assertMembers,
  checkReleaseSignature,
  publicTask,
  type RequirementLifecycleStore,
  type RequirementRecord,
  type ReleaseAttempt,
  type BuildEvent,
} from "@client-agent-os/durable-engine";
import { decideLocalCanary, guardLocalPublication, LOCAL_CANARY_POLICY } from "@client-agent-os/release-guardian";
import { ReleaseDevices } from "./release-devices.js";
import { freezeReleaseBuild, type BuildTrust } from "./release-build-input.js";
import {
  digest,
  sha256,
  readReleaseBuild,
  evidenceDirectory,
  readEvidenceFile,
  ReleaseBuildHistory,
  type ReleaseBuildReview,
} from "@client-agent-os/verifier-engine";
import { assertReleaseCurrent, probesFor, type Registry } from "./native-registry.js";
import { auditIntegration } from "./release-evidence.js";

export class ReleaseService {
  private readonly buildHistory = new ReleaseBuildHistory();
  private readonly devices: ReleaseDevices;
  constructor(
    private store: RequirementLifecycleStore,
    private reg: Registry,
    private trust?: BuildTrust,
    deviceTrust?: DeviceTrust
  ) {
    this.devices = new ReleaseDevices(store.releases, reg, trust, deviceTrust, (t) => this.buildView(t));
  }
  private plan(version: string, records: RequirementRecord[]) {
    const planned = records
      .filter((r) => r.plan?.version === version)
      .map((r): ReleaseItem => {
        const p = this.reg.profiles.find((p) => p.profile.module === r.targetModule)?.profile;
        const gate = computeReleaseReadiness(r);
        let policy: string | undefined, blocked: string | undefined;
        if (!p) blocked = "未登记模块";
        else if (!r.techDesign) blocked = "等待确认需求";
        else if (r.nativeRepair || r.activeJob) blocked = "有在途修复或执行任务";
        else if (r.candidate && (!gate.codeVerified || !r.candidate.native)) blocked = "缺少当前签名候选";
        else
          try {
            policy = this.store.tasks.nativeSpec!(r);
          } catch {
            blocked = "需求或授权已变化";
          }
        return {
          reqId: r.reqId,
          revision: r.revision,
          module: r.targetModule,
          title: r.title,
          owner: r.plan!.owner,
          epic: r.plan!.epic,
          due: r.plan!.due,
          priority: r.plan!.priority,
          dependsOn: r.plan!.dependsOn,
          files: p ? [p.source, p.reference] : [],
          profile: p && digest(p),
          policy,
          blocked,
          manifestHash: r.candidate?.manifestHash,
          candidateId: r.candidate?.id,
          scope: r.candidate && nativeScope(r),
          readyForIntegration: gate.readyForIntegration,
        };
      })
      .sort((a, b) => a.reqId.localeCompare(b.reqId));
    const snapshot = digest([version, this.reg.hash, planned]);
    return { version, snapshot, planned };
  }
  private manifest(item: ReleaseItem) {
    const m = this.store.deliveryManifest(item.reqId);
    if (
      m.schemaVersion !== "m2.rn.v1" ||
      item.blocked ||
      item.manifestHash !== m.manifestHash ||
      item.policy !== m.receipt.proof.ticket.subject.policy
    )
      throw new DeliveryError("请选择已完成本版代码审批的需求");
    return m;
  }
  private work(ticket: ReleaseTicket): ReleaseWork {
    this.store.releases.runtime.current(ticket);
    const current = this.plan(ticket.version, this.store.listRequirements(-1));
    if (
      ticket.keyId !== this.reg.keyId ||
      ticket.head !== this.reg.base.head ||
      ticket.tree !== this.reg.base.tree ||
      ticket.config !== this.reg.hash ||
      ticket.snapshot !== current.snapshot ||
      digest(ticket.planned) !== digest(current.planned)
    )
      throw new DeliveryError("版本范围或验收已变化，需重新封版");
    const manifests = ticket.included.map((id) => this.manifest(current.planned.find((m) => m.reqId === id)!));
    assertMembers(ticket, manifests);
    return { ticket, manifests };
  }
  private check(ticket: ReleaseTicket, receipt: ReleaseReceipt) {
    const work = this.work(ticket);
    checkReleaseSignature(ticket, receipt, this.reg.config.publicKey);
    if (receipt.proof.status === "verified") auditIntegration(this.reg, work, receipt.proof);
  }
  private buildInput(
    t: ReleaseTicket,
    identity: Pick<ReleaseBuildRound, "attemptId" | "previousAttemptId" | "issuedAt">
  ) {
    if (!this.trust) throw new DeliveryError("未配置独立版本构建签名与双端目标", 403);
    const receipt = this.store.releases.find(t.id).receipt;
    if (receipt?.proof.status !== "verified") throw new DeliveryError("需先完成当前版本的集成回归");
    const work = { ...this.work(t), receipt };
    try {
      const { round } = freezeReleaseBuild(this.reg, work, this.trust, identity);
      return { round, work };
    } catch {
      throw new DeliveryError("版本成员、集成回执、基线或构建配置未通过核验");
    }
  }
  private activeBuild(t: ReleaseTicket) {
    const state = this.store.releases.builds.history(t.id)[0];
    if (!state) throw new DeliveryError("当前版本尚未申请构建");
    const input = this.buildInput(t, state.round);
    if (digest(state.round) !== digest(input.round)) throw new DeliveryError("版本构建输入已变化");
    return { state, ...input };
  }
  private buildView(t: ReleaseTicket): {
    status: BuildEvent["status"] | "pending" | "invalid";
    at?: string;
    packagesVerified: boolean;
    enabled: boolean;
    history: Array<{ attemptId: string; status: BuildEvent["status"]; at: string }>;
    round?: ReleaseBuildRound;
    review?: ReleaseBuildReview;
    readyForQa: boolean;
    readyForRelease: boolean;
    deviceVerified: boolean;
    released: boolean;
  } {
    const rows = this.store.releases.builds.history(t.id),
      last = rows[0];
    const history = rows.map(({ round, status, at }) => ({ attemptId: round.attemptId, status, at }));
    const gates = { readyForQa: false, readyForRelease: false, deviceVerified: false, released: false };
    const base = { enabled: !!this.trust, history, ...gates, packagesVerified: false };
    if (!last) return { ...base, status: "pending" };
    try {
      this.activeBuild(t);
      if (last.status === "verified") {
        if (!last.review || !this.trust) throw Error();
        this.buildHistory.verify(this.trust.artifactsDir, last.round, this.trust.publicKey, last.review);
        return { ...base, ...last, packagesVerified: true };
      }
      return { ...base, ...last };
    } catch {
      return { ...base, status: "invalid", round: last.round };
    }
  }
  private buildAction(t: ReleaseTicket, op: string, body: unknown) {
    const trust = this.trust;
    if (!trust) throw new DeliveryError("没有本机版本构建配置", 403);
    const builds = this.store.releases.builds;
    if (op === "build") {
      const { integrationHash, previousAttemptId } = OpenReleaseBuildSchema.parse(body);
      return builds.open(t, previousAttemptId, (attemptId, issuedAt) => {
        const { round } = this.buildInput(t, { attemptId, issuedAt, previousAttemptId });
        if (integrationHash !== round.integrationHash) throw new DeliveryError("集成回执已变化");
        return round;
      });
    }
    const selected = op === "review" ? ReviewReleaseBuildSchema.parse(body) : ClaimReleaseBuildSchema.parse(body);
    const { round } = this.activeBuild(t);
    if (selected.attemptId !== round.attemptId || selected.integrationHash !== round.integrationHash)
      throw new DeliveryError("构建任务或版本回执已过期");
    const check = () => {
      this.activeBuild(t);
    };
    if (op === "review") {
      let review;
      try {
        review = readReleaseBuild(trust.artifactsDir, round, trust.publicKey);
      } catch {
        throw new DeliveryError("双端安装包、签名或内置包核验未通过");
      }
      return builds.change(t, round, trust.publicKey, "review", check, undefined, review);
    }
    return builds.change(
      t,
      round,
      trust.publicKey,
      op === "claim" ? "claim" : "fail",
      check,
      ClaimReleaseBuildSchema.parse(body).signature
    );
  }
  private summary(version: string, records: RequirementRecord[], rounds: ReleaseAttempt[]) {
    const plan = this.plan(version, records);
    const { waves, conflicts } = plan.planned.length
      ? planScope(
          plan.planned,
          plan.planned.map((m) => m.reqId)
        )
      : { waves: [], conflicts: [] };
    const position = this.store.releases.runtime.position(version);
    const latest = rounds.find((r) => r.ticket.id === position.id),
      ticket = latest?.ticket;
    let status = "planning",
      message = "等待选择需求和冻结版本";
    if (latest) {
      try {
        assertReleaseCurrent(this.reg);
        if (!latest.receipt) {
          this.work(latest.ticket);
          status = latest.claimedAt ? "running" : "frozen";
          message = latest.claimedAt ? "正在组装与回归" : "等待独立集成执行器";
        } else {
          this.check(latest.ticket, latest.receipt);
          const result = latest.receipt.proof;
          status = result.status;
          message = result.status === "verified" ? "集成代码回归通过，待版本包与验收" : result.reason;
        }
      } catch (e) {
        status = "invalid";
        message = e instanceof DeliveryError ? e.message : "归档或签名变化，请复核";
      }
    }
    const build = ticket ? this.buildView(ticket) : undefined;
    if (build?.packagesVerified && status === "verified") message = "集成回归与双端验包通过，待端侧验收";
    const device = ticket ? this.devices.view(ticket, build) : undefined;
    if (device?.status === "preflight") message = "双端原包预检通过，待设备运行验证";
    if (device?.status === "verified") message = "双端运行冒烟通过，待业务验收与人工签收";
    if (device?.status === "superseded") message = "版本或构建已切换，待重新预检";
    if (device?.status === "failed" || device?.status === "blocked") message = "设备运行验证未通过";
    const blockers = [
      ...(device?.deviceVerified
        ? []
        : [
            device?.reason ??
              (device?.review
                ? "版本级运行验证未通过"
                : build?.packagesVerified
                ? "缺少版本级双端安装与启动运行证据"
                : "缺少版本级双端安装包及运行证据"),
          ]),
      "版本级设计、QA、发布审批及恢复验证待完成",
    ];
    if (status !== "verified") blockers.unshift("缺少有效集成回归");
    const gated = plan.planned.filter((m) => (!ticket || ticket.included.includes(m.reqId)) && !m.readyForIntegration);
    if (gated.length) blockers.unshift(gated.length + " 项需求未完成独立端侧与人工验收");
    return {
      ...plan,
      integrationHash: latest?.receipt && digest(latest.receipt),
      build,
      device,
      deviceVerified: !!device?.deviceVerified,
      readyForQa: !!device?.readyForQa,
      selection: position.event,
      waves,
      conflicts,
      status,
      message,
      latest,
      history: rounds.map((r) => ({
        id: r.ticket.id,
        restore: this.devices.restoration(r),
        at: r.ticket.at,
        reason: r.ticket.reason,
        included: r.ticket.included,
        deferred: r.ticket.deferred,
        status: r.receipt?.proof.status ?? (r.claimedAt ? "running" : "frozen"),
      })),
      releaseNotes: ticket?.planned.filter((m) => ticket.included.includes(m.reqId)).map((m) => m.title) ?? [],
      blockers,
      codeIntegrated: status === "verified",
      readyForIntegration: false,
      readyForRelease: false,
      released: false,
    };
  }
  download(path: string) {
    const m = /^\/api\/releases\/(rc-[\w-]+)\/packages\/(rd-[\w-]+)\/(android|ios)\/([a-f0-9]{64})$/.exec(path);
    if (!m) return;
    return this.devices.download(this.store.releases.find(m[1]!).ticket, m[2]!, m[3]!, m[4]!);
  }
  private verified(attempt: ReleaseAttempt) {
    const { ticket, receipt } = attempt;
    const view = this.summary(
      ticket.version,
      this.store.listRequirements(-1),
      this.store.releases.history(ticket.version)
    );
    if (!view.codeIntegrated || view.latest?.ticket.id !== ticket.id || receipt?.proof.status !== "verified")
      throw new DeliveryError("仅允许导出当前已核验的集成版本");
    return { ticket, receipt, view };
  }
  private delivery(attempt: ReleaseAttempt, verifyArchive: boolean) {
    const { ticket, receipt, view } = this.verified(attempt);
    if (view.device?.status === "invalid" || view.device?.status === "superseded")
      throw new DeliveryError("版本验收已失效，请重新预检");
    const build = view.build;
    if (!build?.packagesVerified || !build.round || !build.review || !this.trust)
      throw new DeliveryError("当前版本还没有核验通过的双端安装包");
    if (verifyArchive) {
      try {
        if (
          digest(readReleaseBuild(this.trust.artifactsDir, build.round, this.trust.publicKey)) !== digest(build.review)
        )
          throw Error();
      } catch {
        throw new DeliveryError("版本安装包归档有变化");
      }
    }
    return {
      schemaVersion: "m3.delivery.v1",
      ...(view.device?.round ? { device: view.device, deviceVerified: view.device.deviceVerified } : {}),
      ticket,
      receipt,
      receiptHash: digest(receipt),
      build,
      releaseNotes: view.releaseNotes,
      blockers: view.blockers,
      readyForQa: view.readyForQa,
      readyForIntegration: false,
      readyForRelease: false,
      released: false,
    };
  }
  private publication(attempt: ReleaseAttempt, full: boolean) {
    const d = this.delivery(attempt, full);
    const { device, build } = d;
    if (
      !this.trust ||
      !build.round ||
      !build.review ||
      !device?.round ||
      !device.preflight ||
      !device.roundHash ||
      !["preflight", "verified"].includes(device.status)
    )
      throw new DeliveryError("演练需要有效的双端原包预检或运行回执");
    try {
      return guardLocalPublication(
        {
          ticket: d.ticket,
          build: build.round,
          receipt: build.review.receipt,
          buildReceiptHash: build.review.receiptHash,
          integrationHash: d.receiptHash,
          device: device.round,
          preflight: device.preflight,
          deviceRoundHash: device.roundHash,
          memberHash: digest(build.round.members),
          deliveryHash: digest(d),
          deviceVerified: device.deviceVerified,
          blockers: d.blockers,
        },
        this.trust.profile
      );
    } catch {
      throw new DeliveryError("双端包身份、签名或渠道与演练策略不匹配");
    }
  }
  read(path: string) {
    if (path === "/api/releases") {
      const all = this.store.listRequirements(-1);
      const versions = new Set([
        ...all.map((r) => r.plan?.version).filter((v): v is string => !!v),
        ...this.store.releases.versions(),
      ]);
      return { versions: [...versions].sort().map((v) => this.summary(v, all, this.store.releases.history(v))) };
    }
    const match =
      /^\/api\/releases\/(rc-[\w-]+)(\/work|\/manifest|\/build|\/build-input|\/device-round|\/delivery|\/publication|\/publication-history|\/canary|\/canary-history)?$/.exec(
        path
      );
    if (!match) throw new DeliveryError("未知版本操作", 404);
    const attempt = this.store.releases.find(match[1]!);
    if (!match[2]) return attempt;
    if (match[2] === "/device-round") return this.devices.view(attempt.ticket);
    if (match[2] === "/build") return this.buildView(attempt.ticket);
    if (match[2] === "/build-input") return this.activeBuild(attempt.ticket);
    if (match[2] === "/canary-history") return this.store.releases.canaries.history(attempt.ticket.id);
    if (match[2] === "/canary")
      return this.store.releases.canaries.view(
        this.publication(attempt, false),
        LOCAL_CANARY_POLICY,
        decideLocalCanary
      );
    if (match[2] === "/publication-history") return this.store.releases.publications.history(attempt.ticket.id);
    if (match[2] === "/publication") return this.store.releases.publications.view(this.publication(attempt, false));
    if (match[2] === "/delivery") return this.delivery(attempt, true);
    if (match[2] === "/manifest") {
      const { ticket, receipt, view } = this.verified(attempt);
      return {
        schemaVersion: "m3.handoff.v1",
        ticket,
        receipt,
        receiptHash: digest(receipt),
        releaseNotes: view.releaseNotes,
        blockers: view.blockers,
        codeIntegrated: view.codeIntegrated,
        readyForIntegration: view.readyForIntegration,
        readyForRelease: view.readyForRelease,
        released: view.released,
      };
    }
    if (attempt.receipt || attempt.claimedAt) throw new DeliveryError("本轮已领取或已有结果，请重新封版");
    assertReleaseCurrent(this.reg);
    return this.work(attempt.ticket);
  }
  write(path: string, body: unknown) {
    const canary = /^\/api\/releases\/(rc-[\w-]+)\/canary$/.exec(path);
    if (canary) {
      const command = LocalCanaryCommandSchema.parse(body);
      const attempt = this.store.releases.find(canary[1]!);
      // Decisions re-read signed archives. Each observation also checks the live M3 selection and file stamps.
      if (command.action !== "observe") this.publication(attempt, true);
      return this.store.releases.canaries.apply(
        command,
        () => this.publication(attempt, false),
        LOCAL_CANARY_POLICY,
        decideLocalCanary
      );
    }
    const publication = /^\/api\/releases\/(rc-[\w-]+)\/publication$/.exec(path);
    if (publication) {
      const command = PublicationCommandSchema.parse(body);
      const attempt = this.store.releases.find(publication[1]!);
      // Full archive check once per command. Inside each transaction rebuild the live selection,
      // including the signed file stamps. The executor then hashes each original package itself.
      if (digest(this.publication(attempt, true)) !== command.manifestHash)
        throw new DeliveryError("演练清单已变化，请刷新后重新确认");
      return this.store.releases.publications.apply(
        command,
        () => this.publication(attempt, false),
        (m, p) => {
          try {
            const dir = evidenceDirectory(this.trust!.artifactsDir, m.releaseId, m.attemptId);
            return readEvidenceFile(
              dir,
              p.platform === "android" ? "android.apk" : "ios.ipa",
              undefined,
              512 * 1024 * 1024
            );
          } catch {
            throw new DeliveryError("读取当前演练原包失败");
          }
        }
      );
    }
    const runtime = /^\/api\/releases\/(rc-[\w-]+)\/(device-round|device-review|restore)$/.exec(path);
    if (runtime) {
      const { ticket } = this.store.releases.find(runtime[1]!);
      if (runtime[2] === "restore") return this.devices.restore(ticket, body);
      return runtime[2] === "device-round" ? this.devices.open(ticket, body) : this.devices.review(ticket, body);
    }
    const build = /^\/api\/releases\/(rc-[\w-]+)\/build(?:-(claim|fail|review))?$/.exec(path);
    if (build) return this.buildAction(this.store.releases.find(build[1]!).ticket, build[2] ?? "build", body);
    const claim = /^\/api\/releases\/(rc-[\w-]+)\/claim$/.exec(path);
    if (claim) {
      if (
        !body ||
        typeof body !== "object" ||
        Object.keys(body).length !== 1 ||
        !("signature" in body) ||
        typeof body.signature !== "string"
      )
        throw new DeliveryError("领取参数错误", 400);
      return this.store.releases.claim(claim[1]!, body.signature, this.reg.config.publicKey, (t) => {
        assertReleaseCurrent(this.reg);
        this.work(t);
      });
    }
    const receipt = /^\/api\/releases\/(rc-[\w-]+)\/receipt$/.exec(path);
    if (receipt) {
      return this.store.releases.receive(receipt[1]!, body, (t, r) => {
        if (r.proof.status === "verified") assertReleaseCurrent(this.reg);
        this.check(t, r);
      });
    }
    if (path !== "/api/releases") throw new DeliveryError("未知版本操作", 404);
    const input = ReleaseRequestSchema.parse(body);
    const resolve = () => {
      assertReleaseCurrent(this.reg);
      const { snapshot, planned } = this.plan(input.version, this.store.listRequirements(-1));
      if (snapshot !== input.snapshot) throw new DeliveryError("计划已变化，请刷新");
      const scope = planScope(planned, input.include);
      if (scope.conflicts.length) throw new DeliveryError(scope.conflicts.join(" · "));
      if (scope.ordered.some((m) => m.blocked || !m.owner)) throw new DeliveryError("存在阻塞需求或未登记负责人");
      return { ...scope, planned };
    };
    if (input.action === "develop") {
      const { ordered } = resolve();
      const waiting = ordered.filter(
        (m) => !m.candidateId && !this.store.tasks.dependencies(this.store.getRequirement(m.reqId)!).length
      );
      if (!waiting.length) throw new DeliveryError("没有就绪的开发任务，请先核对依赖或候选");
      return { jobs: this.store.tasks.submitNativeBatch(waiting, resolve).map(publicTask) };
    }
    return this.store.releases.freeze(input, () => {
      const { ordered, planned, deferred } = resolve();
      const manifests = ordered.map((m) => this.manifest(m));
      const { head, tree } = this.reg.base,
        baseline = manifests[0]!.receipt.proof.baseline;
      if (
        manifests.some(
          (m) =>
            m.receipt.proof.baseline !== baseline ||
            m.receipt.proof.ticket.subject.head !== head ||
            m.receipt.proof.ticket.subject.tree !== tree
        )
      )
        throw new DeliveryError("候选基线不一致");
      const probes = probesFor(
        this.reg.config,
        ordered.map((m) => m.module)
      ).map(digest);
      if (ordered.length > 1 && !probes.length) throw new DeliveryError("多需求集成需配置匹配的跨需求场景");
      return {
        planned,
        included: ordered.map((m) => m.reqId),
        deferred,
        config: this.reg.hash,
        keyId: this.reg.keyId,
        head,
        tree,
        baseline,
        patch: sha256(mergedPatch(manifests)),
        probes,
      };
    });
  }
}
