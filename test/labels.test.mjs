// Where stickers land on the paper, and which icon a name gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { SHEETS, layOut, perSheet } = await import('../public/labels.js');
const { TOOL_ICONS, toolIcon } = await import('../public/tool-icons.js');

test('every sheet fits US Letter, with the same margin on both sides', () => {
  for (const [name, s] of Object.entries(SHEETS)) {
    const right = 8.5 - (s.left + (s.cols - 1) * s.dx + s.w);
    const bottom = 11 - (s.top + (s.rows - 1) * s.dy + s.h);
    assert.ok(Math.abs(right - s.left) < 0.02, `${name}: ${right} on the right`);
    assert.ok(Math.abs(bottom - s.top) < 0.02, `${name}: ${bottom} at the bottom`);
    assert.ok(s.dx >= s.w && s.dy >= s.h, name);
  }
});

test('stickers start after the used ones and go on to the next sheet', () => {
  const s = SHEETS[5160];
  assert.equal(perSheet(s), 30);
  const [first, second] = layOut(['a', 'b', 'c'], s, 29);
  assert.deepEqual(first.map((x) => [x.item, x.left, x.top]), [['a', 2.9375, 9.5], ['b', 5.6875, 9.5]]);
  assert.deepEqual(second.map((x) => [x.item, x.left, x.top]), [['c', 0.1875, 0.5]]);
  assert.deepEqual(layOut([], s, 1), []);
});

test('icons come from the choice, then the name, then the tags', () => {
  assert.equal(toolIcon({ name: 'DeWalt 20V cordless drill' }), 'drill');
  assert.equal(toolIcon({ name: 'Drill bit set' }), 'drill-bit');
  assert.equal(toolIcon({ name: 'Pipe wrench' }), 'pipe-wrench');
  assert.equal(toolIcon({ name: 'Drill', icon: 'hammer' }), 'hammer');
  assert.equal(toolIcon({ name: 'Big red one', tags: ['pliers'] }), 'pliers');
  assert.equal(toolIcon({ name: 'Mystery', icon: 'gone' }), 'tools');
  for (const key of Object.keys(TOOL_ICONS)) assert.match(key, /^[a-z0-9-]{1,40}$/); // what the Worker accepts
});
