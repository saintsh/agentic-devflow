import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { checkFreeze, fingerprint, sha } from "./support/freeze.mjs";
import { scoreRoute, signed } from "./support/evidence.mjs";

it("separates the exact callback and the screen from a match on the helper alone", () => {
  const expected = { source:"util.ts", symbol:"merge", caller:"owner.ts", hook:"useOwner",
    handler:"create", line:30, host:"Screen.tsx" };
  const route = { source:expected.caller, component:expected.hook, handler:expected.handler, line:30 };
  const ctx = { mission:{ source:"util.ts",symbol:"merge" }, trace:{ routes:[route], hosts:[{source:"Other.tsx"}] } };
  expect(scoreRoute(ctx,expected)).toEqual({target:true,call:true,host:false});
  route.line = 45;
  ctx.trace.hosts.push({source:"Screen.tsx"});
  expect(scoreRoute(ctx,expected)).toEqual({target:true,call:false,host:true});
  ctx.mission.source = "unrelated.ts";
  route.line = 30;
  expect(scoreRoute(ctx,expected)).toEqual({target:false,call:false,host:true});
});

it("detects altered observation bytes and a different key even when that signature is valid", () => {
  const pair = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const pub = (key: typeof pair.publicKey) => key.export({type:"spki",format:"pem"});
  const pin = sha(pair.publicKey.export({type:"spki",format:"der"}));
  const bytes = Buffer.from('{"planFrozen":false}');
  const sig = sign(null,bytes,pair.privateKey);
  expect(signed(bytes,sig,pub(pair.publicKey),pin).planFrozen).toBe(false);
  expect(() => signed(Buffer.from('{"planFrozen":true}'),sig,pub(pair.publicKey),pin)).toThrow(/signature/);
  expect(() => signed(bytes,sign(null,bytes,other.privateKey),pub(other.publicKey),pin)).toThrow(/key/);
});

it("checks untracked source, emitted runtime code, additions and dependency locks independent of Git", () => {
  const root = mkdtempSync(join(tmpdir(),"m271-freeze-"));
  const put = (name:string, content = "") => {
    const target = join(root,name);
    mkdirSync(dirname(target),{recursive:true});
    writeFileSync(target,content);
  };
  try {
    for (const dir of ["apps/cli","packages/cli-drivers","packages/core-types","packages/durable-engine","packages/verifier-engine"])
      for (const name of ["package.json","tsconfig.json","src/index.ts","dist/index.js"]) put(dir+"/"+name);
    for (const path of ["pnpm-lock.yaml","package.json","tsconfig.base.json","pnpm-workspace.yaml",
      "apps/cli/src/requirement-model.ts","apps/cli/dist/project-change.js","packages/verifier-engine/src/child-count.ts",
      "packages/verifier-engine/dist/child-count.js","packages/verifier-engine/dist/requirement-delivery.js"]) put(path);
    const frozen = fingerprint(root);
    for (const path of ["apps/cli/src/requirement-model.ts","packages/verifier-engine/dist/child-count.js","pnpm-lock.yaml"]) {
      put(path,"drift");
      expect(() => checkFreeze(root,frozen)).toThrow(/changed/);
      put(path);
    }
    expect(checkFreeze(root,frozen)).toEqual(frozen);
    put("apps/cli/src/new.ts");
    expect(() => checkFreeze(root,frozen)).toThrow(/changed/);
  } finally {
    rmSync(root,{recursive:true,force:true});
  }
});
