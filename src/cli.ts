#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { initialize, loadWorkflow } from './workflow.js';
import { run } from './runner.js';
import { buildInput, verifyArtifact } from './build.js';
import { loadRetest } from './retest.js';

const help = `Agentic DevFlow · amw

  amw --version                    Print the installed CLI version
  amw init [--template NAME]       Create amw.yaml for node or android (default)
  amw plan                         Validate and print the checks
  amw run                          Execute checks, stopping at the first failure
  amw run --task "Add retries"     Ask Codex to implement a change before checks
  amw run --repair                 Ask Codex for one repair, then recheck
  amw run --ticket ID --platform android --build 42 --artifact path/to/app.apk
  amw plan --retest request.json   Preview returned observations and the local checks
  amw run --retest request.json --build 43 --artifact path/to/app.apk [--fix-feedback]
  amw verify-artifact --report path/to/report.json --artifact path/to/app.apk

Use -f, --file <path> to select a workflow. Commands run from its directory.
Build paths on run are relative to the workflow. Verification paths are relative to the shell.
Review the workflow and notes before running. Retest alone makes no model calls.
--task, --repair and --fix-feedback can edit files and send context to Codex.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string', short: 'f' },
      template: { type: 'string' },
      ticket: { type: 'string' }, platform: { type: 'string' }, build: { type: 'string' },
      artifact: { type: 'string' }, report: { type: 'string' },
      task: { type: 'string' },
      repair: { type: 'boolean' },
      retest: { type: 'string' }, 'fix-feedback': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help || !process.argv.slice(2).length) return console.log(help);
  if (values.version) {
    if (positionals.length || Object.keys(values).length !== 1) throw new Error('Use amw --version on its own');
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return console.log(pkg.version);
  }
  const [command] = positionals;
  if (command !== 'init' && values.template !== undefined) {
    throw new Error('Only init accepts --template');
  }
  if (command === 'verify-artifact' && positionals.length === 1) {
    if (!values.report || !values.artifact || Object.keys(values).some(k => !['report', 'artifact'].includes(k))) {
      throw new Error('Use verify-artifact --report <file> --artifact <file>');
    }
    if (await verifyArtifact(values.report, values.artifact)) console.log('AMW  MATCH · artifact bytes match this report');
    else {
      console.error('AMW  MISMATCH · artifact bytes differ from this report');
      process.exitCode = 1;
    }
    return;
  }
  if (values.report !== undefined) throw new Error('--report requires verify-artifact');
  if (positionals.length !== 1 || !command || !['init', 'plan', 'run'].includes(command)) {
    throw new Error('Use amw init, plan or run. See amw --help.');
  }
  if ((values.task !== undefined || values.repair) && command !== 'run') {
    throw new Error('Only run accepts --task and --repair');
  }
  if (values.task !== undefined && !values.task.trim()) throw new Error('Empty task');
  if (values['fix-feedback'] && (command !== 'run' || !values.retest)) {
    throw new Error('--fix-feedback requires run --retest');
  }
  if (values.retest !== undefined && (command === 'init' || !values.retest.trim() || values.task || values.repair)) {
    throw new Error('Use --retest <file> with plan or run, without --task or --repair');
  }
  if (command !== 'run' && [values.ticket, values.platform, values.build, values.artifact].some(v => v !== undefined)) {
    throw new Error('Build review options require run');
  }
  const file = values.file ?? 'amw.yaml';
  const path = resolve(file);
  if (command === 'init') {
    initialize(path, values.template);
    return console.log(`Created ${file}. Review the commands with amw plan.`);
  }
  const workflow = loadWorkflow(path);
  const retest = values.retest ? await loadRetest(values.retest, workflow) : undefined;
  console.log(`AMW  ${workflow.name}`);
  if (command === 'plan') {
    if (retest) {
      const { ticket, platform, number } = retest.from;
      console.log(`Retest  ${ticket} · ${platform} · #${number} · private observations`);
      for (const r of retest.returns) console.log(`  ${r.role} · ${JSON.stringify(r.note)}`);
    }
    workflow.steps.forEach((step, i) => {
      console.log(`${i + 1}. ${step.name} (${step.timeout}s)  ${JSON.stringify(step.run)}`);
      if (step.gate) console.log(`   Gate  ${step.gate.join(', ')}`);
    });
    return;
  }
  const build = buildInput(retest ? {
    ...values, ticket: values.ticket ?? retest.from.ticket, platform: values.platform ?? retest.from.platform,
  } : values);
  if (!(await run(workflow, dirname(path), {
    task: values.task, repair: values.repair, build, retest, fixFeedback: values['fix-feedback'],
  }))) process.exitCode = 1;
}

main().catch(error => {
  console.error('amw:', error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
