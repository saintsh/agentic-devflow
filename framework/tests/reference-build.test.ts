import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeReleaseReadiness } from "@client-agent-os/durable-engine";
import { digest, inspectArtifact, readPlatformReceipt } from "@client-agent-os/verifier-engine";
import { runReferenceBuild } from "../packages/verifier-engine/src/reference-build.js";
import { checkPodLock } from "../packages/verifier-engine/src/reference-native-build.js";
import { fixture, publicKey } from "./native-candidate-fixture.js";
import { embedded, platformFixture } from "./platform-fixture.js";
import { fixtureApp } from "./acceptance-fixture.js";

// Exercise the real freeze, signing, publication, history and gate. Only the OS tools and HTTP transport are replaced.
const tools = vi.hoisted(() => ({
  buildAndroid: vi.fn(), buildIos: vi.fn(), inspectApk: vi.fn(), inspectIpa: vi.fn(), referenceSigning: vi.fn(),
}));
vi.mock("../packages/verifier-engine/src/reference-signing.js",()=>tools);
vi.mock("../packages/verifier-engine/src/reference-native-build.js",async original=>({
  ...await original<object>(),buildAndroid:tools.buildAndroid,buildIos:tools.buildIos,
  referenceVersion:()=>({ version:"1.2.3",buildId:"123" }),
}));
vi.mock("../packages/verifier-engine/src/rn-workspace.js",async original=>({
  ...await original<object>(),
  withSealedRnTree:(root: string,_a:unknown,_b:unknown,_c:unknown,run:(r:string)=>unknown)=>run(root),
}));
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});

function setup() {
  const ci = platformFixture();
  const root = realpathSync(ci.root);
  const keys = generateKeyPairSync("ed25519");
  const ciPublicKey = keys.publicKey.export({format:"pem",type:"spki"}).toString();
  const f = fixture({artifactsDir:root,ciPublicKey,profiles:[ci.profile]},embedded);
  f.claim(); f.receive();
  const {candidateId,manifestHash} = f.approve();
  const {store,reqId}=f;
  const subject={revision:1,candidateId,manifestHash};
  const round=store.openPlatformRound(reqId,{...subject,previousAttemptId:null});
  const selection={...subject,attemptId:round.attemptId};
  const snapshot=()=>{
    const req=store.getRequirement(reqId)!,rc=req.candidate!,state=rc.platformReview!;
    return {reqId,...subject,...state,roundHash:digest(state.round),codeAttemptId:rc.attemptId,
      checks:rc.checks,readiness:computeReleaseReadiness(req)};
  };
  vi.stubGlobal("fetch",vi.fn(async(url:URL,options:RequestInit)=>{
    if(url.pathname.endsWith("/candidate")) return Response.json(store.deliveryManifest(reqId));
    if(url.pathname.endsWith("/platform-review")) store.reviewPlatformRound(reqId,JSON.parse(String(options.body)));
    return Response.json(snapshot());
  }));
  tools.referenceSigning.mockReturnValue({profile:ci.profile,apple:{}});
  const command=(name:"android"|"ios",stage:string)=>{
    writeFileSync(join(stage,name==="ios"?"ios.ipa":"android.apk"),ci.files[name]);
    return {builtAt:new Date().toISOString(),toolchain:"test"};
  };
  tools.buildAndroid.mockImplementation(async(_:string,out:string)=>command("android",out));
  tools.buildIos.mockImplementation(async(_:string,_r:string,out:string)=>command("ios",out));
  tools.inspectApk.mockReturnValue({...ci.profile.targets[0],version:"1.2.3",buildId:"123"});
  tools.inspectIpa.mockReturnValue({...ci.profile.targets[1],version:"1.2.3",buildId:"123"});
  const repo=join(root,"repo"),objects=join(root,"objects");
  mkdirSync(repo);mkdirSync(objects);
  const run=(url="http://127.0.0.1:4310",key=keys.privateKey)=>runReferenceBuild(new URL(url),reqId,selection,
    {repo,objects,artifactsDir:root,codeKey:publicKey},key);
  return {run,round,ciPublicKey,root,dir:ci.path(round),snapshot,advance:()=>store.openPlatformRound(reqId,
    {...subject,previousAttemptId:round.attemptId}),preview:()=>store.buildWorkspaceOverview().previewBuilds};
}

describe("Reference installation packages without device access",()=>{
  it("publishes one signed pair without inventing smoke, download links or QA clearance",async()=>{
    const {run,round,root,ciPublicKey,snapshot,dir,preview}=setup();
    await run();
    const review=readPlatformReceipt(root,round,ciPublicKey);
    expect(review.platforms).toHaveLength(2);
    expect(review.platforms.every(p=>p.packageVerified&&!p.smokePassed&&!p.qaReady)).toBe(true);
    expect(review.receipt.reports.every(r=>!("smoke" in r))).toBe(true);
    expect(snapshot().readiness).toMatchObject({codeVerified:true,readyForQa:false,readyForRelease:false});
    expect(preview()).toEqual([]);
    await expect(run()).rejects.toThrow(/封存/);
    expect(tools.buildIos).toHaveBeenCalledTimes(1);
    const apk=join(dir,"android.apk");
    const bytes=readFileSync(apk);
    bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
    writeFileSync(apk,bytes);
    expect(readPlatformReceipt(root,round,ciPublicKey).platforms[0]!.packageVerified).toBe(false);
  });
  it("checks the local endpoint and independent key before touching a checkout",async()=>{
    const {run}=setup();
    await expect(run("https://example.org")).rejects.toThrow(/本机/);
    await expect(run(undefined,generateKeyPairSync("ed25519").privateKey)).rejects.toThrow(/计划/);
    expect(tools.buildAndroid).not.toHaveBeenCalled();
  });
  it("rejects an obsolete round even if builds already succeeded",async()=>{
    const {run,dir,advance}=setup();
    const inspect=tools.inspectApk.getMockImplementation()!;
    tools.inspectApk.mockImplementationOnce(()=>{advance();return inspect()});
    await expect(run()).rejects.toThrow(/计划/);
    expect(existsSync(dir)).toBe(false);
  });
  it.each(["build","version","signer","embedded"])("fails closed on %s and leaves the round unsealed",async fault=>{
    const {run,snapshot,dir}=setup();
    if(fault==="build") tools.buildIos.mockRejectedValueOnce(new Error("xcodebuild failed"));
    if(fault==="version") tools.inspectIpa.mockReturnValueOnce({version:"0.0.1",buildId:"123"});
    if(fault==="signer") tools.inspectApk.mockReturnValueOnce({version:"1.2.3",buildId:"123",signingIdentity:"other"});
    if(fault==="embedded") tools.buildAndroid.mockImplementationOnce(async (r:string,out:string)=>{
      writeFileSync(join(out,"android.apk"),fixtureApp(r,"android",{"assets/index.android.bundle":Buffer.alloc(embedded.android.length)}));
      return {builtAt:new Date().toISOString(),toolchain:"test"};
    });
    await expect(run()).rejects.toThrow({build:/xcodebuild/,version:/版本/,signer:/签名身份/,embedded:/内置包/}[fault]);
    expect(snapshot().receiptHash).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  });
  it("rejects dependency changes even on known pod names under an unregistered lock",()=>{
    const lock="  Yoga: "+"f".repeat(40);
    expect(()=>checkPodLock(lock,lock)).not.toThrow();
    expect(()=>checkPodLock(lock,"  Yoga: "+"0".repeat(40))).toThrow(/依赖/);
    expect(()=>checkPodLock(lock,lock+"\n  Other: 1.0")).toThrow(/依赖/);
  });
  it("identifies the iOS launch stub even with a debug dylib ahead of it",()=>{
    const {root}=setup();
    const library=Buffer.alloc(32);
    library.writeUInt32LE(0xfeedfacf);
    library.writeUInt32LE(6,12);
    expect(inspectArtifact(fixtureApp(join(root,"repo"),"ios",{"Payload/Demo.app/Demo.debug.dylib":library}))).toBe("ios-device");
  });
});
