import type { EngineeringLibrary } from "./engineering-library.js";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { ReleaseConfigSchema, type ReleaseConfig } from "@client-agent-os/core-types";
import { DeliveryError, type RequirementLifecycleStore, type Task } from "@client-agent-os/durable-engine";
import { digest, nativeKeyId } from "@client-agent-os/verifier-engine";
import { nativeSnapshot, testPath, type NativeProfile } from "@client-agent-os/verifier-engine/native";
import { FlowDrafts, type readFlow } from "./native-flow.js";
import { NativeDrafts, loadNativeProfile } from "./native-drafts.js";
import { NativeAuthority } from "./native-authority.js";

export function readRelease(file: string) {
  const path = realpathSync(file);
  const config = ReleaseConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const keyId = nativeKeyId(config.publicKey);
  const profiles = config.profiles.map((entry) => {
    const profile = loadNativeProfile(realpathSync(entry.profile))!;
    const authority = JSON.parse(readFileSync(entry.authority, "utf8")) as {
      publicKey: string;
      previousKeys?: string[];
      module: string;
      profile: string;
    };
    if (
      profile.mode !== "review" ||
      authority.module !== profile.module ||
      authority.profile !== digest(profile) ||
      [authority.publicKey, ...(authority.previousKeys ?? [])].some((k) => nativeKeyId(k) === keyId)
    )
      throw new DeliveryError("集成和单需求验签身份必须独立");
    return { profile, authority, ...{ file: realpathSync(entry.profile), auth: realpathSync(entry.authority) } };
  });
  const base = profiles[0]!.profile;
  const modules = profiles.map((v) => v.profile.module);
  const hidden = [path, realpathSync(config.objects), ...profiles.flatMap((p) => [p.file, p.auth])];
  if (
    config.objects !== hidden[1] ||
    hidden.some((k) => k === base.repo || k.startsWith(base.repo + "/")) ||
    new Set(modules).size !== modules.length ||
    profiles.some(({ profile: p }) => p.repo !== base.repo || p.head !== base.head || p.tree !== base.tree)
  )
    throw new DeliveryError("多需求注册需要同一业务基线、不重复的模块和独立归档目录");
  for (const p of config.probes) {
    if (
      !testPath(p.suite) ||
      p.modules.some((m) => !modules.includes(m)) ||
      new Set(p.modules).size !== p.modules.length ||
      new Set(p.methods).size !== p.methods.length
    )
      throw new DeliveryError("组合检查登记错误");
  }
  if (new Set(config.probes.map(digest)).size !== config.probes.length) throw new DeliveryError("组合检查重复");
  return { config, profiles, base, keyId, hidden, hash: digest([config, profiles]) };
}
export type Registry = ReturnType<typeof readRelease>;
export function assertReleaseCurrent(reg: Registry) {
  const { head, tree } = nativeSnapshot(reg.base.repo);
  if (readRelease(reg.hidden[0]!).hash !== reg.hash || head !== reg.base.head || tree !== reg.base.tree)
    throw new DeliveryError("业务工程、配置或验收基线已变化，请重新冻结");
}
export function probesFor(config: ReleaseConfig, modules: string[]) {
  return config.probes.filter((p) => p.modules.every((m) => modules.includes(m)));
}

export function registerNative(
  store: RequirementLifecycleStore,
  options: {
    team: boolean;
    knowledge?: EngineeringLibrary;
    flow?: { profile: ReturnType<typeof readFlow>; file: string; objects: string; auth?: string };
    registry?: Registry;
    profile?: NativeProfile;
    file?: string;
    auth?: string;
    hidden: string[];
  }
) {
  const { registry, team } = options;
  const fallback = new NativeDrafts(store, options.profile, options.file, team, options.hidden, undefined, !registry, options.knowledge);
  const modules = new Map<
    string,
    {
      profile: NativeProfile | ReturnType<typeof readFlow>;
      drafts: NativeDrafts | FlowDrafts;
      authority?: NativeAuthority;
    }
  >();
  if (registry) {
    for (const { profile, file, auth } of registry.profiles) {
      const drafts = new NativeDrafts(
        store,
        profile,
        file,
        false,
        [...registry.hidden, ...options.hidden],
        undefined,
        false,
        options.knowledge
      );
      const authority = new NativeAuthority(store, profile, auth, false);
      modules.set(profile.module, { profile, drafts, authority });
    }
    const enrolled = (key: string) => {
      const item = modules.get(key);
      if (!item?.authority) throw new DeliveryError("原生模块未登记", 403);
      return item;
    };
    store.tasks.nativeSpec = (r) => enrolled(r.targetModule).drafts.spec(r);
    store.promotions.authority = (module) => enrolled(module).authority!.trust(module);
    store.promotions.input = (job, r, hash) => enrolled(r.targetModule).authority!.materialize(job, r, hash);
  } else if (options.profile) {
    const authority =
      !team && options.auth ? new NativeAuthority(store, options.profile, resolve(options.auth)) : undefined;
    modules.set(options.profile.module, { drafts: fallback, profile: options.profile, authority });
  }
  if (options.flow) {
    const { profile, file, objects } = options.flow;
    if (team || modules.has(profile.module)) throw new DeliveryError("跨模块登记冲突或团队身份未授权", 403);
    const auth = options.flow.auth && realpathSync(options.flow.auth);
    const authority = auth ? new NativeAuthority(store, profile, auth, false) : undefined;
    const drafts = new FlowDrafts(store, profile, file, objects, [...options.hidden, ...auth ? [auth] : []], undefined, options.knowledge);
    const single = store.tasks.nativeSpec!;
    store.tasks.nativeSpec = (r) => (r.targetModule === profile.module ? drafts.spec(r) : single(r));
    if (authority) {
      const previous = store.promotions.authority, materialize = store.promotions.input;
      store.promotions.authority = module => {
        if (module === profile.module) return authority.trust(module);
        if (!previous) throw new DeliveryError("原生模块未登记", 403);
        return previous(module);
      };
      store.promotions.input = (job, r, hash) => {
        if (r.targetModule === profile.module) return authority.materialize(job, r, hash);
        if (!materialize) throw new DeliveryError("原生模块未登记", 403);
        return materialize(job, r, hash);
      };
    }
    modules.set(profile.module, { profile, drafts, authority });
  }
  const forModule = (name?: string) =>
    modules.get(name ?? "") ?? { profile: undefined, drafts: fallback, authority: undefined };
  const forJob = (job: Task) => forModule(store.getRequirement(job.reqId)?.targetModule);
  return { modules, forModule, forJob };
}
