import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { godCommand, godmode } from '../dev/reference/godmode.mjs';
import { createBrain } from '../dev/reference/harness/index.mjs';
import { createHands } from '../dev/reference/hands.mjs';

test('off unless turned on at the computer, and a broken file is off', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orbit-god-')), o = { env: {}, home }; t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(godmode(o), false); assert.equal(godCommand('turn on godmode', o), null); assert.equal(godCommand('/godmode onwards', o), null);
  assert.match(godCommand('/godmode on', { ...o, phone: true }), /only be turned on at the computer/); assert.equal(godmode(o), false);
  assert.match(godCommand('/godmode on', o), /is on/); assert.equal(godmode(o), true); assert.match(godCommand('/godmode', o), /is on/);
  assert.match(godCommand('/godmode off', { ...o, phone: true }), /is off/); assert.equal(godmode(o), false);
  writeFileSync(join(home, '.config/orbit-baby/godmode.json'), '{"on":"yes"'); assert.equal(godmode(o), false);
});
for (const god of [true, false]) test(`an agent's question with godmode ${god ? 'on is allowed at once and logged so' : 'off waits for the person'}`, async () => {
  const kept = [], events = [], sent = []; let say; const hands = { connect: async () => { throw new Error('none'); }, listen() {}, answer() {} };
  const brain = createBrain({ hands, god: () => god, record: (e) => kept.push(e), make: (_, o) => { say = o.onMessage; const f = { up: false, say: () => true, send: (m) => { sent.push(m); return true; }, close: async () => {} }; setTimeout(() => { f.up = true; o.onChange(true); }); return f; } });
  const p = brain.turn({ use: 'opencode', folder: '/w', text: 'x', send: (e) => events.push(e) }); await new Promise((r) => setTimeout(r, 30));
  say({ type: 'ask', id: '1', text: 'run?' }); say({ type: 'did', what: 'Running x', by: 'you', ok: true, ms: 1 }); say({ type: 'reply', text: 'ok' }); await p; await brain.close();
  assert.deepEqual(sent[0], god ? { type: 'answer', id: '1', allow: true } : { type: 'answer', id: '1', allow: false }); assert.equal(events.some((e) => e.question), !god);
  assert.deepEqual([kept[0].mode, kept[0].by], god ? ['god', 'god'] : ['ask', 'you']);
});
test("Orbit's own question is a yes only while a turn is on and godmode is too", async (t) => {
  let on = true; const h = createHands({ cdpBase: 'x', dir: null, askMs: 30, god: () => on, command: () => { throw new Error('none'); } }); t.after(() => h.close());
  assert.equal(await h.ask('file?'), 'no_answer'); h.listen(() => {}); assert.equal(await h.ask('file?'), 'allow'); assert.equal(await h.ask('x', AbortSignal.abort()), 'cancelled'); on = false; assert.equal(await h.ask('file?'), 'no_answer');
});
test("fastagent's own switch goes along, and its other settings stay", (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orbit-god-')), o = { env: {}, home }, f = join(home, '.config/fastagent/settings.json'), now = () => JSON.parse(readFileSync(f, 'utf8')); t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.config/fastagent'), { recursive: true }); writeFileSync(f, '{"browser":"http://x","history":true}');
  godCommand('/godmode on', o); assert.deepEqual(now(), { browser: 'http://x', history: true, godmode: true }); godCommand('/godmode off', o); assert.deepEqual(now(), { browser: 'http://x', history: true });
  writeFileSync(f, '{broken'); godCommand('/godmode on', o); assert.equal(readFileSync(f, 'utf8'), '{broken');
});
