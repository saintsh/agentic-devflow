import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLayout, counterRows, minimumCounterRows } from '../examples/android/layout.mjs';

const display = `InsetsSource type=statusBars frame=[0,0][1280,48] visible=true
InsetsSource type=navigationBars frame=[0,432][1280,480] visible=true`;
const screen = (y1, y2) => `<node text="AMW   /   COUNTER" package="dev.amw.counter" bounds="[0,${y1}][1280,130]"/>
<node text="Add one" package="dev.amw.counter" bounds="[432,300][848,${y2}]"/>`;

test('compact Android layout checks title and button against both system bars', () => {
  assert.throws(() => checkLayout(screen(15, 464), display), /-33 px.*-32 px/);
  assert.throws(() => checkLayout(screen(47, 410), display), /overlap/);
  assert.throws(() => checkLayout(screen(60, 433), display), /overlap/);
  assert.match(checkLayout(screen(48, 432), display), /0 px.*0 px/);
});

test('missing geometry, another app or an unsupported navigation edge cannot imply a pass', () => {
  const xml = screen(55, 412);
  assert.throws(() => checkLayout(xml, ''));
  assert.throws(() => checkLayout(xml.replace('dev.amw.counter', 'other.app'), display));
  assert.throws(() => checkLayout(xml, display.replace('[0,432]', '[1220,0]')));
});

const label = '<node text="0 taps" bounds="[200,100][1080,300]"/>';
function image(rows, format = 1) {
  const raw = Buffer.alloc(16 + 1280 * 480 * 4);
  [1280, 480, format, 1].forEach((value, i) => raw.writeUInt32LE(value, i * 4));
  for (let y = 0; y < 480; y++) {
    const line = 16 + y * 1280 * 4;
    raw.fill(255, line, line + 100 * 4); // Bright pixels outside the label.
    raw.fill(255, line + 300 * 4, line + 303 * 4); // Ignore isolated highlights.
    if (y >= 110 && y < 110 + rows) raw.fill(242, line + 500 * 4, line + 700 * 4);
  }
  return raw;
}

test('the same padded view cannot hide smaller counter text', () => {
  for (const rows of [66, 94, 95, 105]) {
    const measured = counterRows(label, image(rows, rows === 95 ? 2 : 1));
    assert.equal(measured, rows);
    assert.equal(measured >= minimumCounterRows, rows >= 95);
  }
});

test('unsupported frames and missing text are unavailable evidence', () => {
  const raw = image(105);
  for (const frame of [image(0), image(100, 4), raw.subarray(16)]) {
    assert.throws(() => counterRows(label, frame));
  }
  assert.throws(() => counterRows('', raw));
  assert.throws(() => counterRows(label.replace('1080', '1281'), raw));
  assert.throws(() => counterRows(label.replace('300', '100'), raw));
  raw.writeUInt32LE(480, 0);
  assert.throws(() => counterRows(label, raw));
});
