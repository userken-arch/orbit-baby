import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWatch } from '../dev/reference/harness/watch.mjs';
import { createBrain } from '../dev/reference/harness/index.mjs';
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const watching = (o) => { const got = []; return { got, w: createWatch({ onTrouble: (t) => got.push(t.what), quietMs: 60, waitMs: 60, many: 3, ...o }) }; };

test('silence is told once for each silence, and an open question is not silence', async () => {
  const { got, w } = watching(); w.heard('Reading'); await nap(100); assert.deepEqual(got, ['quiet']); w.heard('x'); await nap(100); assert.deepEqual(got, ['quiet', 'quiet']);
  w.question(true); await nap(100); assert.deepEqual(got.slice(2), ['waiting']); w.end(); await nap(100); assert.equal(got.length, 3);
});
test('the same failure twice, many steps, and the way round Orbit are each told once', () => {
  const { got, w } = watching({ quietMs: 9999 }), bad = { tool: 'click', ok: false, error: 'gone', what: 'click' };
  w.step(bad); assert.deepEqual(got, []); w.step(bad); w.step(bad); w.step({ what: 'Running CDP_BASE=x fastagent snap', ok: true }); w.step({ what: 'Running fa tabs', ok: true }); w.end();
  assert.deepEqual(got, ['repeated', 'many', 'shell']);
});
test('a no from the person is not a failure', () => { const { got, w } = watching({ quietMs: 9999 }); for (let i = 0; i < 2; i++) w.step({ tool: 'x', ok: false, by: 'refused', what: 'x' }); w.end(); assert.deepEqual(got, []); });
test('trouble reaches the orb and the log, and counts in the end line', async () => {
  const kept = [], events = []; let say; const brain = createBrain({ watch: { quietMs: 40 }, record: (e) => kept.push(e), hands: { connect: async () => { throw new Error('none'); }, listen() {}, answer() {} },
    make: (_, o) => { say = o.onMessage; const f = { up: false, say: () => true, send: () => true, close: async () => {} }; setTimeout(() => { f.up = true; o.onChange(true); }); return f; } });
  const p = brain.turn({ use: 'opencode', folder: '/w', text: 'x', send: (e) => events.push(e) }); await nap(30); say({ type: 'status', text: 'Reading a page' }); await nap(80); say({ type: 'reply', text: 'ok' }); await p; await brain.close();
  assert.ok(events.some((e) => /Nothing new.*Reading a page/.test(e.label))); assert.deepEqual(kept.map((e) => [e.kind, e.what]), [['trouble', 'quiet'], ['turn', 'answered']]); assert.equal(kept[1].troubles, 1);
});
