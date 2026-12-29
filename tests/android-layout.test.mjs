import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLayout } from '../examples/android/layout.mjs';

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
