import type {
  DirectoryAction,
  EmployeeRole,
  GovernanceAction,
  HandoffCommand,
  Handoff,
  GovernanceView,
  PairedDecision,
} from "@client-agent-os/core-types";
export type RegistrationCard = {
  application?: { policy: "preserve" | "public-cdn"; strategy: "direct" | "guard"; checks: number; conflicts: number };
  shared?: { version: string; checks: number; origin?: "project"; label?: string };
  prevention?: { label:string; sources:number; checks:number };
  key:string; goal:string; pages:string[]; field:string; operation:string; criteria:string[];
  title:string; prdMarkdown:string; checks:number; source?:string;
};
export type QualityState = {
  takeover?: {actor:string; at:string; reason:string};
  draft?: {
    source:{id:string; receipt:string; patch:string; evidence:string; parent:string};
    origin:"target"|"team"; actual:string; expected:string; title:string; prdMarkdown:string;
    reportedBy:string; at:string; resolved?:{child:string; receipt:string; patch:string; at:string};
  };
};
export type IntegrationView = {
  status: "ready"|"running"|"passed"|"blocked"|"interrupted";
  modules: string[]; key:string; id?:string; tests?:number; compatibility?:number; paths?:number; capabilities?:number;
};
export type Session = {
  integration?:boolean;
  registration?: RegistrationCard;
  id: string;
  role: EmployeeRole;
  module: string;
  sequence: number;
  suspended: boolean;
  repairReceipt?: string;
  budgetStudy?: PairedDecision & { role: "scheduled" | "comparison" };
  federation?: { revision: number; expires: number };
  members?: { id: string; role: EmployeeRole; revoked: boolean; disabled?: boolean }[];
};
export type DeliveryProgress = {
  stage: "queue" | "generation" | "public" | "target" | "independent" | "rebuild" | "receipt";
  reason: string | null;
  createdAt: string;
  finishedAt: string | null;
  calibrated: boolean;
  targetRequired?: boolean;
  runtime?: { status: string; rn: string; tests: number; elapsedMs: number; fingerprint: string };
  parentReceipt?: string;
  originBlocked?: boolean;
  bundleQueueMs?: number;
  bundleMs?: number;
  agentMs: number | null;
  rebuildMs: number | null;
  usage: { input: number; cached: number; output: number; total: number } | null;
};
export type Checkpoint = {
  observation?: {actor:string;at:string;cursor:number;note:string;evidence:string};
  handoff?: Handoff;
  quality?: QualityState;
  progress?: DeliveryProgress;
  version: "enterprise.receipt.v1";
  reqId: string;
  revision: number;
  decision: GovernanceView;
  job: null | { id: string; request?: string; status: string; calls: number; recoveries: number };
  receipt?: string;
  bound?: boolean;
  verified?: boolean;
  policy?: string;
  tests?: number;
  patch?: string;
  outcome?: string | null;
  correction?: string | null;
};
export type RequestDraft = { title: string; prdMarkdown: string; targetModule: string; platforms: string[] };
export type DeliveryRequest = RequestDraft & { reqId: string; revision: number; techDesign: unknown };
// Inspect the final clarified receipt before reserving an automatic job.
// This never grants access. Dispatch must still check the live policy again.
export function automaticAdmission(
  request: DeliveryRequest,
  receipt: Checkpoint,
  expected: { budget: GovernanceView["budget"]; policy: string }
) {
  const d = receipt.decision;
  const checks = {
    reqId: request.reqId, revision: request.revision, module: request.targetModule,
    project: "reference", status: "ready", risk: "low", level: "L4", capability: "complete",
    sampled: false, failures: 0, release: "human", readyForQa: false,
    budget: expected.budget, policy: expected.policy,
  } as const;
  const mismatch: string[] = (Object.keys(checks) as (keyof typeof checks)[]).filter(k => d[k] !== checks[k]);
  if (receipt.version !== "enterprise.receipt.v1" || receipt.reqId !== request.reqId ||
      receipt.revision !== request.revision || receipt.receipt) mismatch.push("receipt");
  if (receipt.job !== null) mismatch.push("job");
  for (const role of ["required","approved"] as const)
    if (!Array.isArray(d[role]) || d[role].length) mismatch.push(role);
  return { status:d.status, risk:d.risk, level:d.level, mismatch };
}

export class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
type Recovery = { method: "GET" | "POST"; path: string; attempt: number; status: number };
const transient = new Set([0, 408, 429, 502, 503, 504]);
function expectValid(value: unknown): asserts value {
  if (!value) throw Error("任务版本、权限或回执不一致，不能认定为交付成功");
}
// Shared by the workbench and the unattended collector. Never replay a POST.
// A lost write acknowledgement must be reconciled from the server journal.
export class EnterpriseClient {
  constructor(
    private origin: string,
    private token: string,
    private send: typeof fetch = globalThis.fetch.bind(globalThis),
    private onRecovery: (fault: Recovery) => void = () => {}
  ) {
    const u = new URL(origin);
    expectValid(
      u.origin === origin && u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
    );
  }
  private async call<T>(path: string, body?: unknown): Promise<T> {
    const method = body === undefined ? "GET" : "POST";
    expectValid(/^[\w-]+(?:\/[\w-]+)*$/.test(path));
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined, text: string | undefined;
      try {
        response = await this.send(this.origin + "/api/" + path, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(30000),
          headers: {
            "cache-control": "no-store",
            authorization: "Bearer " + this.token,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        text = await response.text();
      } catch {
        /* An interrupted body is an unknown write, never a second dispatch. */
      }
      if (response?.ok && text !== undefined) return JSON.parse(text) as T;
      const status = response && !response.ok ? response.status : 0;
      if (!transient.has(status) || attempt >= 3)
        throw new RequestError(status, "企业服务未接受操作，请重新核对身份与当前版本（" + status + "）");
      this.onRecovery({ method, path, attempt, status });
      if (method === "POST") throw new RequestError(status, "操作回执丢失，需要核对任务记录");
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
  integration(key?:string) {
    return this.call<IntegrationView>("integration",key ? {key}:undefined);
  }
  identity() {
    return this.call<Session>("identity");
  }
  control(input: DirectoryAction) {
    return this.call<DirectoryAction>("identity", input);
  }
  async list() {
    return (await this.call<{ requirements: DeliveryRequest[] }>("requirements")).requirements;
  }
  async register(card: RegistrationCard) {
    try {
      return (await this.call<{requirement: DeliveryRequest}>("registration",{key:card.key})).requirement;
    } catch(e) {
      if (!(e instanceof RequestError && transient.has(e.status))) throw e;
      const found=(await this.list()).filter(r=>r.title===card.title && r.prdMarkdown===card.prdMarkdown);
      expectValid(found.length===1);
      return found[0]!;
    }
  }
  async observe(before: Checkpoint, actor: string, note: string) {
    expectValid(before.handoff?.phase==="received" && before.verified && before.receipt && before.patch && before.job);
    const cmd={ action:"observe",note,jobId:before.job.id,revision:before.revision,receipt:before.receipt,patch:before.patch,cursor:before.handoff.cursor };
    try { await this.call("requirements/"+before.reqId+"/quality",cmd); }
    catch(e) { if(!(e instanceof RequestError && transient.has(e.status)))throw e; }
    const after=await this.checkpoint(before);
    const saved=after.observation;
    expectValid(after.receipt===cmd.receipt && after.patch===cmd.patch && saved?.cursor===cmd.cursor &&
      saved.actor===actor && saved.note===note.trim() && /^[a-f0-9]{64}$/.test(saved.evidence));
    return after;
  }
  async quality(before:Checkpoint, actor:string, input:{action:"defect";actual:string;expected:string}|{action:"takeover";reason:string}) {
    expectValid(before.receipt && before.job);
    const body={...input,receipt:before.receipt,jobId:before.job.id,revision:before.revision,
      ...(input.action==="defect"?{patch:before.patch}:{})};
    try {
      await this.call("requirements/"+before.reqId+"/quality",body);
    } catch(e) {
      if (!(e instanceof RequestError && transient.has(e.status))) throw e;
    }
    const cp=await this.checkpoint(before), q=cp.quality;
    expectValid(cp.receipt===body.receipt && (input.action==="defect"?
      !cp.verified && q?.draft && q.draft.source.patch===body.patch && q.draft.reportedBy===actor &&
      q.draft.actual===input.actual.trim() && q.draft.expected===input.expected.trim():
      q?.takeover?.actor===actor && q.takeover.reason===input.reason.trim()));
    return cp;
  }
  async create(body: RequestDraft) {
    return (await this.call<{ requirement: DeliveryRequest }>("requirements", body)).requirement;
  }
  async clarify(r: DeliveryRequest) {
    return (
      await this.call<{ requirement: DeliveryRequest }>("requirements/" + r.reqId + "/clarify", {
        revision: r.revision,
      })
    ).requirement;
  }
  async patch(before: Checkpoint) {
    expectValid(before.job && before.verified && before.receipt);
    const p = await this.call<{
      jobId: string;
      revision: number;
      stale: boolean;
      calibration?: { diff?: string };
      turns: { diff?: string }[];
    }>("jobs/" + before.job.id + "/proposals");
    const diff = p.calibration ? p.calibration.diff : p.turns[0]?.diff;
    expectValid(!p.stale && p.jobId === before.job.id && p.revision === before.revision && diff);
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(diff));
    expectValid(Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("") === before.patch);
    return diff;
  }
  async checkpoint(r: Pick<DeliveryRequest, "reqId" | "revision">) {
    const c = await this.call<Checkpoint>("requirements/" + r.reqId + "/receipt");
    expectValid(
      c.version === "enterprise.receipt.v1" &&
        c.reqId === r.reqId &&
        c.revision === r.revision &&
        c.decision?.reqId === r.reqId &&
        c.decision.revision === r.revision &&
        c.decision.readyForQa === false &&
        c.decision.release === "human"
    );
    if (c.receipt)
      expectValid(
        c.job && /^[a-f0-9]{64}$/.test(c.receipt) && /^[a-f0-9]{64}$/.test(c.policy ?? "") && c.job.calls <= 1
      );
    if (c.decision.engineeringAccepted || c.verified)
      expectValid(
        c.verified && c.bound && c.receipt && c.job?.status === "completed" && c.outcome === "review" && c.tests
      );
    return c;
  }
  async dispatch(before: Checkpoint, key: string) {
    expectValid(!before.job && before.decision.status === "ready");
    let expected: string | undefined;
    try {
      const j = await this.call<{ jobId: string }>("requirements/" + before.reqId + "/dev", {
        requestId: key,
        revision: before.revision,
        driverMode: "native-codex",
      });
      expectValid(j.jobId);
      expected = j.jobId;
    } catch (e) {
      if (!(e instanceof RequestError && transient.has(e.status))) throw e;
    }
    const c = await this.checkpoint(before);
    expectValid(
      c.job &&
        c.job.request === key &&
        (!expected || c.job.id === expected) &&
        c.decision.binding === before.decision.binding
    );
    return c;
  }
  async handoff(before: Checkpoint, actor: string, action: HandoffCommand["action"], reason: string) {
    expectValid(before.handoff && before.receipt && before.patch && before.verified && before.bound);
    const cmd: HandoffCommand = { action, reason: reason.trim(), revision: before.revision,
      cursor: before.handoff.cursor, patch: before.patch, receipt: before.receipt };
    try {
      await this.call("requirements/" + before.reqId + "/handoff", cmd);
    } catch (e) {
      if (!(e instanceof RequestError && transient.has(e.status))) throw e;
    }
    const after = await this.checkpoint(before);
    const event = after.handoff?.events.find(e => e.seq > cmd.cursor);
    expectValid(after.verified && after.receipt === cmd.receipt && after.patch === cmd.patch &&
      after.decision.binding === before.decision.binding && event?.active &&
      event.actor === actor && event.action === cmd.action && event.reason === cmd.reason);
    return after;
  }
  async decide(before: Checkpoint, actor: string, action: GovernanceAction["action"], reason: string, reviewSeconds?: number) {
    const target = before.decision;
    try {
      await this.call("requirements/" + before.reqId + "/governance", {
        action,
        reason,
        ...(reviewSeconds === undefined ? {} : { reviewSeconds }),
        revision: before.revision,
        binding: target.binding,
      });
    } catch (e) {
      if (!(e instanceof RequestError && transient.has(e.status))) throw e;
    }
    const c = await this.checkpoint(before);
    const old = new Set(target.events.map((e) => e.hash));
    const events = c.decision.events.filter(
      (e) => !old.has(e.hash) && e.actor === actor && e.action === action && e.reason === reason.trim()
    );
    expectValid(
      events.length === 1 &&
        (reviewSeconds === undefined || c.decision.approval?.decisions.some(d =>
          d.hash === events[0]!.hash && d.seconds === reviewSeconds)) &&
        (action === "restore" || c.decision.binding === target.binding) &&
        c.receipt === before.receipt
    );
    return c;
  }
}
