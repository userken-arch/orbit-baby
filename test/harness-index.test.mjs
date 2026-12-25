// Choosing a harness, a turn with it, and Orbit's hands behind the bridge. The harness is scripted; the bridge is the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { choose, chosen, createBrain, installed, onPath } from '../harness/index.mjs';

const nap = (ms = 10) => new Promise((r) => setTimeout(r, ms));
function fakeHands() {
  const f = { calls: [], tell: null, answers: [], connect: async () => ({ tools: [{ name: 'click', inputSchema: {} }], instructions: 'RULES' }), listen(x) { f.tell = x; }, answer(id, a) { f.answers.push([id, a]); return true; },
    call: (name, args, { signal }) => { f.calls.push([name, args]); return args.hang ? new Promise((_, no) => signal.addEventListener('abort', () => { f.aborted = true; no(new Error('aborted')); })) : Promise.resolve({ ok: true, outcome: null, text: 'clicked', images: [{ data: 'AA', mimeType: 'image/png' }] }); } };
  return f;
}
function setup(opts = {}) {
  const hands = opts.hands || fakeHands(), made = [], events = [];
  const make = (use, o) => { const f = { use, o, said: [], sent: [], up: false, id: null, closed: false, say(t) { f.said.push(t); f.onSay?.(t); return true; }, send(m) { f.sent.push(m); if (m.type === 'stop' && !f.deaf) setTimeout(() => o.onMessage({ type: 'reply', text: 'Stopped.' })); return true; }, close() { f.closed = true; f.up = false; } };
    made.push(f); setTimeout(() => { if (opts.wrong) { o.onChange(false); o.onMessage({ type: 'status', text: opts.wrong }); } else { f.up = true; f.id = `s${made.length}`; o.onChange(true); } }); return f; };
  const brain = createBrain({ hands, make, stopMs: 40, ...opts.brain });
  return { hands, made, events, brain, go: (text, more = {}) => brain.turn({ use: 'claude', folder: '/w', text, send: (e) => events.push(e), ...more }) };
}

test('a session is kept from turn to turn, and a new one is made for another folder, a fresh start, or one that died', async () => {
  const s = setup(); const turn = async (t, m) => { const p = s.go(t, m); await nap(20); s.made.at(-1).o.onMessage({ type: 'reply', text: `re ${t}` }); return p; };
  assert.deepEqual(await turn('a'), { text: 're a' }); await turn('b'); assert.equal(s.made.length, 1); assert.deepEqual(s.made[0].said, ['a', 'b']);
  s.made[0].up = false; await turn('c'); assert.equal(s.made.length, 2); assert.equal(s.made[1].o.resume, 's1');
  await turn('d', { fresh: true }); assert.equal(s.made.length, 3); assert.equal(s.made[2].o.resume, undefined); await turn('e', { folder: '/x' }); assert.equal(s.made[3].o.cwd, '/x'); assert.ok(s.made.slice(0, 3).every((m) => m.closed)); await s.brain.close();
});
test('questions of the harness and of fastagent come one at a time, and each answer goes to who asked', async () => {
  const s = setup(); const p = s.go('x'); await nap(20); const h = s.made[0], asks = () => s.events.filter((e) => e.type === 'question').map((e) => e.question?.id ?? null);
  h.o.onMessage({ type: 'ask', id: '1', text: 'run?' }); s.hands.tell({ id: '1', text: 'send?' }); assert.deepEqual(asks(), ['brain:1']);
  assert.equal(s.brain.answer('hands:1', true), false); assert.equal(s.brain.answer('brain:1', 'yes'), false); assert.equal(s.brain.answer('brain:1', true), true);
  assert.deepEqual(h.sent, [{ type: 'answer', id: '1', allow: true }]); assert.deepEqual(asks(), ['brain:1', 'hands:1']);
  s.brain.answer('hands:1', false); assert.deepEqual(s.hands.answers, [['1', false]]); assert.equal(asks().at(-1), null); assert.equal(s.brain.answer('hands:1', true), false);
  h.o.onMessage({ type: 'reply', text: 'ok' }); await p; await s.brain.close();
});
test("fastagent's question told twice is not answered no", async () => {
  const s = setup(); const p = s.go('x'); await nap(20); s.hands.tell({ id: '7', text: 'send?' }); s.hands.tell({ id: '7', text: 'send?' }); assert.deepEqual(s.hands.answers, []);
  assert.equal(s.brain.answer('hands:7', true), true); assert.deepEqual(s.hands.answers, [['7', true]]); s.made[0].o.onMessage({ type: 'reply', text: 'ok' }); await p; await s.brain.close();
});
test('Stop: an open question is a no, and a harness that does not hear it is closed', async () => {
  const s = setup(), c = new AbortController(); const p = s.go('x', { signal: c.signal }); await nap(20); s.made[0].deaf = true; s.made[0].o.onMessage({ type: 'ask', id: '1', text: 'run?' }); c.abort();
  assert.deepEqual(await p, { undone: 'Stopped.' }); assert.deepEqual(s.made[0].sent, [{ type: 'answer', id: '1', allow: false }, { type: 'stop' }]); assert.equal(s.made[0].closed, true); await s.brain.close();
});
test('Stop while it is still starting: over at once, closed, and the next one starts afresh', async () => {
  const s = setup(), c = new AbortController(), made = []; let slow = true; const brain = createBrain({ hands: s.hands, make: (use, o) => { const f = { up: false, id: null, say: () => { setTimeout(() => o.onMessage({ type: 'reply', text: 'ok' })); return true; }, send: () => false, close() { f.closed = true; } }; made.push(f); if (!slow) setTimeout(() => { f.up = true; o.onChange(true); }); return f; } });
  const go = (signal) => brain.turn({ use: 'claude', folder: '/w', text: 'x', send() {}, signal }), p = go(c.signal); await nap(20); c.abort(); assert.deepEqual(await p, { undone: 'Stopped.' }); assert.equal(made[0].closed, true);
  slow = false; assert.deepEqual(await go(), { text: 'ok' }); await brain.close();
});
test('a call that waits for fastagent when Stop comes is not made, and an old session has no way in', async () => {
  const hands = fakeHands(), s = setup({ hands }), c = new AbortController(), p = s.go('x', { signal: c.signal }); await nap(20); const { args } = s.made[0].o.hands, line = net.createConnection(args[1]); await nap(10);
  let ready; const real = hands.connect; hands.connect = () => new Promise((ok) => { ready = () => ok(real()); }); let got = ''; line.on('data', (d) => { got += d; });
  line.write('{"id":1,"method":"tools/call","params":{"name":"click","arguments":{}}}\n'); await nap(20); c.abort(); ready(); await p; await nap(20); assert.equal(hands.calls.length, 0); assert.match(got, /Stopped/);
  hands.connect = real; const closed = new Promise((ok) => line.on('close', ok)), next = s.go('y', { use: 'codex' }); await closed; await nap(20); assert.notEqual(s.made[1].o.hands.args[1], args[1]); s.made[1].o.onMessage({ type: 'reply', text: 'ok' }); await next;
  await s.brain.leave(); assert.equal(s.made[1].closed, true);
});
test('a harness that cannot start, or dies, says why', async () => {
  const s = setup({ wrong: "Codex isn't signed in." }); assert.deepEqual(await s.go('x'), { undone: "Codex isn't signed in." }); await s.brain.close();
  const d = setup(); const p = d.go('x'); await nap(20); d.made[0].up = false; d.made[0].o.onChange(false); assert.match((await p).undone, /stopped working/); await d.brain.close();
});
test('without fastagent it still answers', async () => {
  const s = setup({ hands: { ...fakeHands(), connect: async () => { throw new Error('none'); } } }); const p = s.go('x'); await nap(20); assert.equal(s.made[0].o.hands, null); s.made[0].o.onMessage({ type: 'reply', text: 'ok' }); assert.equal((await p).text, 'ok'); await s.brain.close();
});
test("the bridge: Orbit's tools, only while a turn runs, and Stop reaches a call", async () => {
  const s = setup(), c = new AbortController(); const p = s.go('x', { signal: c.signal }); await nap(20); const { command, args } = s.made[0].o.hands;
  const m = spawn(command, args), got = new Map(); let buf = '', n = 0; m.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); got.get(r.id)?.(r); } });
  const ask = (method, params) => new Promise((ok) => { const id = ++n; got.set(id, ok); m.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  assert.equal((await ask('initialize', { protocolVersion: '2025-06-18' })).result.instructions, 'RULES'); assert.equal((await ask('tools/list')).result.tools.length, 1);
  assert.equal(s.made[0].o.hands.asks, true); assert.deepEqual((await ask('tools/call', { name: 'click', arguments: { target: 1 } })).result, { content: [{ type: 'text', text: 'clicked' }, { type: 'image', data: 'AA', mimeType: 'image/png' }] });
  assert.equal((await ask('tools/call', { name: 'reply', arguments: {} })).result.isError, true); assert.ok((await ask('nope')).error);
  const slow = ask('tools/call', { name: 'click', arguments: { hang: true } }); await nap(30); c.abort(); assert.equal((await slow).result.structuredContent.outcome, 'cancelled'); assert.equal(s.hands.aborted, true); await p;
  assert.match((await ask('tools/call', { name: 'click', arguments: {} })).result.content[0].text, /stopped this/); assert.equal(s.hands.calls.length, 2);
  const gone = new Promise((r) => m.on('exit', r)); m.stdin.end(); await gone; await s.brain.close();
});
test('the choice is kept, for a harness that is there and a folder that is', () => {
  const home = mkdtempSync(join(tmpdir(), 'orbit-brain-')), bin = join(home, 'bin'), env = { PATH: `${bin}:.:relative` }, o = { env, home }; mkdirSync(bin); mkdirSync(join(home, 'app'));
  assert.equal(chosen(o), null); assert.throws(() => choose({ use: 'codex', folder: '~/app' }, o), /isn't installed/); writeFileSync(join(bin, 'codex'), '#!/bin/sh\n'); chmodSync(join(bin, 'codex'), 0o755);
  assert.deepEqual(installed(o), [{ id: 'codex', name: 'Codex' }]); assert.equal(onPath('codex', o), join(bin, 'codex'));
  for (const [folder, why] of [['', /Which folder/], ['app', /whole path/], ['~/none', /no folder/]]) assert.throws(() => choose({ use: 'codex', folder }, o), why); assert.throws(() => choose({ use: 'constructor', folder: '~' }, o), /doesn't know/);
  choose({ use: 'codex', folder: '~/app' }, o); assert.deepEqual(chosen(o), { use: 'codex', folder: join(home, 'app') }); const f = join(home, '.config/orbit-baby/brain.json'); assert.equal(statSync(f).mode & 0o777, 0o600); assert.match(readFileSync(f, 'utf8'), /codex/);
  choose({ use: 'key' }, o); assert.equal(chosen(o), null);
});
test('Stop while the old session is still closing: over at once, and nothing new is started', async () => {
  const s = setup(); const p = s.go('a'); await nap(20); s.made[0].o.onMessage({ type: 'reply', text: 'ok' }); await p;
  s.made[0].close = () => nap(60);
  const c = new AbortController(), next = s.go('b', { use: 'codex', signal: c.signal }); await nap(10); c.abort();
  assert.deepEqual(await Promise.race([next, nap(400).then(() => 'still waiting')]), { undone: 'Stopped.' }); assert.equal(s.made.length, 1); await s.brain.close();
});

test('Stop while hands.connect() hangs settles at once; late connect starts nothing; next turn works', async () => {
  let free, n = 0, made = 0;
  const hands = { ...fakeHands(), connect() { n++; if (n === 1) return new Promise((r) => { free = r; }); return Promise.resolve({ tools: [], instructions: '' }); } };
  const brain = createBrain({ hands, make: (use, o) => { made++; const a = { up: false, id: 's1', say() { setTimeout(() => o.onMessage({ type: 'reply', text: 'ok' })); return true; }, send() { return true; }, close() { a.up = false; } }; setTimeout(() => { a.up = true; o.onChange(true); }, 0); return a; } });
  const c = new AbortController(), p = brain.turn({ use: 'claude', folder: '/w', text: 'x', send() {}, signal: c.signal });
  await nap(20); c.abort();
  assert.deepEqual(await Promise.race([p, nap(200).then(() => 'hung')]), { undone: 'Stopped.' });
  assert.equal(made, 0);
  free({ tools: [], instructions: '' }); await nap(40);
  assert.equal(made, 0);
  assert.deepEqual(await brain.turn({ use: 'claude', folder: '/w', text: 'y', send() {} }), { text: 'ok' });
  await brain.close();
});

test('a close() that hangs does not block the next turn', async () => {
  let makeN = 0;
  const brain = createBrain({ hands: fakeHands(), stopMs: 30, make: (use, o) => { makeN++; const n = makeN; const a = { up: false, id: 's'+n, say() { setTimeout(() => o.onMessage({ type: 'reply', text: 'ok' })); return true; }, send() { return true; }, close() { if (n === 1) return new Promise(() => {}); a.up = false; } }; setTimeout(() => { a.up = true; o.onChange(true); }, 0); return a; } });
  assert.deepEqual(await brain.turn({ use: 'claude', folder: '/w', text: 'a', send() {} }), { text: 'ok' });
  const r2 = await Promise.race([brain.turn({ use: 'claude', folder: '/x', text: 'b', send() {} }), nap(400).then(() => 'hung')]);
  assert.deepEqual(r2, { text: 'ok' });
  await brain.close();
});

test('a reply before anything was said is not taken for the answer', async () => {
  const brain = createBrain({ hands: fakeHands(), startMs: 500, make: (use, o) => {
    const a = { up: false, id: 's1', say() { setTimeout(() => o.onMessage({ type: 'reply', text: 'real' }), 10); return true; }, send() { return true; }, close() { a.up = false; } };
    setTimeout(() => { o.onMessage({ type: 'reply', text: 'early' }); a.up = true; o.onChange(true); }, 10);
    return a;
  } });
  const r = await Promise.race([brain.turn({ use: 'claude', folder: '/w', text: 'hi', send() {} }), nap(600).then(() => 'hung')]);
  assert.deepEqual(r, { text: 'real' });
  await brain.close();
});

test('an ask emitted synchronously after reply is denied', async () => {
  let agent; const brain = createBrain({ hands: fakeHands(), make: (use, o) => {
    agent = { up: false, id: 's1', sent: [], say() { o.onMessage({ type: 'reply', text: 'done' }); o.onMessage({ type: 'ask', id: 'q1', text: 'May I?' }); return true; }, send(m) { agent.sent.push(m); return true; }, close() { agent.up = false; } };
    setTimeout(() => { agent.up = true; o.onChange(true); }, 0); return agent;
  } });
  const r = await brain.turn({ use: 'claude', folder: '/w', text: 'hi', send() {} });
  assert.deepEqual(r, { text: 'done' });
  assert.deepEqual(agent.sent, [{ type: 'answer', id: 'q1', allow: false }]);
  await brain.close();
});

test('Stop does not wait for a close that hangs, on a switch or while starting', async () => {
  let n = 0;
  const brain = createBrain({ hands: fakeHands(), stopMs: 5000, make: (use, o) => { const mine = ++n; const a = { up: false, id: 's' + n, say() { setTimeout(() => o.onMessage({ type: 'reply', text: 'ok' })); return true; }, send() { return true; }, close: () => new Promise(() => {}) }; if (mine === 1) setTimeout(() => { a.up = true; o.onChange(true); }, 0); return a; } });
  await brain.turn({ use: 'claude', folder: '/w', text: 'a', send() {} });
  for (const folder of ['/x', '/y']) {       // /x: stopped while the old one closes; /y: stopped while the new one starts
    const c = new AbortController(), p = brain.turn({ use: 'claude', folder, text: 'b', send() {}, signal: c.signal }); await nap(30); c.abort();
    assert.deepEqual(await Promise.race([p, nap(500).then(() => 'hung')]), { undone: 'Stopped.' });
  }
});
