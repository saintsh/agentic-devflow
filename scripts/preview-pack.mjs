// Prepare a local source archive. No registry, tag, remote or GitHub API access.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const localNames = new Set(['.amw', '.agentic-os', '.worktrees', 'agentic.config.yaml', '.gradle', 'dist', 'node_modules', 'build', 'local.properties', 'report.json']);
function privateName(segment) {
  return localNames.has(segment.toLowerCase()) || /\.local\.(?:json|ya?ml)$/i.test(segment) || /^\.env(?:\.|$)/i.test(segment) ||
    /^(?:amw-)?(?:feedback|retest|pilot)(?:[-.].*)?\.(?:json|csv)$/i.test(segment) ||
    /^amw-handoff.*\.md$/i.test(segment) ||
    /\.(?:apk|aab|ipa|hap|log|sqlite\d*|keystore|jks|p12|pem|key|mobileprovision|tgz|zip)$/i.test(segment);
}

function pack() {
  if (git('rev-parse', '--show-prefix').trim()) throw new Error('Run from the root of the source checkout');
  const revision = git('rev-parse', '--verify', 'HEAD').trim();
  if (git('status', '--porcelain=v1', '--untracked-files=no').trim()) {
    throw new Error('Commit or set aside tracked edits before packaging');
  }
  const json = path => JSON.parse(git('show', revision + ':' + path));
  const { name, version } = json('package.json');
  const lock = json('package-lock.json');
  if (name !== 'agentic-devflow' || !/^\d+\.\d+\.\d+-preview\.\d+$/.test(version) ||
      [lock, lock.packages?.['']].some(p => p?.version !== version || p.name !== name)) {
    throw new Error('Expected matching DevFlow preview versions in the package and lockfile');
  }
  const files = git('ls-tree', '-rz', '--full-tree', revision).split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t');
    const path = line.slice(tab + 1);
    if (!/^100(?:644|755) blob /.test(line) || tab < 1 || !path ||
        (path.startsWith('framework/config/') && !['framework/config/README.md', 'framework/config/reference.example.json'].includes(path)) ||
        /[\x00-\x1f\x7f]/.test(path) || path.split('/').some(privateName)) {
      throw new Error('Review the tracked file list for private output, nonregular files or unsafe names');
    }
    return path;
  });
  const root = join('.amw', 'previews');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const output = mkdtempSync(join(root, 'source-'));
  const base = name + '-' + version;
  const zip = base + '.zip';
  git('archive', '--format=zip', '--prefix=' + base + '/', '--output=' + join(output, zip), revision);
  const write = (name, text) => writeFileSync(join(output, name), text, { flag: 'wx', mode: 0o600 });
  write('SOURCE.json', JSON.stringify({ name, version, revision, files }, null, 2) + '\n');
  const lines = [zip, 'SOURCE.json'].map(file =>
    createHash('sha256').update(readFileSync(join(output, file))).digest('hex') + '  ' + file);
  write('SHA256SUMS', lines.join('\n') + '\n');
  console.log('Preview  ' + output);
  console.log('Source  ' + revision + ' · ' + files.length + ' files · ' + zip);
  console.log('Inspect the archive and history before sharing. Nothing was published.');
}

try {
  pack();
} catch (error) {
  console.error('DevFlow preview · ' + (error.status ? 'Expected a readable Git checkout with a commit' : error.message));
  process.exitCode = 2;
}
