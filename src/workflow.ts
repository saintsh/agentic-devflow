import { readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { gateIds } from './gate.js';

export type Step = {
  name: string;
  run: string[];
  timeout: number;
  gate?: string[];
};

export type Workflow = {
  name: string;
  steps: Step[];
};

const starters = {
  node: `# Commands run relative to this file. Adjust the test script for your project.
name: Node.js tests
steps:
  - name: Run tests
    run: ["npm", "test"]
`,
  android: `# Commands run relative to this file. Adjust the module and variant for your app.
name: Android debug
steps:
  - name: Unit tests
    run: ["./gradlew", ":app:testDebugUnitTest"]
  - name: Build APK
    run: ["./gradlew", ":app:assembleDebug"]
`,
};

export function initialize(path: string, template = 'android'): void {
  if (template !== 'node' && template !== 'android') throw new Error('Use --template node or android');
  writeFileSync(path, starters[template], { flag: 'wx' });
}

function record(input: unknown, keys: string[], where: string): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error(`${where} must be a mapping`);
  }
  for (const key of Object.keys(input)) {
    if (!keys.includes(key)) throw new Error(`${where}: unknown key "${key}"`);
  }
  return input as Record<string, unknown>;
}

function label(input: unknown, where: string): string {
  if (typeof input !== 'string' || !input.trim() || /[\u0000-\u001f]/.test(input)) {
    throw new Error(`${where} needs a single-line name`);
  }
  return input.trim();
}

export function loadWorkflow(path: string): Workflow {
  const data = parse(readFileSync(path, 'utf8'), { maxAliasCount: 0 });
  const doc = record(data, ['name', 'steps'], 'workflow');
  const name = label(doc.name, 'workflow');
  if (!Array.isArray(doc.steps) || !doc.steps.length) throw new Error('Expected at least one step');
  const names = new Set<string>();
  const count = doc.steps.length;
  const steps = doc.steps.map((input, i) => {
    const where = `step ${i + 1}`;
    const step = record(input, ['name', 'run', 'timeout', 'gate'], where);
    const name = label(step.name, where);
    if (names.has(name)) throw new Error(`Repeated step name: ${name}`);
    names.add(name);
    const { run } = step;
    if (!Array.isArray(run) || !run.length ||
        run.some(arg => typeof arg !== 'string' || arg.includes('\0')) || !run[0].trim()) {
      throw new Error(`${where}: run must be an array of strings, e.g. [node, --version]`);
    }
    const timeout = step.timeout === undefined ? 600 : step.timeout;
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > 86400) {
      throw new Error(`${where}: timeout must be 1–86400 seconds`);
    }
    if (step.gate === undefined) return { name, run, timeout };
    if (i !== count - 1) throw new Error('Only the final step may declare a gate');
    return { name, run, timeout, gate: gateIds(step.gate) };
  });
  return { name, steps };
}
