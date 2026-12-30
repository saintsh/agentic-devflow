#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadWorkflow } from './workflow.js';
import { initialize } from './init.js';
import { run } from './runner.js';
import { buildInput, verifyArtifact } from './build.js';
import { loadRetest, retestWorkflow, type RetestInput } from './retest.js';
import { fixScope } from './fix-scope.js';

const help = `Agentic DevFlow · amw

  amw --version                    Print the installed CLI version
  amw init [--template NAME]       Create amw.yaml for node or android (default)
  amw init --auto [--dry-run]      Detect project checks next to the workflow file
  amw init --auto --target ID      Choose node or a listed Gradle path, e.g. :app
  amw init --auto --manager pnpm   Set npm, pnpm or yarn for an unmarked Node subproject
  amw plan                         Validate and print the checks
  amw run                          Execute checks, stopping at the first failure
  amw run --task "Add retries"     Ask Codex to implement a change before checks
  amw run --repair                 Ask Codex for one repair, then recheck
  amw run --ticket ID --platform android --build 42 --artifact path/to/app.apk
  amw plan --retest request.json   Preview returned observations and the local checks
  amw run --retest request.json --build 43 --artifact path/to/app.apk [--fix-feedback] [--repair]
  amw plan --report first.json --feedback qa.json [--feedback design.json]
  amw run --report first.json --feedback qa.json --build 43 --artifact path/to/app.apk
  amw verify-artifact --report path/to/report.json --artifact path/to/app.apk

Use -f, --file <path> to select a workflow. Commands run from its directory.
init --dry-run prints YAML without writing files or running any project commands.
Conditional Android apps need an explicit --target. Review any generated -P flag.
Build paths on run are relative to the workflow. Verification paths are relative to the shell.
With plan or run, --report and one or two --feedback files merge returns in memory.
Retests keep the steps and gates of a same-name sibling retest.yaml. Select it with -f.
Review the workflow and private notes with plan. Retest alone makes no model calls.
On retest, --fix-feedback edits from notes first. --repair allows one edit after
a measured gate failure on a clean checkout. Both flags allow up to two edits.
Add --fix-file <path> to retest plan and run to check the Git changes after edits.
Repeat for each tracked source file, relative to the workflow. No rollback or isolation.
--task, --repair and --fix-feedback can edit files and send context to Codex.`;

async function main() {
  const { values, positionals, tokens } = parseArgs({
    tokens: true,
    allowPositionals: true,
    options: {
      file: { type: 'string', short: 'f' },
      template: { type: 'string' },
      auto: { type: 'boolean' }, target: { type: 'string' }, manager: { type: 'string' },
      'dry-run': { type: 'boolean' },
      ticket: { type: 'string' }, platform: { type: 'string' }, build: { type: 'string' },
      artifact: { type: 'string' }, report: { type: 'string' },
      task: { type: 'string' },
      repair: { type: 'boolean' },
      feedback: { type: 'string', multiple: true },
      retest: { type: 'string' }, 'fix-feedback': { type: 'boolean' },
      'fix-file': { type: 'string', multiple: true },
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
  for (const name of ['report', 'retest']) {
    if (tokens.filter(t => t.kind === 'option' && t.name === name).length > 1) {
      throw new Error(`Select only one --${name} file`);
    }
  }
  if (command !== 'init' && (values.template !== undefined || values.auto ||
      values.target !== undefined || values.manager !== undefined || values['dry-run'])) {
    throw new Error('Only init accepts --template, --auto, --target, --manager and --dry-run');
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
  if (positionals.length !== 1 || !command || !['init', 'plan', 'run'].includes(command)) {
    throw new Error('Use amw init, plan or run. See amw --help.');
  }
  if ((values.task !== undefined || values.repair) && command !== 'run') {
    throw new Error('Only run accepts --task and --repair');
  }
  if (values.task !== undefined && !values.task.trim()) throw new Error('Empty task');
  let retestInput: RetestInput | undefined = values.retest;
  if (values.report !== undefined || values.feedback) {
    if (!values.report?.trim() || !values.feedback?.length || values.feedback.length > 2 ||
        values.feedback.some(file => !file.trim()) || retestInput !== undefined) {
      throw new Error('Use --report with one or two --feedback files, without --retest');
    }
    retestInput = { report: values.report, feedback: values.feedback };
  }
  if (retestInput !== undefined && (command === 'init' || values.retest?.trim() === '' || values.task)) {
    throw new Error('Retest with plan or run, without --task');
  }
  if (values['fix-feedback'] && (command !== 'run' || !retestInput)) {
    throw new Error('--fix-feedback requires run with --retest or --report and --feedback');
  }
  const files = values['fix-file'];
  if (files && (!retestInput || (command === 'run' && !values['fix-feedback'] && !values.repair))) {
    throw new Error('--fix-file requires retest plan or a retest run with --fix-feedback or --repair');
  }
  if (command !== 'run' && [values.ticket, values.platform, values.build, values.artifact].some(v => v !== undefined)) {
    throw new Error('Build review options require run');
  }
  const file = values.file ?? 'amw.yaml';
  const path = resolve(file);
  if (command === 'init') {
    if (!file.trim()) throw new Error('Expected a workflow file path');
    const source = initialize(path, values);
    if (values['dry-run']) return process.stdout.write(source);
    if (values.auto) {
      for (const line of source.split('\n')) {
        if (!line.startsWith('# ')) break;
        console.log(line.slice(2));
      }
    }
    const plan = values.file === undefined ? 'amw plan' : `amw plan -f '${file.replaceAll("'", "'\\''")}'`;
    return console.log(`Created ${file}. Review the commands with ${plan}.`);
  }
  const workflow = retestInput ? retestWorkflow(path) : loadWorkflow(path);
  const retest = retestInput ? await loadRetest(retestInput, workflow) : undefined;
  const scope = files && fixScope(path, files);
  console.log(`AMW  ${workflow.name}`);
  if (command === 'plan') {
    if (retest) {
      const { ticket, platform, number } = retest.from;
      console.log(`Retest  ${ticket} · ${platform} · #${number} · private observations`);
      for (const r of retest.returns) console.log(`  ${r.role} · ${JSON.stringify(r.note)}`);
      if (scope) console.log('Allowed edits  ' + JSON.stringify(scope.names));
    }
    workflow.steps.forEach((step, i) => {
      const scope = !retest ? '' : retest.originalChecks.includes(i + 1) ? '[original] ' : '[added] ';
      console.log(`${i + 1}. ${scope}${step.name} (${step.timeout}s)  ${JSON.stringify(step.run)}`);
      if (step.gate) console.log(`   Gate  ${step.gate.join(', ')}`);
    });
    return;
  }
  const build = buildInput(retest ? {
    ...values, ticket: values.ticket ?? retest.from.ticket, platform: values.platform ?? retest.from.platform,
  } : values);
  if (!(await run(workflow, dirname(path), {
    task: values.task, repair: values.repair, build, retest, fixFeedback: values['fix-feedback'], scope,
  }))) process.exitCode = 1;
}

main().catch(error => {
  console.error('amw:', error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
