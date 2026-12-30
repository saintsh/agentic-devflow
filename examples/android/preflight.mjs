// The dedicated API 36 emulator must be unlocked and use English and gesture navigation.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { counterRows, measureLayout, minimumCounterRows } from './layout.mjs';

const { ANDROID_SERIAL: serial, AMW_GATE_DIR: dir } = process.env;
const pkg = 'dev.amw.counter';
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {
  timeout: 30000, maxBuffer: 12 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
});
const shell = (...args) => adb('shell', ...args).toString().trim();

function profile() {
  function override(type, pattern) {
    const value = shell('wm', type);
    if (!value.includes('Physical ' + type + ':')) throw new Error('Cannot read display ' + type);
    if (!value.includes('Override')) return 'reset';
    const setting = value.split('Override ' + type + ': ')[1]?.trim();
    if (!setting || !pattern.test(setting)) throw new Error('Unknown display ' + type);
    return setting;
  }
  const rotation = shell('wm', 'user-rotation');
  const font = shell('settings', 'get', 'system', 'font_scale');
  if (!/^(free|lock [0-3])$/.test(rotation) || !/^(null|\d+(\.\d+)?)$/.test(font)) {
    throw new Error('Cannot save the original screen configuration');
  }
  return { size: override('size', /^\d+x\d+$/), density: override('density', /^\d+$/), rotation, font };
}

function restore(previous) {
  const settings = [
    ['wm', 'size', previous.size],
    ['wm', 'density', previous.density],
    previous.font === 'null' ? ['settings', 'delete', 'system', 'font_scale'] :
      ['settings', 'put', 'system', 'font_scale', previous.font],
    ['wm', 'user-rotation', ...previous.rotation.split(' ')],
  ];
  let failed = false;
  for (const args of settings) {
    try { shell(...args); } catch { failed = true; }
  }
  if (failed || JSON.stringify(profile()) !== JSON.stringify(previous)) {
    throw new Error('Check display settings on the disposable emulator. Restoration incomplete.');
  }
}

async function rotate(landscape) {
  shell('wm', 'user-rotation', 'lock', landscape ? '1' : '0');
  for (let i = 0; i < 16; i++) {
    await sleep(350);
    const configuration = shell('am', 'get-config').split('\n')[0];
    if (configuration.includes(landscape ? 'w640dp-h240dp-' : 'w240dp-h640dp-') &&
        shell('settings', 'get', 'system', 'font_scale') === '2.0') {
      await sleep(500);
      return;
    }
  }
  throw new Error('Expected a 640 × 240 dp profile at 200% font');
}

function installedHash() {
  const path = shell('pm', 'path', pkg).match(/^package:(\/data\/app\/[A-Za-z0-9.~_=/+-]+\/base\.apk)$/)?.[1];
  if (!path) throw new Error('Expected a single installed counter APK');
  const hash = shell('sha256sum', path).split(/\s+/)[0];
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Cannot identify installed package');
  return hash;
}

async function capture(name) {
  const dump = '/data/local/tmp/amw-counter-preflight.xml';
  await sleep(350);
  if (!shell('uiautomator', 'dump', dump).includes(dump)) throw new Error('Missing UI hierarchy');
  const xml = adb('exec-out', 'cat', dump).toString();
  const label = (xml.match(/<node\b[^>]*>/g) ?? []).find(node =>
    node.includes('package="' + pkg + '"') && /text="\d+ taps?"/.test(node));
  if (!label) throw new Error('Counter unavailable. Check the device and app.');
  const count = label.match(/text="(\d+ taps?)"/)[1];
  const image = adb('exec-out', 'screencap', '-p');
  if (!image.subarray(1, 4).equals(Buffer.from('PNG')) ||
      image.readUInt32BE(16) !== (name === 'portrait' ? 480 : 1280) ||
      image.readUInt32BE(20) !== (name === 'portrait' ? 1280 : 480)) {
    throw new Error('Screen geometry changed during the gate');
  }
  writeFileSync(join(dir, name + '.png'), image, { mode: 0o600, flag: 'wx' });
  const rows = name === 'initial' || name === 'back'
    ? counterRows(label, adb('exec-out', 'screencap')) : undefined;
  return { xml, count, rows };
}

function start() {
  if (!shell('am', 'start', '-S', '-W', '-n', pkg + '/.MainActivity').includes('Status: ok')) {
    throw new Error('Unable to launch counter');
  }
}

function tap([left, top, right, bottom], edge = false) {
  const x = Math.round((left + right) / 2);
  const y = edge ? bottom - 16 : Math.round((top + bottom) / 2);
  if (y <= top || y >= bottom) throw new Error('Button too small for the tap test');
  shell('input', 'tap', String(x), String(y));
}

async function measure() {
  shell('wm', 'size', '480x1280');
  shell('wm', 'density', '320');
  shell('settings', 'put', 'system', 'font_scale', '2.0');
  start();
  await rotate(true);
  const first = await capture('initial');
  const layout = xml => measureLayout(xml, shell('dumpsys', 'window', 'displays'));
  const { top, bottom, button } = layout(first.xml);
  tap(button);
  const center = await capture('center');
  await rotate(false);
  const portrait = await capture('portrait');
  await rotate(true);
  const back = await capture('back');
  start();
  const restart = await capture('restart');
  tap(layout(restart.xml).button, true);
  const edge = await capture('edge');
  const result = (id, ok, detail) => ({ id, status: ok ? 'passed' : 'failed', detail });
  const once = (before, after) => before === '0 taps' && after === '1 tap';
  return [
    result('qa.tap', once(first.count, center.count), `Center tap · ${first.count} → ${center.count} (expected 0 → 1)`),
    result('qa.edge', once(restart.count, edge.count), `16 px above bottom · ${restart.count} → ${edge.count} (expected 0 → 1)`),
    result('qa.rotation', center.count === portrait.count && portrait.count === back.count,
      `Rotate and return · ${center.count} → ${portrait.count} → ${back.count} (must persist)`),
    result('design.title', top >= 0, `Title to status bar · ${top} px (minimum 0)`),
    result('design.button', bottom >= 0, `Button to navigation bar · ${bottom} px (minimum 0)`),
    result('design.counter_text', Math.min(first.rows, back.rows) >= minimumCounterRows,
      `Visible counter text before/after rotation · ${first.rows}/${back.rows} rows (minimum ${minimumCounterRows} each, reference 52 sp at 200% font)`),
  ];
}

async function main() {
  if (!dir || !/^emulator-\d+$/.test(serial ?? '')) {
    throw new Error('Run via AMW with ANDROID_SERIAL set to a dedicated emulator');
  }
  if (shell('getprop', 'ro.build.version.sdk') !== '36') throw new Error('Use an API 36 emulator');
  const previous = profile();
  // Always test Gradle's output. The CLI independently compares the file selected for handoff.
  const install = adb('install', '-r', 'app/build/outputs/apk/debug/app-debug.apk');
  if (!install.toString().includes('Success')) throw new Error('Installation failed');
  const sha256 = installedHash();
  let checks;
  const interrupted = () => {
    try { restore(previous); } finally { process.exit(2); }
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    checks = await measure();
    if (installedHash() !== sha256) throw new Error('Installed package changed during checks');
  } finally {
    restore(previous);
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
  }
  writeFileSync(join(dir, 'result.json'), JSON.stringify({ format: 'amw.gate.v1', sha256, checks }, null, 2),
    { flag: 'wx', mode: 0o600 });
  if (checks.some(c => c.status === 'failed')) process.exitCode = 1;
}

main().catch(error => {
  console.error('Preflight unavailable.', error.message);
  process.exitCode = 2;
});
