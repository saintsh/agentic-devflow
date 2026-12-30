import { referenceTarget } from "@client-agent-os/core-types";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { digest, sha256 } from "./manifest.js";
import { prepareReferenceSources } from "./reference-rn-sources.js";
import { regularFile } from "./project-snapshot.js";
import { buildTools, type referenceSigning } from "./reference-signing.js";

type Signing = ReturnType<typeof referenceSigning>["apple"];
const read = (path: string) => readFileSync(path, "utf8");
const copy = (from: string, to: string) => copyFileSync(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
function tool(bin: string, ...args: string[]) {
  return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore","pipe","pipe"] }).trim();
}

function execute(dir: string, log: string, program: string, args: string[], minutes: number,
    sources?: Awaited<ReturnType<typeof prepareReferenceSources>>) {
  const { PATH, HOME, TMPDIR, USER, LOGNAME } = process.env;
  const sdk = dirname(dirname(buildTools()));
  const env = { PATH, HOME, TMPDIR, USER, LOGNAME, RUBYOPT: "-rlogger", CI: "true", LANG: "en_US.UTF-8", COCOAPODS_DISABLE_STATS: "true",
    ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, JAVA_HOME: tool("/usr/libexec/java_home","-v","21"),
    NODE_BINARY: process.execPath, RN_MARKER_STRICT: "1", COREPACK_ENABLE_NETWORK: "0",
    ...(sources && { JAVA_TOOL_OPTIONS:"-XX:ActiveProcessorCount=5", ...sources }) };
  const fd = openSync(log, "wx", 0o600);
  try {
    const child = spawn(program, args, { cwd: dir, env, detached: true, stdio: ["ignore", fd, fd] });
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      }, minutes * 60_000);
      child.once("error", e => { clearTimeout(timeout); reject(e); });
      child.once("close", (code, signal) => {
        clearTimeout(timeout);
        if (code === 0) resolve();
        else reject(Error(program + " 构建失败 (" + (signal ?? code) + ")，见 " + log));
      });
    });
  } finally { closeSync(fd); }
}

// The RN podspecs include absolute checkout paths. Permit only the pinned lock's three
// generated checksums after comparing each resolved spec against path-normalized pins.
const lockDigest = referenceTarget.pods?.lockDigest;
const specs = referenceTarget.pods?.specs ?? {};
const archives = referenceTarget.pods?.archives ?? {};
export function checkPodLock(before: string, after: string) {
  if (before === after) return;
  const strip = (s: string) => s.replace(/^  (Yoga|ReactNativeDependencies|hermes-engine): [\da-f]{40}$/gm,"  $1:");
  if (sha256(before) !== lockDigest || strip(before) !== strip(after)) throw Error("CocoaPods 锁定依赖发生变化");
}
async function preparePods(repo: string, root: string, dir: string, logs: string) {
  const lock = join(dir,"Podfile.lock");
  const original = read(lock);
  const project = join(dir,referenceTarget.iosProduct + ".xcodeproj/project.pbxproj");
  const originalProject = read(project);
  const pinned = sha256(original) === lockDigest;
  if (pinned) for (const [name, hash] of Object.entries(archives)) {
    const from = join(repo,"apps/reference/iOS/Pods",name), to = join(dir,"Pods",name);
    if (!existsSync(from)) continue;
    mkdirSync(dirname(to), { recursive:true });
    copy(from,to);
    if (sha256(readFileSync(to)) !== hash) throw Error("本地 RN 依赖归档与登记版本不一致");
  }
  await execute(dir,join(logs,"cocoapods.log"),"pod",
    ["install","--no-repo-update",...pinned ? [] : ["--deployment"]],10);
  // CocoaPods serializes PBX dictionaries in key order. Preserve the exact tracked
  // project before compiling, and reject any semantic change (including phase order).
  if (read(project) !== originalProject) {
    const model = (input: string) => digest(JSON.parse(execFileSync("/usr/bin/plutil",
      ["-convert","json","-o","-","-"],{ input,encoding:"utf8" })));
    if (model(originalProject) !== model(read(project))) throw Error("CocoaPods 改变了 Xcode 工程内容");
    writeFileSync(project,originalProject);
  }
  const generated = read(lock);
  checkPodLock(original,generated);
  if (read(join(dir,"Pods/Manifest.lock")) !== generated) throw Error("CocoaPods 安装清单不符");
  if (pinned) {
    for (const [name, hash] of Object.entries(specs)) {
      const spec = read(join(dir,"Pods/Local Podspecs",name+".podspec.json")).replaceAll(root,"@ROOT@");
      if (sha256(JSON.stringify(JSON.parse(spec))) !== hash) throw Error(name + " podspec 不匹配");
    }
    for (const [name, hash] of Object.entries(archives))
      if (sha256(readFileSync(join(dir,"Pods",name))) !== hash) throw Error("RN 二进制依赖不匹配");
  }
  // Keep Crashlytics validation, suppress its asynchronous symbol upload only in disposable Pods.
  const script = join(dir,"Pods/FirebaseCrashlytics/run");
  const upload = "eval $COMMAND_PATH$UPLOAD_ARGUMENTS > /dev/null 2>&1 &";
  const source = read(script);
  if (realpathSync(script) !== script || lstatSync(script).nlink !== 1 || !source.trimEnd().endsWith(upload) ||
      source.split(upload).length !== 2) throw Error("无法隔离 Crashlytics 上传阶段");
  chmodSync(script,0o700);
  writeFileSync(script,source.replace(upload,"exit 0"));
  return () => {
    if (read(lock) !== generated || read(join(dir,"Pods/Manifest.lock")) !== generated) throw Error("构建期间依赖变化");
    if (generated !== original) writeFileSync(lock,original);
  };
}

export function referenceVersion(root: string) {
  const source = read(join(root,"apps/reference/Android/version.properties"));
  const version = source.match(/^VERSION_NAME=(\d+\.\d+\.\d+)$/m)?.[1];
  const buildId = source.match(/^VERSION_CODE=(\d+)$/m)?.[1];
  if (!version || !buildId) throw Error("缺少 Reference 工程版本");
  return { version, buildId };
}

export async function buildAndroid(root: string, out: string, logs: string, cache?: string) {
  const sources = await prepareReferenceSources(root,cache);
  const dir = join(root,"apps/reference/Android");
  await execute(dir,join(logs,"gradle.log"),"./gradlew",
    ["--offline","--no-daemon","--max-workers=4","-PreactNativeArchitectures=arm64-v8a",":app:assembleDevelopDebug"],45,sources);
  const folder = join(dir,"app/build/outputs/apk/develop/debug");
  const meta = JSON.parse(regularFile(folder,"output-metadata.json",65536).toString());
  const file = meta.elements?.[0]?.outputFile;
  if (meta.variantName !== "developDebug" || meta.elements.length !== 1 || typeof file !== "string" ||
      !/^[\w.-]+\.apk$/.test(file)) throw Error("需要唯一的 developDebug APK");
  const path = join(folder,file);
  if (realpathSync(path) !== path) throw Error("APK 路径异常");
  copy(path,join(out,"android.apk"));
  const gradle = read(join(dir,"gradle/wrapper/gradle-wrapper.properties")).match(/gradle-([\d.]+)-bin\.zip/)?.[1];
  return { toolchain: "Gradle " + gradle + " · Java 21 · developDebug arm64-v8a", builtAt: new Date().toISOString() };
}

export async function buildIos(repo: string, root: string, out: string, logs: string, signing: Signing) {
  const dir = join(root,"apps/reference/iOS");
  const restore = await preparePods(repo,root,dir,logs);
  const derived = join(dirname(root),"DerivedData");
  const {version,buildId} = referenceVersion(root);
  await execute(dir,join(logs,"xcodebuild.log"),"/usr/bin/xcodebuild",[
    "-workspace",referenceTarget.iosProduct + ".xcworkspace","-scheme",referenceTarget.iosScheme,"-configuration","Debug","-sdk","iphoneos",
    "-destination","generic/platform=iOS","-derivedDataPath",derived,"-jobs","6",
    "-disableAutomaticPackageResolution","-skipPackageUpdates","COMPILER_INDEX_STORE_ENABLE=NO",
    "REFERENCE_MAIN_PROFILE_SPECIFIER="+signing.main,"REFERENCE_NOTIFICATION_SERVICE_PROFILE_SPECIFIER="+signing.ext,
    "CODE_SIGN_IDENTITY="+signing.identity,"MARKETING_VERSION="+version,"CURRENT_PROJECT_VERSION="+buildId,"build",
  ],45);
  restore();
  const payload = join(dirname(root),"Payload");
  mkdirSync(payload);
  tool("/usr/bin/ditto", join(derived,"Build/Products/Debug-iphoneos/" + referenceTarget.iosProduct + ".app"), join(payload,referenceTarget.iosProduct + ".app"));
  tool("/usr/bin/ditto","-c","-k","--norsrc","--keepParent",payload,join(out,"ios.ipa"));
  return { toolchain: tool("/usr/bin/xcodebuild","-version").replaceAll("\n"," · ") + " · Debug iphoneos",
    builtAt: new Date().toISOString() };
}
