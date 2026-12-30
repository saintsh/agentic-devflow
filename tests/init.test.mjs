import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseWorkflow } from '../dist/workflow.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function project(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'devflow init '));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const path = name => join(cwd, name);
  const write = (name, data = '') => {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), typeof data === 'string' ? data : JSON.stringify(data));
  };
  function call(status, ...args) {
    const r = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 12000 });
    assert.equal(r.status, status, r.error?.message ?? r.stderr + r.stdout);
    return status === 0 ? r.stdout : r.stderr;
  }
  const preview = (...args) => call(0, 'init', '--auto', '--dry-run', ...args);
  const reject = (...args) => {
    const message = call(2, 'init', '--auto', ...args);
    assert.equal(existsSync(path('amw.yaml')), false);
    return message;
  };
  return { call, path, write, preview, reject };
}

const commands = text => parseWorkflow(text).steps.map(s => s.run);
const app = `plugins { id 'com.android.application' version '9.1.1' }`;
const shared = 'plugins { kotlin("multiplatform") }\nkotlin { jvm { } }';
const testScript = { test: 'node --version' };

test('a dry run is exact YAML, never executes scripts and does not reveal their contents', t => {
  const p = project(t);
  p.write('package.json', { name: 'internal', scripts: {
    pretest: 'node -e "require(\'fs\').writeFileSync(\'started\', \'x\')"',
    test: 'node --version', publish: 'secret', dev: 'secret',
  } });
  const yaml = p.preview();
  assert.doesNotMatch(yaml, /internal|secret|started|--version/);
  assert.deepEqual(commands(yaml), [['npm', 'run', 'test']]);
  assert.deepEqual(readdirSync(p.path('.')), ['package.json']);
  p.call(0, 'init', '--auto');
  assert.equal(readFileSync(p.path('amw.yaml'), 'utf8'), yaml);
  assert.match(p.call(0, 'plan'), /Run tests/);
  assert.equal(existsSync(p.path('started')), false);
  assert.match(p.call(0, 'run'), /PASS/);
  assert.ok(existsSync(p.path('started')));
});

test('detects package manager and supported scripts beside a nested output file', t => {
  const p = project(t);
  p.write('package.json', '{broken');
  p.write('web client/package.json', { packageManager: 'pnpm@10.0.0', scripts: {
    test: 'test', typecheck: 'tsc', build: 'compile', start: 'serve',
  } });
  p.write('web client/pnpm-lock.yaml');
  const args = ['-f', 'web client/checks.yaml'];
  assert.deepEqual(commands(p.preview(...args)), ['build', 'typecheck', 'test'].map(k => ['pnpm', 'run', k]));
  assert.match(p.call(0, 'init', '--auto', ...args), /amw plan -f 'web client\/checks.yaml'/);
  assert.match(p.call(0, 'plan', ...args), /pnpm/);
  assert.equal(existsSync(p.path('amw.yaml')), false);
});

test('an explicit manager helps an unmarked workspace member but cannot override conflicting evidence', t => {
  const p = project(t);
  p.write('package.json', { scripts: testScript });
  assert.match(p.preview(), /Assuming npm/);
  assert.deepEqual(commands(p.preview('--manager', 'pnpm')), [['pnpm', 'run', 'test']]);
  assert.match(p.reject('--manager', 'constructor'), /Node project/);
  assert.match(p.reject('--manager', 'yarn', '--target', ':app'), /Node project/);
  p.write('package-lock.json');
  assert.match(p.reject('--manager', 'pnpm'), /Conflicting/);
});

test('ignores the npm placeholder and reports absent checks, lock conflicts and unsupported managers', t => {
  const p = project(t);
  const stub = 'echo "Error: no test specified" && exit 1';
  p.write('package.json', { scripts: { test: stub, deploy: 'release' } });
  assert.match(p.reject(), /No supported/);
  p.write('package.json', { scripts: { test: stub, typecheck: 'tsc' } });
  p.write('yarn.lock');
  const yaml = p.preview();
  assert.match(yaml, /No test script/);
  assert.deepEqual(commands(yaml), [['yarn', 'run', 'typecheck']]);
  p.write('package-lock.json');
  assert.match(p.reject(), /Conflicting/);
  p.write('package.json', { packageManager: 'untrusted@1.0.0', scripts: testScript });
  assert.match(p.reject(), /Unsupported/);
});

test('a mixed root lists explicit targets and never guesses a module', t => {
  const p = project(t);
  p.write('package.json', { scripts: testScript });
  p.write('settings.gradle.kts', 'include(\n  ":apps:phone",\n  ":shared",\n  ":lib",\n)');
  p.write('apps/phone/build.gradle.kts', 'plugins { id("com.android.application") }');
  p.write('shared/build.gradle.kts', shared);
  p.write('lib/build.gradle.kts', 'plugins { id("com.android.library") }');
  p.write('gradlew', '#!/bin/sh\ntouch started\n');
  chmodSync(p.path('gradlew'), 0o700);
  const error = p.reject();
  assert.match(error, /--target node.*--target :apps:phone.*--target :shared/);
  assert.doesNotMatch(error, /:lib/);
  assert.deepEqual(commands(p.preview('--target', ':apps:phone')), [
    ['./gradlew', ':apps:phone:testDebugUnitTest'], ['./gradlew', ':apps:phone:assembleDebug'],
  ]);
  assert.deepEqual(commands(p.preview('--target', ':shared')), [['./gradlew', ':shared:jvmTest']]);
  assert.deepEqual(commands(p.preview('--target', 'node')), [['npm', 'run', 'test']]);
  assert.equal(existsSync(p.path('started')), false);
  assert.match(p.reject('--target', ':unknown'), /Unknown target/);
});

test('supports Groovy apps and a root application, with a documented system Gradle fallback', t => {
  const p = project(t);
  p.write('build.gradle', app);
  assert.deepEqual(commands(p.preview()), [
    ['gradle', ':testDebugUnitTest'], ['gradle', ':assembleDebug'],
  ]);
  p.write('build.gradle', "plugins { id 'com.android.application' version '8' apply false }");
  p.write('settings.gradle', "include ':client', ':utils'");
  p.write('client/build.gradle', app);
  assert.match(p.preview(), /No gradlew found/);
  assert.deepEqual(commands(p.preview())[1], ['gradle', ':client:assembleDebug']);
  p.write('gradlew');
  chmodSync(p.path('gradlew'), 0o600);
  assert.match(p.reject(), /not executable/);
});

test('conditional modules and commented declarations do not become default checks', t => {
  const p = project(t);
  p.write('settings.gradle.kts', `// include(":debug")
include(":shared")
if (providers.gradleProperty("opt").isPresent) {
  include(":phone")
}`);
  p.write('debug/build.gradle.kts', app);
  p.write('phone/build.gradle.kts', app);
  p.write('shared/build.gradle.kts', 'plugins { kotlin("multiplatform") }\nkotlin { /* jvm() */ iosArm64() }');
  assert.match(p.reject(), /No supported/);
  p.write('shared/build.gradle.kts', shared);
  assert.deepEqual(commands(p.preview()), [['gradle', ':shared:jvmTest']]);
});

test('literal opt-in Android app is discoverable but only runs with the chosen property', t => {
  const p = project(t);
  p.write('settings.gradle.kts', [
    'include(":shared")',
    'if (providers.gradleProperty("withMobile").orNull?.toBoolean() == true) {',
    '  // opt in at the root',
    '  include(":clients:phone")',
    '}',
  ].join('\n'));
  p.write('shared/build.gradle.kts', shared);
  p.write('clients/phone/build.gradle.kts', 'plugins { id("com.android.application") }');
  p.write('gradlew', '#!/bin/sh\ntouch started\n');
  chmodSync(p.path('gradlew'), 0o700);
  const normal = p.preview();
  assert.deepEqual(commands(normal), [['./gradlew', ':shared:jvmTest']]);
  assert.match(normal, /--target :clients:phone/);
  const args = ['--target', ':clients:phone'];
  const yaml = p.preview(...args);
  assert.match(yaml, /NO-SOURCE/);
  assert.deepEqual(commands(yaml), [
    ['./gradlew', '-PwithMobile=true', ':clients:phone:testDebugUnitTest'],
    ['./gradlew', '-PwithMobile=true', ':clients:phone:assembleDebug'],
  ]);
  p.call(0, 'init', '--auto', ...args);
  assert.equal(readFileSync(p.path('amw.yaml'), 'utf8'), yaml);
  assert.match(p.call(0, 'plan'), /-PwithMobile=true/);
  assert.equal(existsSync(p.path('started')), false);
});

test('a conditional app alone needs explicit selection and a simple positive literal property', t => {
  const p = project(t);
  const condition = 'providers.gradleProperty("mobile").orNull?.toBoolean() == true';
  const block = 'if (' + condition + ') { include(":phone") }';
  p.write('phone/build.gradle.kts', app);
  p.write('settings.gradle.kts', block);
  assert.match(p.reject(), /--target :phone/);
  assert.deepEqual(commands(p.preview('--target', ':phone'))[1], ['gradle', '-Pmobile=true', ':phone:assembleDebug']);
  for (const unsupported of [
    block.replace('== true', '!= true'), block.replace('== true', '== false'),
    block.replace('"mobile"', 'key'), block.replace('mobile', 'mobile secret'),
    block.replace('mobile', '$flag'), block.replace('== true', '== true && more'),
    block.replace('include', 'setup(); include'), '/*\n' + block + '\n*/', '"""\n' + block + '\n"""',
    'if (outer) {\n' + block + '\n}', 'if (outer)\n' + block, block + '\nelse { other() }',
    block + '\n' + block.replace('mobile', 'another'),
  ]) {
    p.write('settings.gradle.kts', unsupported);
    assert.match(p.reject('--target', ':phone'), /No supported|Unknown target|Ambiguous/);
  }
  p.write('settings.gradle.kts', block);
  p.write('phone/build.gradle.kts', shared);
  assert.match(p.reject('--target', ':phone'), /No supported|Unknown target/);
});

test('a matching catalog declaration is required to recognize an Android plugin alias', t => {
  const p = project(t);
  p.write('settings.gradle.kts', 'include(":app")');
  p.write('app/build.gradle.kts', 'plugins { alias(libs.plugins.android.application) }');
  assert.match(p.reject(), /No supported/);
  p.write('gradle/libs.versions.toml', '[plugins]\nandroid-application = { id = "com.android.application", version.ref = "agp" }');
  assert.deepEqual(commands(p.preview())[0], ['gradle', ':app:testDebugUnitTest']);
});

test('existing configuration, links, invalid JSON and unsupported flags cause no writes', t => {
  const p = project(t);
  assert.match(p.reject(), /No supported/);
  p.write('package.json', '{"secret":"sensitive",');
  assert.doesNotMatch(p.reject(), /sensitive/);
  p.write('package.json', ' '.repeat(1024 * 1024 + 1));
  assert.match(p.reject(), /1 MiB/);
  p.write('package.json', { scripts: testScript });
  assert.match(p.reject('--template', 'node'), /Choose/);
  assert.match(p.call(2, 'init', '--target', 'node'), /requires/);
  assert.match(p.call(2, 'plan', '--auto'), /Only init/);
  assert.match(p.call(2, 'run', '--dry-run'), /Only init/);
  assert.equal(p.call(0, 'init', '--template', 'node', '--dry-run').includes('npm'), true);
  assert.equal(existsSync(p.path('amw.yaml')), false);
  p.write('amw.yaml', 'keep');
  assert.match(p.call(2, 'init', '--auto'), /already exists/);
  p.preview();
  assert.equal(readFileSync(p.path('amw.yaml'), 'utf8'), 'keep');
  symlinkSync('amw.yaml', p.path('other.yaml'));
  p.call(2, 'init', '--auto', '-f', 'other.yaml');
  assert.equal(readFileSync(p.path('amw.yaml'), 'utf8'), 'keep');
});

test('does not follow a manifest link or a redirected Gradle module', t => {
  const p = project(t);
  p.write('other.json', { scripts: testScript });
  symlinkSync('other.json', p.path('package.json'));
  assert.match(p.reject(), /regular file/);
  p.write('settings.gradle', "include ':client'");
  p.write('private/build.gradle', app);
  symlinkSync('private', p.path('client'));
  assert.match(p.reject('--target', ':client'), /no links/);
});

test('custom module mappings and lookalike plugin names do not produce a confident plan', t => {
  const p = project(t);
  p.write('settings.gradle', "include ':app'\nproject(':app').projectDir = file('alternate')");
  p.write('app/build.gradle', app);
  assert.match(p.reject(), /manual workflow/);
  p.write('settings.gradle', "include ':app'");
  p.write('app/build.gradle', "plugins { alias(libs.plugins.android.application) }");
  p.write('gradle/libs.versions.toml', '[plugins]\nandroid-application = { id = "com.android.library" }');
  assert.match(p.reject(), /No supported/);
});
