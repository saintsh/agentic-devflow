import { buildKnowledge, changeKnowledge, EngineeringLibrary } from "./engineering-library.js";
import { readReplayFile } from "./quality-replay.js";
const [op, file, ...args] = process.argv.slice(2);
try {
  if (!file) throw Error();
  let result;
  if (op === "build" && args.length === 1) result = buildKnowledge(readReplayFile(file), args[0]!);
  else if (op === "inspect" && !args.length) {
    const view = new EngineeringLibrary(file).view();
    const counts: Record<string, number> = {};
    for (const i of view.items) counts[i.state] = (counts[i.state] ?? 0) + 1;
    result = { digest: view.digest, revision: view.revision, records: view.items.length, counts };
  } else if (op === "search" && args.length === 1) result = new EngineeringLibrary(file).lookup({ text: args[0]! });
  else if (op === "control" && args.length === 4 && /^\d+$/.test(args[0]!)) {
    const [revision, id, action, reason] = args;
    result = changeKnowledge(file, { id, action, reason }, Number(revision));
  } else throw Error();
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error("工程知识操作未通过。检查登记文件、证据、修订号与操作条件。");
  console.error(
    "knowledge-cli build <plan.json> <new.db> | inspect <db> | search <db> <query> | control <db> <revision> <id> <action> <reason>"
  );
  process.exitCode = 1;
}
