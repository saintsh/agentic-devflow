import { referenceTarget } from "@client-agent-os/core-types";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { VerificationProfile } from "@client-agent-os/core-types";
import { sha256 } from "./manifest.js";
import { git } from "./project-snapshot.js";

const app = referenceTarget.appId;
const service = app + ".NotificationService";
export const buildTools = () => join(process.env.ANDROID_HOME ?? join(homedir(),"Library/Android/sdk"), "build-tools/36.0.0");
const development = { android: "reference-develop-debug", ios: "reference-iphoneos-development" };
const command = (exe: string, args: string[], input?: Buffer | string) =>
  execFileSync(exe, args, { input, stdio: ["pipe","pipe","pipe"], timeout: 60_000, maxBuffer: 8 * 1024 * 1024 });
const raw = (plist: Buffer, key: string) =>
  command("/usr/bin/plutil", ["-extract", key, "raw", "-o", "-", "-"], plist).toString().trim();

function provisioning(path: string, expected: string, device?: string) {
  const plist = command("/usr/bin/security", ["cms", "-D", "-i", path]);
  const team = raw(plist, "TeamIdentifier.0");
  if (raw(plist, "Entitlements.application-identifier") !== team + "." + expected ||
      raw(plist, "Entitlements.get-task-allow") !== "true" || !raw(plist, "ProvisionedDevices.0") ||
      !(Date.parse(raw(plist, "ExpirationDate")) > Date.now())) throw Error("需要当前应用有效的开发描述文件");
  if (device) {
    const ids = JSON.parse(command("/usr/bin/plutil",["-extract","ProvisionedDevices","json","-o","-","-"],plist).toString());
    if (!Array.isArray(ids) || !ids.includes(device)) throw Error("目标设备未获开发描述文件授权");
  }
  const certs: X509Certificate[] = [];
  for (let i = 0; i < 100; i++) {
    let data: string;
    try { data = raw(plist, "DeveloperCertificates." + i); } catch { break; }
    certs.push(new X509Certificate(Buffer.from(data, "base64")));
  }
  return { team, certs, uuid: raw(plist, "UUID"), expires: raw(plist, "ExpirationDate") };
}

function signingProfiles() {
  const dir = join(homedir(), "Library/Developer/Xcode/UserData/Provisioning Profiles");
  const identities = command("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]).toString()
    .split("\n").filter(line => line.includes('"Apple Development:') && !line.includes("CSSMERR"));
  const profiles = (id: string) => readdirSync(dir).filter(p => p.endsWith(".mobileprovision")).flatMap(file => {
    try { return [provisioning(join(dir, file), id)]; } catch { return []; }
  }).sort((a,b) => b.expires.localeCompare(a.expires));
  const host = profiles(app), services = profiles(service);
  for (const main of host) for (const ext of services) for (const c of main.certs) {
    const identity = c.fingerprint.replaceAll(":", "");
    if (main.team === ext.team && ext.certs.some(x => x.fingerprint256 === c.fingerprint256) &&
        Date.parse(c.validTo) > Date.now() && Date.parse(c.validFrom) <= Date.now() &&
        identities.some(i => i.includes(identity)))
      return { identity, sha256: sha256(c.raw), main: main.uuid, ext: ext.uuid };
  }
  throw Error("缺少同时匹配 Reference 主应用和通知扩展的 Apple Development 签名身份");
}

export function referenceSigning(repo: string, base: string, module: string) {
  if (!/^[a-f0-9]{40}$/.test(base)) throw Error("无效的工程基线");
  const input = (file: string) => git(repo, "show", base + ":apps/reference/Android/" + file);
  const gradle = input("app/build.gradle.kts").toString();
  const password = gradle.match(/getByName\("debug"\)\s*\{\s*storeFile = debugStoreFile\s*storePassword = "([^"]+)"/)?.[1];
  if (!password || !gradle.includes('applicationId = "' + app + '"')) throw Error("开发签名配置或应用身份不匹配");
  const keystore = join(repo,"apps/reference/Android/config/debug.keystore");
  if (!input("config/debug.keystore").equals(readFileSync(keystore))) throw Error("共享开发签名库已变化");
  const cert = command("/usr/bin/keytool", ["-exportcert","-keystore",keystore,"-alias","androiddebugkey"], password + "\n");
  if (!(Date.parse(new X509Certificate(cert).validTo) > Date.now())) throw Error("Android 开发签名已过期");
  const apple = signingProfiles();
  const profile: VerificationProfile = { module, apiVersion: "reference-local-build-v1", baselines: [],
    targets: (["android","ios"] as const).map(platform => ({
      platform, appId: app, channel: development[platform],
      signingIdentity: "sha256:" + (platform === "android" ? sha256(cert) : apple.sha256),
      smokeMethod: "ReferenceSmoke#installAndLaunch", integrationMethod: "ReferenceIntegration#api",
    })) };
  return { apple, profile };
}

export interface PackageFacts {
  appId: string; signingIdentity: string; buildId: string; version: string; channel: string;
  extensionId?: string; profileExpires?: string;
}

export function inspectApk(path: string): PackageFacts {
  const signer = command(join(buildTools(),"apksigner"), ["verify","--verbose","--print-certs",path]).toString();
  const certificates = [...signer.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-fA-F0-9]{64})\s*$/gm)];
  if (certificates.length !== 1 || !/^Verified using v[23].*: true$/m.test(signer)) throw Error("APK 签名无效");
  const badging = command(join(buildTools(),"aapt2"), ["dump","badging",path]).toString();
  const metadata = badging.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
  if (!metadata || metadata[1] !== app || !badging.includes("application-debuggable") ||
      !/^launchable-activity: name='com\.ai\.reference\.app\.MainActivity'/m.test(badging) ||
      !/^native-code: .*'arm64-v8a'/m.test(badging)) throw Error("APK 应用、启动入口、架构或开发构建类型不匹配");
  return { appId: metadata[1], buildId: metadata[2]!, version: metadata[3]!,
    signingIdentity: "sha256:" + certificates[0]![1]!.toLowerCase(), channel: development.android };
}

function inspectAppleCode(path: string, id: string, prefix: string, device?: string) {
  command("/usr/bin/codesign", ["--verify","--strict","--deep",path]);
  const info = readFileSync(join(path,"Info.plist"));
  const embedded = provisioning(join(path,"embedded.mobileprovision"),id,device);
  command("/usr/bin/codesign", ["-d","--extract-certificates="+prefix,path]);
  const cert = new X509Certificate(readFileSync(prefix+"0"));
  const entitlements = command("/usr/bin/codesign", ["-d","--entitlements","-","--xml",path]);
  if (raw(info,"CFBundleIdentifier") !== id || raw(info,"DTPlatformName") !== "iphoneos" ||
      raw(entitlements,"application-identifier") !== embedded.team + "." + id ||
      raw(entitlements,"get-task-allow") !== "true" || !(Date.parse(cert.validTo) > Date.now()) ||
      !embedded.certs.some(c => c.fingerprint256 === cert.fingerprint256)) throw Error("IPA 应用身份、证书或描述文件不匹配");
  return { appId: id, buildId: raw(info,"CFBundleVersion"), version: raw(info,"CFBundleShortVersionString"),
    signingIdentity: "sha256:" + sha256(cert.raw), expires: embedded.expires, team: embedded.team };
}

// Only extract locally generated archives, after verifying the archive digest, in a private directory.
export function inspectIpa(path: string): PackageFacts {
  const dir = mkdtempSync(join(tmpdir(),"aos-ipa-"));
  try { return extractSignedIpa(path,dir); }
  finally { rmSync(dir,{ recursive:true, force:true }); }
}

export function extractSignedIpa(path: string, dir: string, device?: string): PackageFacts {
  const names = command("/usr/bin/unzip", ["-Z1", path]).toString().trimEnd().split("\n");
  if (names.some(n => !n.startsWith("Payload/") || n.includes("\\") || n.split("/").includes("..")))
    throw Error("IPA 归档越界");
  command("/usr/bin/ditto", ["-x","-k",path,dir]);
  const host = join(dir,"Payload/" + referenceTarget.iosProduct + ".app");
  const main = inspectAppleCode(host,app,join(dir,"main-"),device);
  const ext = inspectAppleCode(join(host,"PlugIns/" + referenceTarget.iosProduct + " Notification Service.appex"),service,join(dir,"extension-"),device);
  if (ext.signingIdentity !== main.signingIdentity || ext.team !== main.team || ext.buildId !== main.buildId ||
      ext.version !== main.version) throw Error("通知扩展与主应用的签名或版本不匹配");
  return { appId: main.appId, buildId: main.buildId, version: main.version, signingIdentity: main.signingIdentity,
    extensionId: ext.appId, profileExpires: [main.expires,ext.expires].sort()[0], channel: development.ios };
}
