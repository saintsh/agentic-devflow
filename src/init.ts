import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseWorkflow } from './workflow.js';
import { gradleTargets } from './gradle.js';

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

export type Target = {
  id: string;
  optIn?: boolean;
  name: string;
  notes: string[];
  steps: { name: string; run: string[] }[];
};

// Read only known markers. Never enumerate the repository or run a package manager.
export class Project {
  constructor(private readonly root: string) {}

  file(name: string) {
    const path = join(this.root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error(`Expected a regular file at ${name} (no links)`);
    return stat;
  }

  directory(name: string) {
    const stat = lstatSync(join(this.root, name), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Expected a directory at ${name} (no links)`);
    return !!stat;
  }

  read(name: string): string | undefined {
    if (!this.file(name)) return;
    const fd = openSync(join(this.root, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 1024 * 1024) {
        throw new Error(`Expected a regular file up to 1 MiB at ${name}`);
      }
      return readFileSync(fd, 'utf8').replace(/^\uFEFF/, '');
    } finally {
      closeSync(fd);
    }
  }
}

const managers = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'],
  yarn: ['yarn.lock'],
};

function packageManager(project: Project, declared: unknown, requested?: string) {
  const hints = Object.entries(managers).filter(([, names]) => names.some(name => project.file(name)));
  const explicit = typeof declared === 'string' && /^(npm|pnpm|yarn)(?:@[^\s]+)?$/.exec(declared)?.[1];
  if ((declared !== undefined && !explicit) || project.file('bun.lock') || project.file('bun.lockb')) {
    throw new Error('Unsupported package manager. Choose npm, pnpm or Yarn in package.json or write a custom workflow.');
  }
  const manager = explicit || hints[0]?.[0] || requested || 'npm';
  if ((requested && requested !== manager) || hints.some(([hint]) => hint !== manager)) {
    throw new Error('Conflicting package manager markers. Review packageManager and lockfiles before initializing.');
  }
  return { manager, fallback: !explicit && !hints.length && !requested };
}

function nodeTarget(project: Project, requested?: string): Target | undefined {
  const raw = project.read('package.json');
  if (raw === undefined) return;
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch {
    throw new Error('Invalid package.json. Fix its JSON or select a Gradle target.');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Expected an object in package.json');
  }
  const scripts = manifest.scripts;
  const steps = [];
  // Only fixed script names enter the YAML. Never copy shell text, names or versions.
  const { manager, fallback } = packageManager(project, manifest.packageManager, requested);
  for (const [key, name] of [['build', 'Build'], ['typecheck', 'Type check'], ['test', 'Run tests']] as const) {
    const script = scripts?.[key];
    if (typeof script !== 'string' || !script.trim()) continue;
    if (key === 'test' && /^echo ["']Error: no test specified["']\s*&&\s*exit 1$/.test(script.trim())) continue;
    steps.push({ name, run: [manager, 'run', key] });
  }
  if (!steps.length) return;
  const notes = [`package.json · ${manager}. Review scripts, hooks and dependencies before running.`];
  if (fallback) notes.push('No local manager marker. Assuming npm. Use --manager for a workspace package.');
  if (!steps.some(s => s.run[2] === 'test')) notes.push('No test script selected. Add your own checks before handoff.');
  return { id: 'node', name: 'Node.js checks', steps, notes };
}

function detect(root: string, target?: string, manager?: string) {
  const project = new Project(root);
  if (manager !== undefined) {
    if (!Object.hasOwn(managers, manager) || (target !== undefined && target !== 'node')) {
      throw new Error('Use --manager npm, pnpm or yarn with a Node project');
    }
    target = 'node';
  }
  if (target !== undefined && target !== 'node' && !target.startsWith(':')) {
    throw new Error('Use --target node or a Gradle path such as :app');
  }
  const targets: Target[] = [];
  if (!target || target === 'node') {
    const node = nodeTarget(project, manager);
    if (node) targets.push(node);
  }
  if (target !== 'node') targets.push(...gradleTargets(project));
  const defaults = targets.filter(t => !t.optIn);
  const selected = target ? targets.find(t => t.id === target) : defaults.length === 1 ? defaults[0] : undefined;
  if (!selected) {
    if (!targets.length) {
      throw new Error('No supported checks found. Look for build, typecheck or test in package.json, ' +
        'or an Android application or KMP JVM module. Use -f in the project root or choose a manual template.');
    }
    const options = targets.map(t => '--target ' + t.id + ' (' + t.name + (t.optIn ? ', opt-in' : '') + ')').join(', ');
    const reason = target ? 'Unknown target' : defaults.length ? 'Multiple targets' : 'No default target';
    throw new Error(reason + '. Repeat init --auto with ' + options);
  }
  if (!target) {
    for (const item of targets.filter(t => t.optIn)) {
      selected.notes.push('Optional Android app. Preview separately by adding --target ' + item.id + ' --dry-run to init --auto.');
    }
  }
  return [
    `# DevFlow target ${selected.id}. Commands run from this file's directory.`,
    ...selected.notes.map(note => '# ' + note),
    'name: ' + selected.name,
    'steps:',
    ...selected.steps.map(s => `  - name: ${s.name}\n    run: ${JSON.stringify(s.run)}`),
    '',
  ].join('\n');
}

export function initialize(path: string, options: {
  template?: string; auto?: boolean; target?: string; manager?: string; 'dry-run'?: boolean;
}) {
  const { template = 'android', auto, target } = options;
  if (auto && options.template !== undefined) throw new Error('Choose --auto or --template, not both');
  if (target !== undefined && !auto) throw new Error('--target requires init --auto');
  if (options.manager !== undefined && !auto) throw new Error('--manager requires init --auto');
  if (template !== 'node' && template !== 'android') throw new Error('Use --template node or android');
  const source = auto ? detect(dirname(path), target, options.manager) : starters[template];
  parseWorkflow(source);
  if (!options['dry-run']) {
    try {
      writeFileSync(path, source, { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error('Workflow already exists. Use amw plan to inspect it or -f to choose a new file.');
      }
      throw error;
    }
  }
  return source;
}
