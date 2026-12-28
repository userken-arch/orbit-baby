// A harness behind the server's one route: the words go in, steps and the answer come out, and one thing runs at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { askHarness } from '../dev/reference/server.mjs';

const run = (brain, o = {}) => { const got = []; return askHarness({ use: 'claude', folder: '/w', text: 'hi', send: (e) => got.push(e), signal: new AbortController().signal, ...o }, () => brain).then(() => got); };
test('a turn comes back like a task', async () => {
  const seen = []; const brain = { turn: async (t) => { seen.push([t.text, t.fresh]); t.send({ type: 'step', label: 'Reading' }); return { text: 'Hello.' }; } };
  assert.deepEqual((await run(brain)).map((e) => e.type), ['handoff', 'step', 'delta', 'done']);
  assert.match((await run(brain, { text: '', fresh: true }))[0].text, /new conversation with Claude Code/); await run(brain); await run(brain);
  assert.deepEqual(seen, [['hi', false], ['hi', true], ['hi', false]]);
  assert.deepEqual((await run({ turn: async () => ({ undone: 'Stopped.' }) })).at(-1), { type: 'undone', message: 'Stopped.' });
});
test('the next one waits until the one before has let go', async () => {
  const order = []; let free; const slow = { turn: () => new Promise((ok) => { order.push('a'); free = () => { order.push('a over'); ok({ text: '' }); }; }) }, b = { turn: async () => { order.push('b'); return { text: '' }; } };
  const one = run(slow), two = run(b); await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(order, ['a']); free(); await one; await two; assert.deepEqual(order, ['a', 'a over', 'b']);
});
test('the secret comes on the input, so it is not in the environment that others can read', { skip: process.platform !== 'linux' }, async () => {
  const s = spawn(process.execPath, [fileURLToPath(new URL('../dev/reference/server.mjs', import.meta.url))], { env: { ...process.env, ORBIT_BABY_INSIDE: '1', ORBIT_BABY_PORT: '0' }, stdio: ['pipe', 'pipe', 'inherit'] }); s.stdin.write('open-sesame\n');
  const port = await new Promise((ok) => s.stdout.on('data', (d) => { const m = /127\.0\.0\.1:(\d+)/.exec(d); if (m) ok(m[1]); })), get = (t) => fetch(`http://127.0.0.1:${port}/api/health`, { headers: t ? { 'x-orbit-token': t } : {} }).then((r) => r.status);
  assert.deepEqual([await get('open-sesame'), await get('x'), await get()], [200, 403, 403]); assert.ok(!readFileSync(`/proc/${s.pid}/environ`, 'utf8').includes('open-sesame')); assert.ok(!readFileSync(`/proc/${s.pid}/cmdline`, 'utf8').includes('open-sesame'));
  const gone = new Promise((ok) => s.on('exit', ok)); s.stdin.end(); assert.equal(await gone, 0);
});
