import { execFile } from "node:child_process";
import { constants, copyFileSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { sha256 } from "./manifest.js";
import { regularFile } from "./project-snapshot.js";

const exec = promisify(execFile);
const github = "https://codeload.github.com/";
// ReactAndroid builds from source. The repository pins Hermes V1, and RN 0.85.0's
// gradle/libs.versions.toml supplies the versions of the other six archives.
const archives: [string,string,string][] = [
  ["hermes.tar.gz","0e918d45c53bf8e21aa579122e291f429f4a0c84685ce5fcd2b926499f44b147",
    github+"facebook/hermes/tar.gz/refs/tags/hermes-v250829098.0.10"],
  ["boost_1_83_0.tar.gz","c0685b68dd44cc46574cce86c4e17c0f611b15e195be9848dfd0769a0a207628",
    "https://archives.boost.io/release/1.83.0/source/boost_1_83_0.tar.gz"],
  ["double-conversion-1.1.6.tar.gz","6b850acd8e88515764472c52973277744a945f9a769a93968efc42efef64d67a",
    github+"google/double-conversion/tar.gz/refs/tags/v1.1.6"],
  ["folly-2024.11.18.00.tar.gz","b2c6879ba8ba625218d1ab9eefcc1611a9003d05bc2cb1a38f3bae21892e5167",
    github+"facebook/folly/tar.gz/refs/tags/v2024.11.18.00"],
  ["fast_float-8.0.0.tar.gz","f312f2dc34c61e665f4b132c0307d6f70ad9420185fa831911bc24408acf625d",
    github+"fastfloat/fast_float/tar.gz/refs/tags/v8.0.0"],
  ["fmt-12.1.0.tar.gz","ea7de4299689e12b6dddd392f9896f08fb0777ac7168897a244a6d6085043fea",
    github+"fmtlib/fmt/tar.gz/refs/tags/12.1.0"],
  ["glog-0.3.5.tar.gz","7580e408a2c0b5a89ca214739978ce6ff480b5e7d8d7698a2aa92fadc484d1e0",
    github+"google/glog/tar.gz/refs/tags/v0.3.5"],
];

export async function prepareReferenceSources(root: string, cache?: string) {
  const rn = realpathSync(join(root,"apps/reference/node_modules/react-native"));
  if (!rn.startsWith(root+"/") || readFileSync(join(rn,"sdks/.hermesv1version"),"utf8").trim() !== "hermes-v250829098.0.10" ||
      sha256(regularFile(rn,"gradle/libs.versions.toml",65536)) !== "26e3cbad1320d296cdf9d965aa262327328f1d3b05b2cd83a9468f309b9524f2")
    throw Error("RN 源码依赖版本已变化，请复核工程构建配置");
  const downloads = join(dirname(root),"downloads"), hermes = join(dirname(root),"hermes");
  mkdirSync(downloads);
  mkdirSync(hermes);
  const jobs = await Promise.allSettled(archives.map(async ([name,hash,url]) => {
    const dest = join(downloads,name);
    if (cache) {
      copyFileSync(join(cache,name),dest,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } else {
      await exec("/usr/bin/curl",["-q","--fail","--silent","--show-error","--location","--proto","=https",
        "--max-time","480","--max-filesize","209715200","--output",dest,url],{env:{PATH:process.env.PATH}});
    }
    if (sha256(regularFile(downloads,name,200*1024*1024)) !== hash) throw Error(name+" 依赖摘要不符");
  }));
  for (const job of jobs) if (job.status === "rejected") throw job.reason;
  // RN's legacy unpack task assumes the upstream GitHub owner name. Use its supported source override.
  await exec("/usr/bin/tar",["-xzf",join(downloads,"hermes.tar.gz"),"--strip-components=1","-C",hermes]);
  return { REACT_NATIVE_DOWNLOADS_DIR:downloads, REACT_NATIVE_OVERRIDE_HERMES_DIR:hermes };
}
