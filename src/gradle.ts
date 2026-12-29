import { join } from 'node:path';
import type { Project, Target } from './init.js';

// A deliberately small subset of Gradle syntax. Do not evaluate a settings file,
// apply a plugin, or invoke the wrapper to discover tasks.
function withoutComments(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    token => token.startsWith('/') || token.startsWith('"""') || token.startsWith("'''")
      ? token.replace(/[^\n]/g, ' ') : token);
}

function script(project: Project, base: string) {
  const kotlin = project.read(base + '.gradle.kts');
  const groovy = project.read(base + '.gradle');
  if (kotlin !== undefined && groovy !== undefined) throw new Error(`Two Gradle files for ${base}. Review manually.`);
  return withoutComments(kotlin ?? groovy ?? '');
}

// Accept literal includes at the top level only. In particular, a conditional
// Android app may need properties that are absent on a normal JVM checkout.
function modules(settings: string) {
  const ids = new Set([':']);
  let depth = 0;
  let conditional = false;
  const lines = settings.replace(/\binclude\s*\(([^()]*)\)/g, (_, list: string) =>
    'include ' + list.replace(/\s+/g, ' ')).split('\n');
  for (const line of lines) {
    const list = depth === 0 && !conditional && /^\s*include\s+(.+?)\s*;?\s*$/.exec(line)?.[1];
    if (list) {
      for (const item of list.split(',')) {
        const name = /^\s*(["']):?([\w-]+(?:[.:][\w-]+)*)\1\s*$/.exec(item)?.[2];
        if (name) ids.add(':' + name);
        if (ids.size > 129) throw new Error('More than 128 Gradle modules. Write a custom workflow.');
      }
    }
    if (line.trim()) conditional = /^\s*(?:if\b|else\b|when\b)/.test(line);
    for (const c of line.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')) {
      if (c === '{') depth++;
      if (c === '}') depth--;
    }
  }
  return ids;
}

function moduleDir(project: Project, id: string) {
  let dir = '';
  if (id !== ':') {
    for (const segment of id.slice(1).split(':')) {
      dir = join(dir, segment);
      if (!project.directory(dir)) return;
    }
  }
  return dir;
}

// Only use aliases backed by an explicit, single-line plugin ID. An alias
// called "android.application" could just as well point to a library.
function pluginCatalog(project: Project) {
  const aliases = new Map<string, string>();
  if (!project.directory('gradle')) return aliases;
  const toml = project.read('gradle/libs.versions.toml') ?? '';
  let plugins = false;
  for (const line of toml.split('\n')) {
    if (/^\s*\[/.test(line)) plugins = /^\s*\[plugins\]\s*(?:#.*)?$/.test(line);
    if (!plugins) continue;
    const entry = /^\s*([\w.-]+)\s*=\s*\{([^#{}]+)\}\s*(?:#.*)?$/.exec(line);
    const id = entry && /(?:^|,)\s*id\s*=\s*["']([\w.-]+)["']/.exec(entry[2]!)?.[1];
    if (entry && id) aliases.set(entry[1]!.replace(/[-_]/g, '.'), id);
  }
  return aliases;
}

function pluginIds(build: string, catalog: () => Map<string, string>) {
  const plugins = /^[ \t]*plugins\s*\{([^{}]*)\}/m.exec(build)?.[1] ?? '';
  const ids = new Set<string>();
  for (const line of plugins.split(/[\n;]/)) {
    if (/\bapply\s*(?:\(\s*)?false\b/.test(line)) continue;
    const declare = /^\s*(id|kotlin)\s*(?:\(\s*)?["']([\w.-]+)["']/.exec(line);
    if (declare) ids.add((declare[1] === 'kotlin' ? 'org.jetbrains.kotlin.' : '') + declare[2]);
    const alias = /^\s*alias\s*\(\s*libs\.plugins\.([\w.]+)\s*\)/.exec(line)?.[1];
    const id = alias && catalog().get(alias);
    if (id) ids.add(id);
  }
  return ids;
}

export function gradleTargets(project: Project): Target[] {
  const settings = script(project, 'settings');
  if (/\.\s*projectDir\s*=/.test(settings)) {
    throw new Error('Custom Gradle project directories need a manual workflow. Review settings and module paths.');
  }
  const targets: Target[] = [];
  let aliases: Map<string, string> | undefined;
  const catalog = () => aliases ??= pluginCatalog(project);
  for (const id of modules(settings)) {
    const dir = moduleDir(project, id);
    if (dir === undefined) continue;
    const build = script(project, join(dir, 'build'));
    const ids = pluginIds(build, catalog);
    const app = ids.has('com.android.application');
    const jvm = ids.has('org.jetbrains.kotlin.multiplatform') && /(?:^|[;{])[ \t]*jvm\s*(?:\(\s*\)|\{)/m.test(build);
    if (!app && !jvm) continue;
    const wrapper = project.file('gradlew');
    if (wrapper && !(wrapper.mode & 0o111)) {
      throw new Error('gradlew is not executable. Review its permissions before initializing.');
    }
    const command = wrapper ? './gradlew' : 'gradle';
    const prefix = id === ':' ? ':' : id + ':';
    const step = (name: string, task: string) => ({ name, run: [command, prefix + task] });
    const notes = [wrapper ? 'Review the Gradle wrapper and scripts before running.' :
      'No gradlew found. Review scripts and use a compatible Gradle on PATH.'];
    if (id !== ':') notes.push('Only literal top-level modules are considered. Check custom paths and properties.');
    if (app) {
      notes.push('Assumes the debug variant. Check flavors and task names before running.');
      targets.push({ id, name: 'Android debug', notes, steps: [
        step('Unit tests', 'testDebugUnitTest'), step('Build APK', 'assembleDebug'),
      ] });
    } else {
      notes.push('JVM tests only. Native targets and device checks require separate steps.');
      targets.push({ id, name: 'Kotlin Multiplatform JVM', notes, steps: [step('JVM tests', 'jvmTest')] });
    }
  }
  return targets;
}
