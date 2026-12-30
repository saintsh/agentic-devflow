import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "./evidence.js";

// Fingerprint the JS shims provided by this checkout, including their actual
// global bindings. This never starts Hermes, native modules or a device.
export function targetRuntime(repo: string) {
  const app = join(repo, "apps/reference");
  const root = realpathSync(join(app, "node_modules/react-native"));
  if (!root.startsWith(repo + "/")) throw Error("RN 依赖不属于当前工程");
  const read = (name: string) => {
    const path = join(root, name);
    if (realpathSync(path) !== path) throw Error("RN 依赖路径变化");
    return readFileSync(path, "utf8");
  };
  const pkg = read("package.json"),
    info = JSON.parse(pkg);
  if (
    info.name !== "react-native" ||
    !/^\d+\.\d+\.\d+$/.test(info.version) ||
    JSON.parse(readFileSync(join(app, "package.json"), "utf8")).dependencies["react-native"] !== info.version
  )
    throw Error("RN 安装版本与工程声明不一致");
  const setup = read("Libraries/Core/setUpXHR.js");
  const globals = ["URL", "URLSearchParams", "FormData"];
  for (const symbol of globals) {
    const module = symbol === "FormData" ? "Network/FormData" : "Blob/URL";
    const field = symbol === "FormData" ? "default" : symbol;
    if (!setup.includes("polyfillGlobal('" + symbol + "', () => require('../" + module + "')." + field + ");"))
      throw Error("未确认 RN 全局实现");
  }
  const sources = ["Libraries/Blob/URL.js", "Libraries/Blob/URLSearchParams.js", "Libraries/Network/FormData.js"];
  const fingerprint = sha256(JSON.stringify([pkg, setup, ...sources.map(read)]));
  return { version: "rn-web-apis-v1" as const, rn: info.version as string, globals, fingerprint };
}
export type TargetRuntime = ReturnType<typeof targetRuntime>;

// Fixed public controls only. Neither application URLs nor fixture text leave Jest.
const urls = [
  ["dot-segments", "https://probe.invalid/path/part/..?size=1"],
  ["encoded-dot-segments", "https://probe.invalid/path/%2e%2e/icon"],
  ["query-path", "https://probe.invalid?next=/other#preview"],
  ["space-encoding", "https://probe.invalid/a b"],
] as const;
const edgeUrls = [
  ["fragment-question", "https://probe.invalid/#?img=1"],
  ["empty-query", "https://probe.invalid/?#file"],
  ["parent-empty-query", "https://probe.invalid/a/..?#v"],
  ["real-query", "https://probe.invalid/?img=1#file"],
] as const;
export type UrlDifference = (typeof urls)[number][0] | (typeof edgeUrls)[number][0];
export function urlMarker() {
  return "JSON.stringify({v:2,paths:"+JSON.stringify(urls.map(([,u])=>u))+
    ".map(value=>new URL(value).pathname),edges:"+JSON.stringify(edgeUrls.map(([,u])=>u))+
    ".map(value=>{const u=new URL(value);return [u.pathname,u.search]})})";
}
// Legacy path-only markers remain readable for diagnostics but cannot qualify a new run.
export function boundUrlDifferences(marker: string): UrlDifference[] | undefined {
  try {
    const data = JSON.parse(marker);
    const differences = urlDifferences(JSON.stringify(data.paths));
    if (!differences || data.v !== 2 || !Array.isArray(data.edges) || data.edges.length !== edgeUrls.length) return;
    for (const [i, [label, url]] of edgeUrls.entries()) {
      const row = data.edges[i];
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string" || !row[0].startsWith("/") ||
          typeof row[1] !== "string" || (row[1] && !row[1].startsWith("?"))) return;
      const expected = new URL(url);
      if (row[0] !== expected.pathname || row[1] !== expected.search) differences.push(label);
    }
    return differences;
  } catch { return; }
}
export function urlDifferences(marker: string): UrlDifference[] | undefined {
  let paths:unknown;
  try { paths=JSON.parse(marker); } catch { return; }
  if(!Array.isArray(paths) || paths.length!==urls.length || !paths.every(path=>typeof path==="string" && path.startsWith("/"))) return;
  return urls.flatMap(([rule,url],i)=>paths[i]===new URL(url).pathname?[]:[rule]);
}

// Install before the test suite imports any business module, in its own Jest
// environment. A stub, a partial install or missing execution marker fails shut.
export function targetSetup(repo: string) {
  const root = realpathSync(join(repo, "apps/reference/node_modules/react-native/Libraries"));
  return (
    `;(() => {
    const {URL, URLSearchParams} = jest.requireActual(` +
    JSON.stringify(join(root, "Blob/URL.js")) +
    `);
    const FormData = jest.requireActual(` +
    JSON.stringify(join(root, "Network/FormData.js")) +
    `).default;
    for(const [key,value] of Object.entries({URL,URLSearchParams,FormData})){
      if(typeof value!=="function" || jest.isMockFunction(value)) throw Error("missing RN binding");
      Object.defineProperty(globalThis,key,{value, configurable:false,writable:false});
    }
    if(new URL("https://probe.invalid/path").hostname!=="probe.invalid" ||
       new URLSearchParams("a=b").get("a")!=="b" || typeof FormData.prototype.getParts!=="function")throw Error("RN control");
  })();`
  );
}
