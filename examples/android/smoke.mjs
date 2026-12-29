import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { checkLayout } from './layout.mjs';

const serial = process.env.ANDROID_SERIAL;
const dir = process.env.AMW_RUN_DIR;
if (!serial?.startsWith('emulator-') || !dir) {
  throw new Error('Run with AMW and set ANDROID_SERIAL to a dedicated Android emulator.');
}
const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], {
  timeout: 30000, maxBuffer: 12 * 1024 * 1024,
});
const pkg = 'dev.amw.counter';
const dump = '/data/local/tmp/amw-counter.xml';
async function screen(expected) {
  for (let i = 0; i < 4; i++) {
    await wait(350);
    adb('shell', 'uiautomator', 'dump', dump);
    const xml = adb('exec-out', 'cat', dump).toString();
    if (xml.includes(`package="${pkg}"`) && xml.includes(`text="${expected}"`)) return xml;
  }
  throw new Error(`Did not see "${expected}" on ${serial}`);
}

console.log(adb('install', '-r', 'app/build/outputs/apk/debug/app-debug.apk').toString());
console.log(adb('shell', 'am', 'start', '-S', '-W', '-n', pkg + '/.MainActivity').toString());
const initial = await screen('0 taps');
if (process.env.AMW_CHECK_BARS === '1') {
  writeFileSync(join(dir, 'layout.png'), adb('exec-out', 'screencap', '-p'));
  console.log(checkLayout(initial, adb('shell', 'dumpsys', 'window', 'displays').toString()));
}
const button = initial.match(/<node [^>]*text="Add one"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
if (!button) throw new Error('Could not locate Add one');
const [x1, y1, x2, y2] = button.slice(1).map(Number);
adb('shell', 'input', 'tap', String((x1 + x2) >> 1), String((y1 + y2) >> 1));
await screen('1 tap');
writeFileSync(join(dir, 'counter.png'), adb('exec-out', 'screencap', '-p'));
console.log('Verified 0 taps → Add one → 1 tap');
