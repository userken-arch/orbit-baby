// The loop with scripted parts: no model, no fastagent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, describeCall, personSaidNo, mediaFromLook, controlOf } from '../dev/reference/agent.mjs';

const DENIED = `The person did not allow it (clicking "Send": it would send or post something). Don't try another way; ask them what they want.`;
function parts(calls, tool = () => 'ok') {
  let i = 0; const ran = [], told = [], said = [], steps = [];
  const talk = { usage: {}, async next() { const c = calls[Math.min(i++, calls.length - 1)]; return c ? { calls: [{ id: `c${i}`, name: c[0], args: c[1] || {} }] } : { calls: [], text: 'hmm' }; },
    results: (l) => told.push(...l), say: (t) => said.push(t) };
  let opened = null;
  return { ran, told, said, steps, get opened() { return opened; },
    brain: { converse: (o) => { opened = o; return talk; } },
    hands: { connect: async () => ({ tools: ['look', 'click', 'open', 'type'].map((name) => ({ name, inputSchema: {} })), instructions: 'RULES' }),
      call: async (name, args) => { ran.push([name, args]); const r = tool(name, args); return typeof r === 'string' ? { ok: true, text: r, images: [] } : { images: [], ...r }; } } };
}
const run = (p, o = {}) => runAgent({ goal: 'reply hi to Ann', signal: new AbortController().signal, onStep: (s) => p.steps.push(s), ...p, brain: p.brain, hands: p.hands, ...o });

test('acts with the tools fastagent lists, and ends with done', async () => {
  const p = parts([['look'], ['click', { target: 3 }], ['done', { summary: 'Did it.' }]], (n) => (n === 'look' ? 'Inbox | https://m\n[3] button "Open mail"' : 'clicked [3]'));
  const out = await run(p);
  assert.equal(out.status, 'done'); assert.equal(out.summary, 'Did it.');
  assert.deepEqual(p.ran, [['look', {}], ['click', { target: 3 }], ['look', { max: 40 }]], 'the page a click led to comes back with it');
  assert.match(p.told[1].text, /^clicked \[3\]\nInbox/);
  assert.deepEqual(p.opened.tools.map((t) => t.name), ['look', 'click', 'open', 'type', 'done', 'give_up']);
  assert.match(p.opened.system, /RULES/);
  assert.ok(p.steps.some((s) => s.label === 'Clicking “Open mail”'));
  assert.equal(out.timing.length, 3);
});

test("the person's no ends the task in code: the model gets no further turn", async () => {
  const p = parts([['click', { target: 'Send' }], ['click', { target: 'Submit' }]], () => ({ ok: false, outcome: 'person_denied', text: DENIED }));
  const out = await run(p);
  assert.equal(out.status, 'stopped'); assert.match(out.error, /did not allow/);
  assert.equal(p.ran.length, 1); assert.equal(p.told.length, 0);
});

test('personSaidNo: goes by fastagent\'s code, not its wording', () => {
  for (const outcome of ['person_denied', 'person_stopped', 'person_paused', 'person_switched', 'no_answer', 'not_yours'])
    assert.ok(personSaidNo({ ok: false, outcome, text: 'anything' }), outcome);
  for (const r of [{ ok: false, outcome: null, text: DENIED }, { ok: false, outcome: 'cancelled', text: 'x' }, { ok: false, text: 'no control 9' }, null])
    assert.ok(!personSaidNo(r), JSON.stringify(r));
});

test('an ordinary failure goes back to the model as an error', async () => {
  const p = parts([['click', { target: 9 }], ['nonsense'], ['done', { summary: 'ok' }]], () => ({ ok: false, text: 'no control 9' }));
  assert.equal((await run(p)).status, 'done');
  assert.deepEqual(p.told.map((r) => r.isError), [true, true]);
  assert.match(p.told[1].text, /no tool called nonsense/);
});

test('stopping while a call is waiting ends the task as stopped', async () => {
  const c = new AbortController(), p = parts([['click', { target: 1 }]]);
  p.hands.call = (n, a, { signal }) => new Promise((_, no) => { signal.addEventListener('abort', () => no(new Error('aborted'))); setTimeout(() => c.abort(), 10); });
  assert.equal((await run(p, { signal: c.signal })).status, 'stopped');
});

test('time spent waiting for the person does not use up the time limit', async () => {
  let clock = 0; const p = parts([['click', { target: 1 }], ['done', { summary: 'ok' }]], () => { clock += 170_000; return 'ok'; });
  assert.equal((await run(p, { now: () => (clock += 5_000) })).status, 'done');
});

test('repeating a call is pointed out', async () => {
  const p = parts([['open', { url: 'a.com' }], ['open', { url: 'a.com' }], ['done', { summary: 'ok' }]]);
  await run(p); assert.match(p.told[1].text, /already made exactly this call/);
});

test('describeCall never shows what is typed', () => {
  assert.equal(describeCall('type', { target: 4, text: 'hunter2' }, new Map([[4, 'Password']])), 'Typing into “Password”');
  assert.equal(describeCall('type', { app: 'gedit', text: 'hunter2' }), 'Typing in gedit');
});

test('mediaFromLook reads the title and the media lines', () => {
  assert.deepEqual(mediaFromLook('Sauti Sol - Suzanna | https://y\nmedia: video playing at 12s\nmedia: audio paused at 0s\n[1] link "media: x"'),
    [{ title: 'Sauti Sol - Suzanna', paused: false, fullscreen: null }, { title: 'Sauti Sol - Suzanna', paused: true, fullscreen: null }]);
});

// As the real fastagent wrote them (0.6.0, 2026-12-24).
test('controlOf: labels with quotes in them, from the browser and from the desktop', () => {
  assert.deepEqual(controlOf(`[2] button "Say "hi" & 'bye'"`), [2, `Say "hi" & 'bye'`]);
  assert.deepEqual(controlOf('[4] button "Dismiss (in "Cookies on this site")" (below, scroll down)'), [4, 'Dismiss (in "Cookies on this site")']);
  assert.deepEqual(controlOf('[7] link "Home" (menu)'), [7, 'Home']);
  assert.deepEqual(controlOf(`[3] text 'Name' = 'Ann "A" Lee' focused`), [3, 'Name']);
  assert.deepEqual(controlOf(`[5] push button "Don't save"`), [5, "Don't save"]);
  assert.deepEqual(controlOf(`[6] check box 'Say "it\\'s"' checked`), [6, `Say "it's"`]);
  assert.equal(controlOf('text: [1] of 3'), null);
});
test('mediaFromLook: a title may have " | " in it', () => {
  assert.deepEqual(mediaFromLook('Willy Paul | Fanya | https://y.com/w\nmedia: video playing at 3s'), [{ title: 'Willy Paul | Fanya', paused: false, fullscreen: null }]);
});
test('a refused done hands the model the page it was judged by, with its numbers', async () => {
  const PAGE = 'Song | https://m\nmedia: video paused at 0s\n[1] button "Play"';
  const p = parts([['done', { summary: 'Playing.' }], ['click', { target: 1 }], ['give_up', { reason: 'x' }]], (n) => (n === 'look' ? PAGE : 'clicked [1]'));
  await run(p, { goal: 'play the song' });
  assert.match(p.told[0].text, /^NOT DONE: nothing is playing[^]*\[1\] button "Play"/);
  assert.ok(p.steps.some((s) => s.label === 'Clicking “Play”'));
});
