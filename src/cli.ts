#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { initialize, loadWorkflow } from './workflow.js';
import { run } from './runner.js';

const help = `Agentic DevFlow · amw

  amw init [--template NAME]       Create amw.yaml for node or android (default)
  amw plan                         Validate and print the checks
  amw run                          Execute checks, stopping at the first failure
  amw run --task "Add retries"     Ask Codex to implement a change before checks
  amw run --repair                 Ask Codex for one repair, then recheck

Use -f, --file <path> to select a workflow. Commands run from its directory.
Review the workflow before running it. Both Codex options can edit files.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string', short: 'f', default: 'amw.yaml' },
      template: { type: 'string' },
      task: { type: 'string' },
      repair: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help || !process.argv.slice(2).length) return console.log(help);
  const [command] = positionals;
  if (positionals.length !== 1 || !command || !['init', 'plan', 'run'].includes(command)) {
    throw new Error('Use amw init, plan or run. See amw --help.');
  }
  if ((values.task !== undefined || values.repair) && command !== 'run') {
    throw new Error('Only run accepts --task and --repair');
  }
  if (values.task !== undefined && !values.task.trim()) throw new Error('Empty task');
  if (command !== 'init' && values.template !== undefined) {
    throw new Error('Only init accepts --template');
  }
  const path = resolve(values.file);
  if (command === 'init') {
    initialize(path, values.template);
    return console.log(`Created ${values.file}. Review the commands with amw plan.`);
  }
  const workflow = loadWorkflow(path);
  console.log(`AMW  ${workflow.name}`);
  if (command === 'plan') {
    workflow.steps.forEach((step, i) => {
      console.log(`${i + 1}. ${step.name} (${step.timeout}s)  ${JSON.stringify(step.run)}`);
    });
    return;
  }
  if (!(await run(workflow, dirname(path), values))) process.exitCode = 1;
}

main().catch(error => {
  console.error('amw:', error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
});
