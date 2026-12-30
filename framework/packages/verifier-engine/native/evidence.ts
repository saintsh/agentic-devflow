import {inlineRejection, type RejectionSite} from "./inline-rejection.js";
import { importedThrow, loaderRejection, localCodeThrow } from "./async-origin.js";
import { flowTestCapabilities } from "@client-agent-os/core-types";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import ts from "typescript";
import {
  callDifference,
  missingPropertyExpectation,
  fulfilledObjectExpectation,
  fulfilledMultiline,
  throwSite,
  injectedRejection,
} from "./jest-sites.js";

export const jestVersion = "29.7.0";
export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export type Method = { suite: string; method: string; sample?: string };
type Classification =
  | { kind: "pass" | "runtime" | "missing" | "skipped" }
  | { kind: "assertion"; matcher: string; via: "structured" | "jest29-header" | "jest29-calls" | "jest29-promise" };
export type EvidenceRow = Method & Classification;
export type JestReport = {
  status: "complete" | "runtime" | "skipped" | "missing" | "environment" | "unsupported";
  rows: EvidenceRow[];
};
export const methodKey = (r: Method) => JSON.stringify([r.suite, r.method, r.sample ?? null]);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
const missing = { kind: "missing" } as const;
const runtime =
  /Cannot read (?:properties|property) of (?:undefined|null)|\b(?:TypeError|ReferenceError|SyntaxError|RangeError):|is not (?:defined|a function)|Exceeded timeout|Cannot find module|Network request failed/i;
const header = /^expect\((received|jest\.fn\(\))\)\.(not\.)?(\w+)\(expected\)(?: \/\/ [^\n]*)?\n/;
const formats = new Map([
  ["toBeInstanceOf", /^Expected constructor: .+/m],
  ["toHaveLength", /^Expected length: \d+\nReceived length: \d+/m],
  ["toMatchObject", /^- Expected +- +\d+\n\+ Received +\+ +\d+/m],
  ["toHaveBeenCalledTimes", /^Expected number of calls: +\d+\nReceived number of calls: +\d+/m],
]);
const notCalled =
  /^expect\(jest\.fn\(\)\)\.not\.toHaveBeenCalled\(\)\n\nExpected number of calls: +0\nReceived number of calls: +[1-9]\d*(?:\n|$)/;
const called =
  /^expect\(jest\.fn\(\)\)\.toHaveBeenCalled\(\)\n\nExpected number of calls: +>= 1\nReceived number of calls: +0$/;

// Jest 29 serializes these zero-argument matchers with just message and pass.
// Only the complete, paired report is evidence. Never retain the received text.
function nullishAssertion(m: Record<string, unknown>, msg: string, tail: string): Classification | undefined {
  const match = /^expect\(received\)\.(not\.)?(toBeUndefined|toBeDefined|toBeNull)\(\)\n\nReceived: (\S[^\n]*)$/.exec(
    msg
  );
  if (!match) return;
  if (Object.keys(m).length !== 2 || m.pass !== Boolean(match[1]) || !/^\n\s+at \S/.test(tail)) return missing;
  const matcher = match[2]!;
  const absent = match[3] === (matcher === "toBeNull" ? "null" : "undefined");
  if (m.pass !== (matcher === "toBeDefined" ? !absent : absent)) return missing;
  return { kind: "assertion", matcher, via: "jest29-header" };
}

// For a resolved plain record, Jest prints a unified diff. Reconstruct BOTH
// sides from the structured report. Truncated, nested or identical values
// cannot establish a failed identity check here.
function resolvedRecord(m: Record<string, unknown>, msg: string): boolean {
  if (m.name !== "toBe" || m.pass !== false || Object.keys(m).length !== 5 || !record(m.actual) || !record(m.expected))
    return false;
  const header =
    /^expect\(received\)\.resolves\.toBe\(expected\) \/\/ Object\.is equality\n\n- Expected +\- (\d+)\n\+ Received +\+ (\d+)\n\n  Object \{\n/;
  const match = header.exec(msg);
  if (!match || !msg.endsWith("\n  }")) return false;
  const lines = msg.slice(match[0].length, -4).split("\n");
  if (lines.some((l) => !/^[-+ ]   "/.test(l))) return false;
  const side = (value: Record<string, unknown>, prefix: string, count: string) => {
    const keys = Object.keys(value).sort();
    const view = lines.filter((l) => l[0] === prefix || l[0] === " ");
    return (
      lines.filter((l) => l[0] === prefix).length === Number(count) &&
      keys.length === view.length &&
      keys.every((k, i) => {
        const v = value[k];
        return (
          (v === null ||
            typeof v === "string" ||
            typeof v === "boolean" ||
            (typeof v === "number" && Number.isFinite(v))) &&
          view[i]!.slice(4) === JSON.stringify(k) + ": " + JSON.stringify(v) + ","
        );
      })
    );
  };
  return (
    side(m.expected, "-", match[1]!) &&
    side(m.actual, "+", match[2]!) &&
    lines
      .filter((l) => l[0] !== "-")
      .map((l) => l.slice(4))
      .join("\n") !==
      lines
        .filter((l) => l[0] !== "+")
        .map((l) => l.slice(4))
        .join("\n")
  );
}

type RejectionOrigin = {
  collect?: (site:RejectionSite)=>void;
  testPath: string;
  testSource: string;
  load: (name: string) => string | undefined;
};

// For exact Error comparisons, require the same exported class on both sides.
// Restrict constructors to direct super(code) and ordinary field assignments.
function importedError(file: ts.SourceFile, origin: RejectionOrigin, name: string) {
  const suite = ts.createSourceFile(origin.testPath, origin.testSource, ts.ScriptTarget.Latest, true);
  const source = "/RN/" + file.fileName.replace(/\.ts$/, "");
  if (
    !suite.statements.some((stmt) => {
      if (
        !ts.isImportDeclaration(stmt) ||
        !ts.isStringLiteral(stmt.moduleSpecifier) ||
        !stmt.moduleSpecifier.text.startsWith(".") ||
        stmt.importClause?.isTypeOnly
      )
        return false;
      const imports = stmt.importClause?.namedBindings;
      return (
        imports &&
        ts.isNamedImports(imports) &&
        imports.elements.some((e) => !e.isTypeOnly && !e.propertyName && e.name.text === name) &&
        posix.join(posix.dirname(origin.testPath), stmt.moduleSpecifier.text).endsWith(source)
      );
    })
  )
    return false;
  return forwardsMessage(file,name);
}
function forwardsMessage(file:ts.SourceFile,name:string){
  const decl = file.statements.find((s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === name);
  if (
    !decl?.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
    decl.heritageClauses?.[0]?.getText(file) !== "extends Error"
  )
    return false;
  const ctor = decl.members.find(ts.isConstructorDeclaration);
  const arg = ctor?.parameters[0]?.name,
    body = ctor?.body?.statements;
  if (!arg || !ts.isIdentifier(arg) || !body?.length) return false;
  const first = body[0]!;
  return (
    ts.isExpressionStatement(first) &&
    ts.isCallExpression(first.expression) &&
    first.expression.expression.kind === ts.SyntaxKind.SuperKeyword &&
    first.expression.arguments.length === 1 &&
    first.expression.arguments[0]?.getText(file) === arg.text &&
    decl.members.every(
      (m) =>
        m === ctor ||
        (ts.isPropertyDeclaration(m) && ts.isIdentifier(m.name) && m.name.text !== "message" && !m.initializer)
    ) &&
    body
      .slice(1)
      .every(
        (s) =>
          ts.isExpressionStatement(s) &&
          ts.isBinaryExpression(s.expression) &&
          s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isPropertyAccessExpression(s.expression.left) &&
          s.expression.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
          s.expression.left.name.text !== "message" &&
          !/\bthis\b/.test(s.expression.right.getText(file))
      )
  );
}

// Jest omits the matcher name on a rejected Error with a different message.
// Only admit a literal throw from checked-out business code. Match the source
// line and both stack locations, including the actual assertion in this suite.
function literalRejection(msg: string, trace: string, origin: RejectionOrigin, title: unknown, extended:boolean, withMetadata:boolean) {
  const text = msg.replace(/\x1b\[[0-9;]*m/g, "");
  const head =
    /^expect\(received\)\.rejects\.toThrow\(expected\)\n\nExpected (?:substring|message): "([^"\\\r\n]+)"\nReceived message: +"([^"\\\r\n]+)"\n\n/.exec(
      text
    );
  const exact = text.includes("\n\nExpected message: ");
  if (!head || (exact ? head[2] === head[1] : head[2]!.includes(head[1]!))) return false;
  const frame = /\n\n      at RN\/(services\/(?:[\w-]+\/)*[\w-]+\.ts):([1-9]\d*):([1-9]\d*)(?:\n|$)/.exec(text);
  const site = trace.split("\n");
  if (!/^    at Object\.toThrow \(.+\/node_modules\/expect\/build\/index\.js:\d+:\d+\)$/.test(site[1] ?? ""))
    return false;
  const assertion = /^    at Object\.toThrow \((.+):([1-9]\d*):([1-9]\d*)\)$/.exec(site[2] ?? "");
  if (!assertion || assertion[1] !== origin.testPath) return false;
  if (!exact && withMetadata && origin.collect) {
    const probe=inlineRejection(origin,title,site[2]!,text.slice(head[0].length),head[2]!,head[1]!);
    if(probe){origin.collect(probe);return true;}
  }
  const located = !exact ? throwSite(origin, title, site[2], head[1]!) : undefined;
  if (!frame) {
    const stack = text.slice(head[0].length);
    return !!located && (injectedRejection(located,origin,stack,head[2]!) ||
       (extended && loaderRejection(located,origin,stack,head[2]!)));
  }
  if (frame[1]!.includes("/__")) return false;
  const line = origin.testSource.split(/\r?\n/)[Number(assertion[2]) - 1],
    col = Number(assertion[3]) - 1;
  if (!line || !line.slice(0, col).endsWith(".rejects.")) return false;
  const argument = /^toThrow\((['"])([^'"\\]+)\1\);?\s*$/.exec(line.slice(col));
  const instance = /^toThrow\(new ([A-Za-z_$][\w$]*Error)\((['"])([^'"\\]+)\2\)\);?\s*$/.exec(line.slice(col));
  if (exact ? instance?.[3] !== head[1] : !located && argument?.[2] !== head[1]) return false;
  const source = origin.load(frame[1]!);
  if (!source) return false;
  const row = Number(frame[2]) - 1,
    code = source.split(/\r?\n/)[row];
  const excerpt = /^    > +(\d+) \| (.*)$/m.exec(text);
  if (!code || !excerpt || excerpt[1] !== frame[2] || excerpt[2] !== code) return false;
  const file = ts.createSourceFile(frame[1]!, source, ts.ScriptTarget.Latest, true);
  if (exact && !importedError(file, origin, instance![1]!)) return false;
  function trustedConstructor(expr:ts.NewExpression){
    if(!located)return false;
    const type=importedThrow(located,origin,file,expr);
    return !!type && forwardsMessage(type.file,type.name);
  }
  function matches(node: ts.Node): boolean {
    if (ts.isThrowStatement(node) && ts.isNewExpression(node.expression)) {
      const expr = node.expression,
        pos = file.getLineAndCharacterOfPosition(expr.getStart(file)),
        arg = expr.arguments?.[0];
      return (
        pos.line === row &&
        pos.character + 1 === Number(frame![3]) &&
        ((expr.arguments?.length === 1 && (expr.expression.getText(file) === (exact ? instance![1] : "Error") ||
          (extended && !exact && !!located && trustedConstructor(expr)))) ||
          (withMetadata && !exact && !!located && (() => {
            const local=localCodeThrow(located,origin,file,expr);
            return !!local && forwardsMessage(file,local);
          })())) &&
        !!arg &&
        ts.isStringLiteral(arg) &&
        arg.text === head![2]
      );
    }
    return ts.forEachChild(node, (child) => matches(child) || undefined) === true;
  }
  return matches(file);
}

// Jest 29 includes the last line's spaces in a multiline diff. Pair the
// unmodified message with its stack and reconstruct BOTH sides before
// accepting a whitespace-sensitive mismatch. No header-only fallback.
function pairedStringDiff(m: Record<string,unknown>, raw:string, failure:string) {
  if(m.name!=="toBe" || m.pass!==false || typeof m.actual!=="string" || typeof m.expected!=="string" ||
     m.actual===m.expected || !failure.startsWith(raw) || !/^\n[ \t]+at \S/.test(failure.slice(raw.length)))return false;
  const parts = raw.split("\n");
  if(parts[0]!=="expect(received).toBe(expected) // Object.is equality" || parts[1]!=="" || parts[4]!=="")return false;
  const minus=/^- Expected +- +(\d+)$/.exec(parts[2]??"");
  const plus=/^\+ Received +\+ +(\d+)$/.exec(parts[3]??"");
  if(!minus||!plus)return false;
  const expected:string[]=[],actual:string[]=[];
  let deleted=0,added=0;
  for(const line of parts.slice(5)){
    const prefix=line.slice(0,2),body=line.slice(2);
    if(prefix==="- "){expected.push(body);deleted++;}
    else if(prefix==="+ "){actual.push(body);added++;}
    else if(prefix==="  "){actual.push(body);expected.push(body);}
    else return false;
  }
  return String(deleted)===minus[1] && String(added)===plus[1] && deleted+added>0 &&
    expected.join("\n")===m.expected && actual.join("\n")===m.actual;
}

// Preserve no strings from exception payloads, stacks, actual or expected values.
export function classifyJestFailure(
  test: unknown,
  promises = false,
  origin?: RejectionOrigin,
  observations: boolean | "jest-read-v4" | "jest-read-v7" = false
): Classification {
  if (!record(test)) return missing;
  if (typeof test.status !== "string") return missing;
  if (["pending", "skipped", "todo", "disabled"].includes(test.status)) return { kind: "skipped" };
  const { failureDetails: details, failureMessages: messages } = test;
  if (!Array.isArray(details) || !Array.isArray(messages)) return missing;
  if (test.status === "passed") return details.length || messages.length ? missing : { kind: "pass" };
  if (
    test.status !== "failed" ||
    details.length !== 1 ||
    messages.length !== 1 ||
    typeof messages[0] !== "string" ||
    !record(details[0])
  )
    return missing;
  const m = details[0].matcherResult;
  const failure = messages[0].replace(/^Error: /, "").replaceAll("\r\n", "\n");
  if (runtime.test(failure) || (record(m) && typeof m.actual === "string" && runtime.test(m.actual)))
    return { kind: "runtime" };
  // Jest 29 emits no matcherResult when .rejects receives a fulfilled promise.
  // Check the exact paired report, never an arbitrary string or an unexpected rejection.
  if (promises && m === undefined && typeof details[0].message === "string") {
    const msg = details[0].message.replaceAll("\r\n", "\n").trimEnd();
    if (
      observations &&
      origin &&
      Object.keys(details[0]).length === 1 &&
      failure.startsWith(msg) &&
      fulfilledMultiline(origin, test.fullName, msg, failure.slice(msg.length))
    )
      return { kind: "assertion", matcher: "rejects.toThrow", via: "jest29-promise" };
    const matched =
      /^expect\(received\)\.rejects\.(\w+)\(\)\n\nReceived promise resolved instead of rejected\nResolved to value: (\S[^\n]*)$/.exec(
        msg
      );
    if (
      matched &&
      (flowTestCapabilities.rejected.some((name) => matched[1] === name) ||
        (matched[1] === "toMatchObject" &&
          origin &&
          Object.keys(details[0]).length === 1 &&
          fulfilledObjectExpectation(origin, test.fullName, failure.slice(msg.length)))) &&
      failure.startsWith(msg) &&
      /^\n\s+at \S/.test(failure.slice(msg.length))
    )
      return { kind: "assertion", matcher: "rejects." + matched[1], via: "jest29-promise" };
  }
  if (!record(m)) return failure.trim() && !failure.includes("expect(") ? { kind: "runtime" } : missing;
  if (typeof m.message !== "string") return missing;
  const rawMessage = m.message.replaceAll("\r\n", "\n");
  if (observations === "jest-read-v7" && m.name==="toBe" && /[ \t]$/.test(rawMessage) && rawMessage.includes("\n- Expected "))
    return pairedStringDiff(m, rawMessage, failure) ? {kind:"assertion", matcher:"toBe", via:"structured"} : missing;
  const msg = m.message.replaceAll("\r\n", "\n").trimEnd();
  if (!msg || !failure.startsWith(msg) || !/^(?:\s*|\n\s+at [\s\S]+)$/.test(failure.slice(msg.length))) return missing;
  if (promises) {
    if (
      origin &&
      m.pass === false &&
      Object.keys(m).length === 2 &&
      details[0].message === m.message &&
      literalRejection(msg, failure.slice(msg.length), origin, test.fullName, observations==="jest-read-v4" || observations==="jest-read-v7", observations==="jest-read-v7")
    )
      return { kind: "assertion", matcher: "rejects.toThrow", via: "jest29-promise" };
    if (origin && Object.keys(m).length === 2 && Object.keys(details[0]).length === 1) {
      const trace = failure.slice(msg.length);
      const name = m.pass === false && callDifference(origin, test.fullName, msg, trace);
      if (name) return { kind: "assertion", matcher: name, via: "jest29-calls" };
      if (m.pass === true && missingPropertyExpectation(origin, test.fullName, msg, trace))
        return { kind: "assertion", matcher: "toHaveProperty", via: "jest29-header" };
    }
    const assertion = nullishAssertion(m, msg, failure.slice(msg.length));
    if (assertion) return assertion;
    const trace = failure.slice(msg.length);
    if (/^\n\s+at \S/.test(trace)) {
      if (resolvedRecord(m, msg)) return { kind: "assertion", matcher: "resolves.toBe", via: "structured" };
      const resolved = /^expect\(received\)\.resolves\.(toBeUndefined|toBeNull)\(\)\n\nReceived: (.+)$/.exec(msg);
      if (resolved && m.pass === false) {
        try {
          if (JSON.parse(resolved[2]!) === null && resolved[1] === "toBeNull") return missing;
        } catch {
          return missing;
        }
        const checked = nullishAssertion(m, msg.replace(".resolves.", "."), trace);
        if (checked?.kind === "assertion") return { ...checked, matcher: "resolves." + checked.matcher };
        return missing;
      }
    }
    // Jest 29 omits matcher name/values for a synchronous toThrow when the
    // callback returned normally. Do not accept a different thrown exception.
    if (
      m.pass === false &&
      Object.keys(m).length === 2 &&
      /^\n\s+at \S/.test(failure.slice(msg.length)) &&
      (msg === "expect(received).toThrow()\n\nReceived function did not throw" ||
        /^expect\(received\)\.toThrow\(expected\)\n\nExpected substring: "[^"\\\r\n]+"\n\nReceived function did not throw$/.test(
          msg
        ))
    )
      return { kind: "assertion", matcher: "toThrow", via: "jest29-header" };
    // For resolved primitive values, check the serialized predicate against
    // both report channels. Rejected promises and exceptions stay non-evidence.
    const scalar = (v: unknown) =>
      v === null ||
      typeof v === "boolean" ||
      typeof v === "string" ||
      (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0));
    if (
      m.name === "toBe" &&
      m.pass === false &&
      scalar(m.expected) &&
      scalar(m.actual) &&
      !Object.is(m.expected, m.actual) &&
      msg ===
        "expect(received).resolves.toBe(expected) // Object.is equality\n\nExpected: " +
          JSON.stringify(m.expected) +
          "\nReceived: " +
          JSON.stringify(m.actual)
    )
      return { kind: "assertion", matcher: "resolves.toBe", via: "structured" };
  }

  // In a failing .not matcher, pass describes the unnegated predicate.
  if (m.name == null && ((m.pass === true && notCalled.test(msg)) || (m.pass === false && called.test(msg))))
    return { kind: "assertion", matcher: "toHaveBeenCalled", via: "jest29-calls" };
  if (
    promises &&
    m.pass === false &&
    m.name === "toEqual" &&
    "actual" in m &&
    "expected" in m &&
    /^expect\(received\)\.resolves\.toEqual\(expected\) \/\/ deep equality\n/.test(msg)
  )
    return { kind: "assertion", matcher: "resolves.toEqual", via: "structured" };
  const match = header.exec(msg);
  if (!match || m.pass !== Boolean(match[2])) return missing;
  const matcher = match[3]!;
  if (m.name != null) {
    if (m.name !== matcher || !/^to[A-Z]\w*$/.test(matcher)) return missing;
    return { kind: "assertion", matcher, via: "structured" };
  }
  if (
    m.pass ||
    !formats.get(matcher)?.test(msg) ||
    (match[1] === "jest.fn()") !== (matcher === "toHaveBeenCalledTimes")
  )
    return missing;
  return { kind: "assertion", matcher, via: "jest29-header" };
}

// A duplicate title alone is ambiguous. Only a complete static .each table at
// the reported Jest registration site can disambiguate identical names.
function samples(tests: Record<string, unknown>[], source: string) {
  const result = new Map<Record<string, unknown>, string>();
  if (!source.includes(".each")) return result;
  const file = ts.createSourceFile("suite.tsx", source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isCallExpression(node.expression) &&
      /^(test|it)\.each$/.test(node.expression.expression.getText(file))
    ) {
      const arg = node.expression.arguments[0];
      // A TypeScript const assertion leaves a literal table and its row order intact.
      const table = arg && ts.isAsExpression(arg) && arg.type.getText(file) === "const" ? arg.expression : arg;
      const loc = file.getLineAndCharacterOfPosition(node.expression.end);
      const group = tests.filter(
        ({ location }) => record(location) && location.line === loc.line + 1 && location.column === loc.character + 1
      );
      if (
        table &&
        ts.isArrayLiteralExpression(table) &&
        !table.elements.some(ts.isSpreadElement) &&
        group.length === table.elements.length
      ) {
        group.forEach((row, i) =>
          result.set(row, [loc.line + 1, loc.character + 1, i + 1, sha256(table.elements[i]!.getText(file))].join(":"))
        );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result;
}

export function summarizeJest(
  raw: unknown,
  exit: number | null,
  version: string,
  paths: ReadonlyMap<string, { suite: string; source: string }>,
  promises = false,
  load?: RejectionOrigin["load"],
  observations: boolean | "jest-read-v4" | "jest-read-v7" = false,
  confirm?: (sites: RejectionSite[],rows:EvidenceRow[])=>boolean
): JestReport {
  const sites:RejectionSite[]=[];
  const rows: EvidenceRow[] = [];
  const report = (status: JestReport["status"]): JestReport => ({ status, rows });
  if (version !== jestVersion) return report("unsupported");
  if (exit !== 0 && exit !== 1) return report("environment");
  if (
    !record(raw) ||
    !Array.isArray(raw.testResults) ||
    !paths.size ||
    !Number.isInteger(raw.numRuntimeErrorTestSuites)
  )
    return report("missing");
  if (raw.numRuntimeErrorTestSuites !== 0) return report("runtime");
  const pending = [raw.numPendingTests, raw.numTodoTests, raw.numPendingTestSuites];
  if (!pending.every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)) return report("missing");
  if (pending.some(Boolean)) return report("skipped");
  const seen = new Set<string>();
  for (const s of raw.testResults) {
    if (!record(s) || typeof s.name !== "string" || seen.has(s.name)) return report("missing");
    seen.add(s.name);
    const fixture = paths.get(s.name);
    if (
      !fixture?.suite ||
      !Array.isArray(s.assertionResults) ||
      !s.assertionResults.length ||
      !s.assertionResults.every(record)
    )
      return report("missing");
    const ids = samples(s.assertionResults, fixture.source);
    for (const t of s.assertionResults) {
      if (typeof t.fullName !== "string" || !t.fullName.trim()) return report("missing");
      rows.push({
        suite: fixture.suite,
        method: t.fullName,
        sample: ids.get(t),
        ...classifyJestFailure(
          t,
          promises,
          load ? { testPath: s.name, testSource: fixture.source, load, ...(confirm?{collect:(site:RejectionSite)=>sites.push(site)}:{}) } : undefined,
          observations
        ),
      });
    }
    const failed = s.assertionResults.some((t) => t.status === "failed");
    if (s.status !== (failed ? "failed" : "passed")) return report("runtime");
  }
  if (seen.size !== paths.size || new Set(rows.map(methodKey)).size !== rows.length) return report("missing");
  for (const kind of ["runtime", "skipped", "missing"] as const)
    if (rows.some((t) => t.kind === kind)) return report(kind);
  const failed = rows.filter((t) => t.kind === "assertion").length;
  if (
    raw.numTotalTests !== rows.length ||
    raw.numFailedTests !== failed ||
    raw.numPassedTests !== rows.length - failed ||
    raw.success !== !failed ||
    exit !== (failed ? 1 : 0)
  )
    return report("missing");
  if(sites.length&&!confirm?.(sites,rows))return summarizeJest(raw,exit,version,paths,promises,load,observations);
  return report("complete");
}

// A Jest %s title for an Error parameter includes its creation stack. In an
// isolated checkout only the root of a proven stack frame may differ. Match
// the full normalized method AND the original static table row fingerprint.
type CheckoutIdentity = { root: string; base: string; expected: readonly Method[] };
function relocated(rows: EvidenceRow[], identity?: CheckoutIdentity) {
  if (!identity) return rows;
  const { root, base, expected } = identity;
  const planned = new Set(expected.map(methodKey));
  return rows.map((row) => {
    if (!row.sample || !row.method.includes("\n    at ") || planned.has(methodKey(row))) return row;
    const [title, ...stack] = row.method.split("\n");
    // Jest also records a named module frame for top-level Error parameters.
    // Require the exact suite and source coordinates before relocating any frames.
    const owner = root + "/apps/reference/RN/" + row.suite + ":";
    const first = stack[0] ?? "";
    const direct = "    at " + owner;
    const named = "    at Object.<anonymous> (" + owner;
    if (!(first.startsWith(direct) && /^\d+:\d+(?: \{)?$/.test(first.slice(direct.length))) &&
        !(first.startsWith(named) && /^\d+:\d+\)(?: \{)?$/.test(first.slice(named.length)))) return row;
    const lines = stack.map((frame) => {
      const at = frame.indexOf(root + "/");
      if (
        at < 0 ||
        !/^    at (?:.* \()?$/.test(frame.slice(0, at)) ||
        !/^\/(?:apps\/reference\/RN|node_modules)\/.+:\d+:\d+(?:\)(?: \{)?)?$/.test(frame.slice(at + root.length))
      )
        return frame;
      return frame.slice(0, at) + base + frame.slice(at + root.length);
    });
    const adjusted = { ...row, method: [title, ...lines].join("\n") };
    if (!planned.has(methodKey(adjusted))) throw Error("复建参数化用例与原版身份不一致");
    return adjusted;
  });
}

// Preserve v1 receipt identities for unique names. Only statically proved
// table samples may disambiguate duplicate titles in a physical checkout.
export function physicalJestRows(
  raw: unknown,
  version: string,
  paths: ReadonlyMap<string, { suite: string; source: string }>,
  identity?: CheckoutIdentity
) {
  const report = summarizeJest(raw, 0, version, paths);
  if (report.status !== "complete" || report.rows.some((r) => r.kind !== "pass")) throw Error("物理源码回归覆盖不完整");
  const seen = new Set<string>(),
    repeated = new Set<string>();
  const rows = relocated(report.rows, identity);
  for (const { suite, method } of rows) {
    const key = JSON.stringify([suite, method]);
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  return rows
    .map(({ suite, method, sample }) => {
      if (!repeated.has(JSON.stringify([suite, method]))) return [suite, method];
      if (!sample) throw Error("同名回归缺少样本身份");
      return [suite, method, sample];
    })
    .sort();
}
