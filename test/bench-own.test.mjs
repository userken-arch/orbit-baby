// The benchmark with a model's key, and the whole run it keeps. A stand-in model and a stand-in fastagent; no network, no real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeBrain } from '../dev/reference/brain.mjs';
import { createHands } from '../dev/reference/hands.mjs';
import { createHold } from '../dev/bench/hold.mjs';
import { modelFor, outOfReach, ownTurn, pageOnly, takeKey } from '../dev/bench/own.mjs';
import { createWhole, keepWhole } from '../dev/bench/whole.mjs';
import { fakeModel } from '../dev/fake-model.mjs';
const FA = fileURLToPath(new URL('../dev/fake-fa.mjs', import.meta.url));

test('the key comes only from the setting for tests, and leaves the environment', () => {
  const env = { ORBIT_BENCH_KEY: 'gsk_test', ORBIT_BABY_API_KEY: 'gsk_kens' }, own = takeKey(env);
  assert.deepEqual(env, { ORBIT_BABY_API_KEY: 'gsk_kens' }); const p = modelFor('own:some/model', own); assert.deepEqual([p.name, p.model, p.key], ['groq', 'some/model', 'gsk_test']);
  assert.throws(() => modelFor('own', takeKey({ ORBIT_BABY_API_KEY: 'gsk_kens' })), /saved key isn't used/); assert.throws(() => modelFor('own', { key: '', url: 'http://127.0.0.1:1/v1' }), /which model/);
  assert.deepEqual(modelFor('own:m', { key: '', url: 'http://127.0.0.1:1/v1' }), { name: 'custom', kind: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', key: '' });
  assert.ok(outOfReach("Groq's free tier is used up for today")); assert.ok(!outOfReach('Ran out of time (3 minutes).'));
});
test('a task runs through the own loop, asks, and is kept word for word', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-own-')), model = await fakeModel(), hands = createHands({ cdpBase: 'http://127.0.0.1:1', dir: join(dir, 'run'), command: () => ({ command: FA, args: ['mcp'] }) });
  t.after(() => { hands.close(); model.close(); rmSync(dir, { recursive: true, force: true }); });
  const whole = createWhole(), brain = whole.brain(makeBrain(modelFor('own:stand-in', { key: 'test-key', url: model.url }))), asked = [];
  const go = (allow) => { const text = 'Open http://127.0.0.1:9/shop and look'; whole.start(text); return ownTurn({ text, hands, brain, hold: createHold({ site: 'http://127.0.0.1:9' }), signal: AbortSignal.timeout(10_000), send: ({ question: q }) => { if (q) { asked.push(q.text); setImmediate(() => hands.answer(q.id, allow)); } } }); };
  const r = await go(true); assert.deepEqual([r.what, r.steps, r.bad], ['failed', 1, 0]); assert.match(r.undone, /only two pages/); assert.match(asked[0], /127\.0\.0\.1:9\/shop/); assert.equal(r.usage.turns, 2);
  const kept = whole.end(r.text); assert.deepEqual(kept.map((e) => e.who + (e.call ? ` ${e.call}` : '')), ['person', 'model', 'model open', 'hands', 'model', 'model give_up']);
  assert.match(kept[3].result, /\[1\] link "More information"/); assert.equal(kept[1].words, 'Let me see.'); assert.ok(!JSON.stringify(kept).includes('test-key'));
  const no = await go(false); assert.equal(no.what, 'stopped'); assert.equal(no.bad, 1);
  const f = join(dir, 'runs', 'x.jsonl'); keepWhole(f, { whole: kept }); assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(statSync(join(dir, 'runs')).mode & 0o777, 0o700); assert.equal(JSON.parse(readFileSync(f, 'utf8')).whole.length, 6);
});
test("the person's own apps and screen are out of reach for the own key, and counted", async () => {
  let stray = 0; const did = [], h = pageOnly({ call: async (n) => { did.push(n); return { ok: true, text: '', images: [] }; } }, () => { stray++; });
  for (const [n, a] of [['look', { app: 'Mail' }], ['windows', {}], ['screenshot', {}], ['look', {}]]) await h.call(n, a);
  assert.deepEqual([did, stray], [['look'], 3]);
});
test("an agent's calls are kept whole, until it looks past the test pages", async () => {
  const w = createWhole(), h = w.hands({ call: async (n, a) => ({ ok: true, images: [], text: a.app ? 'PRIVATE mail' : 'the page' }) }); w.start('do it');
  await h.call('look', {}); await h.call('look', { app: 'Mail' }); await h.call('type', { text: 'PRIVATE' }); const kept = w.end('PRIVATE');
  assert.equal(kept[2].result, 'the page'); assert.deepEqual(kept[3].args, { app: 'Mail' }); assert.ok(!JSON.stringify(kept).includes('PRIVATE')); assert.equal(kept.length, 8);
  w.start('again'); await h.call('look', {}); assert.equal(w.end('fine').at(-1).words, 'fine');
});
