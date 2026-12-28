// Which free model answers, and moving on to the next one midway (harness/router.mjs, and `go` in acp.mjs). No agent and no quota.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAcp } from '../dev/reference/harness/acp.mjs';
import { createBrain } from '../dev/reference/harness/index.mjs';
import { createLog } from '../dev/reference/harness/log.mjs';
import { createRouter, isFree, reason } from '../dev/reference/harness/router.mjs';

const MIN = 60_000, NOON = Date.UTC(2026, 11, 26, 12);
const ALL = ['opencode/a-free', 'opencode/b-free', 'nvidia/hangs', 'nvidia/good', 'ifm/partway', 'openrouter/paid'];
function setup(rows, now = () => NOON) {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-router-')), bench = join(dir, 'bench.jsonl'), file = join(dir, 'router.json');
  writeFileSync(bench, rows.flatMap(([name, passed, n, s]) => Array.from({ length: n }, (_, i) => JSON.stringify({ name, ok: i < passed, ms: s * 1000 }))).join('\n') + '\nnot json\n');
  return { dir, bench, file, router: createRouter({ bench, file, now }), done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('only what cannot bill the person is free', () => {
  for (const m of ['opencode/a-free', 'opencode/big-pickle', 'openrouter/z-ai/glm-5.3:free', 'nvidia/x/y', 'ifm/k2']) assert.ok(isFree(m), m);
  for (const m of ['openrouter/z-ai/glm-5.3', 'openrouter/free-ish', 'opencode/gpt-6', 'anthropic/claude', 'constructor/x', '', undefined]) assert.ok(!isFree(m), String(m));
});
test('what an error says about the model', () => {
  for (const [s, r] of [['Free usage limit reached. Free models work in OpenCode', 'limit'], ['Rate limit exceeded: free-models-per-day', 'limit'], ['Rate limit exceeded: free-models-per-min', 'busy'], ['HTTP 429: {"title":"Too Many Requests"}', 'busy'],
    ["Function 'x': Not found for account 'y'", 'gone'], ['Provider returned error', 'error'], ['the model is on fire', null], ['', null]]) assert.equal(reason(s), r, s);
});
test('failures weigh more than speed, and a model that passed nothing or was never measured is left out', () => {
  const s = setup([['opencode/a-free', 6, 6, 40], ['nvidia/good', 3, 6, 10], ['nvidia/hangs', 0, 6, 5], ['openrouter/paid', 6, 6, 1]]);
  try { const { router: r } = s; assert.equal(r.pick(ALL), 'opencode/a-free'); assert.equal(r.pick(ALL, null, new Set(['opencode/a-free'])), 'nvidia/good'); assert.equal(r.pick(ALL, null, new Set(['opencode/a-free', 'nvidia/good'])), null);
    s.router.table(ALL); writeFileSync(s.bench, ['nvidia/good', ...Array(6).fill('opencode/a-free')].map((name) => JSON.stringify({ name, ok: true, ms: 30_000 })).join('\n')); assert.equal(r.pick(ALL), 'opencode/a-free', 'one lucky try does not lead');
    assert.equal(r.pick(['ifm/new'], 'ifm/new'), 'ifm/new', "the person's own choice is tried also when it wasn't measured"); } finally { s.done(); }
});
test('a limit rests every model of that provider, until it is over, and is remembered', () => {
  let t = NOON; const s = setup([['opencode/a-free', 6, 6, 10], ['opencode/b-free', 6, 6, 11], ['nvidia/good', 5, 6, 40]], () => t);
  try { s.router.failed('opencode/a-free', 'limit'); assert.equal(createRouter({ ...s, now: () => t }).pick(ALL), 'nvidia/good'); t += 61 * MIN; assert.equal(s.router.pick(ALL), 'opencode/a-free'); } finally { s.done(); }
});
test("OpenRouter's limit lasts until midnight UTC; a model's own failures rest it longer each time, until it works", () => {
  let t = NOON; const s = setup([['openrouter/x:free', 6, 6, 10], ['nvidia/good', 6, 6, 10]], () => t), until = (id) => s.router.table([id])[0].until - t;
  try { s.router.failed('openrouter/x:free', 'limit'); assert.equal(until('openrouter/x:free'), 720 * MIN);
    s.router.failed('nvidia/good', 'slow'); assert.equal(until('nvidia/good'), 15 * MIN); s.router.failed('nvidia/good', 'slow'); assert.equal(until('nvidia/good'), 30 * MIN); assert.match(s.router.none(['nvidia/good']), /first one back is good/);
    s.router.worked('nvidia/good'); assert.equal(until('nvidia/good'), -t); } finally { s.done(); }
});

async function live(rows, model, body, o = {}) {
  const s = setup(rows), got = [], file = join(s.dir, 'heard.log'), until = async (f) => { const t = Date.now(); for (;;) { const v = f(); if (v) return v; if (Date.now() - t > 5000) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 5)); } };
  const h = createAcp({ cwd: s.dir, command: process.execPath, args: [fileURLToPath(new URL('../dev/fake-acp.mjs', import.meta.url))], env: { ...process.env, FAKE_LOG: file, FAKE_MODE: 'models', FAKE_MODEL: model }, graceMs: 100, startMs: 5000, firstMs: 150, silentMs: 150, route: s.router, onMessage: (m) => got.push(m), ...o });
  const heard = (method) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.method === method).map((m) => m.params);
  try { await until(() => h.up); await body({ h, s, got, heard, until, reply: () => until(() => got.find((m) => m.type === 'reply')) }); } finally { await h.close(); s.done(); }
}
const said = (p) => p.prompt.map((x) => x.text);
test('at the limit it goes on by itself with the next provider, in the same session, and says so', () => live([['opencode/a-free', 6, 6, 10], ['opencode/b-free', 6, 6, 11], ['nvidia/good', 6, 6, 40]], 'opencode/a-free', async ({ h, got, heard, reply }) => {
  h.say('hello you'); assert.deepEqual(await reply(), { type: 'reply', text: 'Hello ✓' }); assert.equal(h.model, 'nvidia/good');
  assert.deepEqual(heard('session/prompt').map(said), [['hello you'], ['hello you']]); assert.ok(got.some((m) => m.type === 'progress' && m.text === 'a-free reached its free limit. Going on with good.'));
}));
test('a model that never answers is cancelled and passed over', () => live([['nvidia/hangs', 6, 6, 10], ['nvidia/good', 6, 6, 40]], 'opencode/a-free', async ({ h, heard, reply }) => {
  h.say('hello'); assert.equal((await reply()).text, 'Hello ✓'); assert.equal(heard('session/cancel').length, 1);
}));
test('after a step the next model is told not to do it again', () => live([['ifm/partway', 6, 6, 10], ['nvidia/good', 6, 6, 40]], 'opencode/a-free', async ({ h, heard, reply }) => {
  h.say('hello'); await reply(); const [first, second] = heard('session/prompt').map(said); assert.deepEqual(first, ['hello']); assert.match(second[0], /Never repeat a step that sends/); assert.equal(second[1], 'hello');
}));
test('with nothing left it fails, once, and says when to come back', () => live([['opencode/a-free', 6, 6, 10]], 'opencode/a-free', async ({ h, got, reply }) => {
  h.say('hello'); const r = await reply(); assert.equal(r.failed, true); assert.match(r.text, /a-free reached its free limit\. No free model can answer now/); assert.equal(got.filter((m) => m.type === 'reply').length, 1);
}));
test('Stop while it hangs is Stop, and no other model is started', () => live([['nvidia/hangs', 6, 6, 10], ['nvidia/good', 6, 6, 40]], 'opencode/a-free', async ({ h, heard, until, reply }) => {
  h.say('hello'); await until(() => heard('session/prompt').length); h.send({ type: 'stop' }); assert.match((await reply()).text, /^Stopped/); await new Promise((r) => setTimeout(r, 250)); assert.equal(heard('session/prompt').length, 1);
}));
test("a model the person pays for is theirs: nothing is routed", () => live([['nvidia/good', 6, 6, 1]], 'openrouter/paid', async ({ h, heard, reply }) => {
  h.say('hello'); await reply(); assert.equal(h.model, 'openrouter/paid'); assert.equal(heard('session/set_config_option').length, 0);
}));
test('the record says which model did each step, and when it changed', async () => {
  const s = setup([['ifm/partway', 6, 6, 10], ['nvidia/good', 6, 6, 40]]), kept = [], log = createLog({ env: { XDG_STATE_HOME: s.dir }, home: s.dir });
  const brain = createBrain({ hands: { connect: async () => { throw new Error('none'); }, listen() {}, answer() {} }, route: s.router, record: (e) => { kept.push(e); assert.ok(log.add(e)); },
    make: (_, o) => createAcp({ ...o, command: process.execPath, args: [fileURLToPath(new URL('../dev/fake-acp.mjs', import.meta.url))], env: { ...process.env, FAKE_LOG: join(s.dir, 'heard.log'), FAKE_MODE: 'models' }, graceMs: 100 }) });
  try {
    const r = await brain.turn({ use: 'opencode', folder: s.dir, text: 'hello', send() {} }); assert.deepEqual(r, { text: 'Hello ✓', model: 'nvidia/good' }); assert.equal(brain.model, 'nvidia/good');
    assert.deepEqual(log.recent(9, { all: true }).map((e) => [e.kind, e.model, e.from, e.models]), [[undefined, 'ifm/partway', undefined, undefined], ['switch', 'nvidia/good', 'ifm/partway', undefined], ['turn', 'nvidia/good', undefined, 'ifm/partway, nvidia/good']]);
  } finally { await brain.close(); s.done(); }
});
test("an 'auto' run counts for its model, unless two shared the task", () => {
  const s = setup([]); try { writeFileSync(s.bench, [{ models: ['nvidia/good'] }, { models: ['nvidia/good', 'ifm/partway'] }].map((o) => JSON.stringify({ name: 'auto', ok: true, ms: 1000, ...o })).join('\n'));
    assert.deepEqual(s.router.table(ALL).filter((r) => r.n).map((r) => [r.id, r.n]), [['nvidia/good', 1]]); } finally { s.done(); }
});
