// The check before acting (riskOf + runAgent's confirm), the highlight target, and the
// provider fallback. No network, no model: the LLM and the bridge are scripted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riskOf, wantsPreview, runAgent, makeLLM } from '../agent.mjs';
import { askUser, state } from '../server.mjs';

test('riskOf: buttons that send, post, buy or delete need a yes', () => {
  assert.equal(riskOf('browser', { action: 'click', id: 3 }, { label: 'Send' }), 'send or post something');
  assert.equal(riskOf('browser', { action: 'click', id: 3 }, { label: 'Post reply' }), 'send or post something');
  assert.equal(riskOf('browser', { action: 'click', id: 3 }, { label: 'Place order' }), 'buy something');
  assert.equal(riskOf('browser', { action: 'click', id: 3 }, { label: 'Buy now' }), 'buy something');
  assert.equal(riskOf('desktop', { action: 'press', id: 2 }, { label: 'Delete' }), 'delete something');
  assert.equal(riskOf('desktop', { action: 'press', id: 2 }, { label: 'Move to Trash' }), 'delete something');
});

test('riskOf: ordinary clicks, plurals and long titles pass', () => {
  for (const label of ['Play', 'Comments', 'Posts', 'Next video', 'Subscribe', 'Share',
    'Delete This Song (Official Music Video) by Some Artist feat. Other', ''])
    assert.equal(riskOf('browser', { action: 'click', id: 1 }, { label }), null, label);
  assert.equal(riskOf('browser', { action: 'open', url: 'shop.example/checkout' }, {}), null);
});

test('riskOf: password fields, message boxes, chat apps and scripts', () => {
  assert.equal(riskOf('browser', { action: 'type', id: 4, text: 'x' }, { password: true }), 'type into a password field');
  assert.equal(riskOf('desktop', { action: 'type', text: 'x' }, { password: true }), 'type into a password field');
  // Enter in a message box sends it; in a search box it searches.
  assert.equal(riskOf('browser', { action: 'type', id: 4, text: 'hi', submit: true }, { editable: true }), 'send what was typed');
  assert.equal(riskOf('browser', { action: 'type', id: 4, text: 'lofi', submit: true }, { editable: true, searchy: true }), null);
  assert.equal(riskOf('browser', { action: 'type', id: 4, text: 'hi' }, { editable: true }), null);
  assert.equal(riskOf('browser', { action: 'press', key: 'Enter' }, { editable: true }), 'send what was typed');
  assert.equal(riskOf('desktop', { action: 'type', text: 'hi', enter: true }, { window: 'org.telegram.desktop' }), 'send a message');
  assert.equal(riskOf('desktop', { action: 'key', key: 'Return' }, { window: 'discord' }), 'send a message');
  assert.equal(riskOf('desktop', { action: 'type', text: 'hi', enter: true }, { window: 'org.gnome.TextEditor' }), null);
  assert.equal(riskOf('browser', { action: 'eval', js: 'document.querySelector("form").submit()' }, {}), 'run a script that clicks or submits on the page');
  assert.equal(riskOf('browser', { action: 'eval', js: 'document.title' }, {}), null);
});

test('wantsPreview: only actions with a target', () => {
  assert.ok(wantsPreview('browser', { action: 'click' }));
  assert.ok(wantsPreview('desktop', { action: 'press' }));
  assert.ok(!wantsPreview('browser', { action: 'open' }));
  assert.ok(!wantsPreview('media', { action: 'play' }));
});

// ---------------------------------------------------------------- runAgent with scripted parts
const call = (name, args) => ({ tool_calls: [{ id: `c${Math.random()}`, function: { name, arguments: JSON.stringify(args) } }] });
function scripted(...replies) { let i = 0; return async () => replies[Math.min(i++, replies.length - 1)]; }
function fakeBridge(preview = {}) {
  const calls = [];
  return {
    calls,
    async call(tool, args) {
      calls.push({ tool, args });
      if (tool === 'context') return { ok: true, result: 'Windows: chromium' };
      if (tool === 'preview') return { ok: true, result: JSON.stringify(preview) };
      if (tool === 'browser') return { ok: true, result: 'Clicked [7].\nTab: "Inbox"\nElements:\n[7] button "Send"' };
      return { ok: true, result: 'ok' };
    },
  };
}
const run = (o) => runAgent({ goal: 'reply hi to Ann', signal: new AbortController().signal, onStep: () => {}, pause: async () => {}, ...o });
const acted = (b) => b.calls.some((c) => c.tool === 'browser');

test('runAgent: a risky click waits for a yes; no means the task stops and nothing is clicked', async () => {
  const bridge = fakeBridge({ label: 'Send', rect: { x: 10, y: 20, w: 60, h: 30, monitor: 'DP-1' } });
  const asked = [];
  const out = await run({ bridge, llm: scripted(call('browser', { action: 'click', id: 7 })), confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(out.status, 'stopped');
  assert.match(out.error, /send or post something/);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].reason, 'send or post something');
  assert.deepEqual(asked[0].target, { x: 10, y: 20, w: 60, h: 30, monitor: 'DP-1' });
  assert.ok(!acted(bridge), 'the click must not happen');
});

test('runAgent: with a yes the action runs', async () => {
  const bridge = fakeBridge({ label: 'Send' });
  const out = await run({ bridge, llm: scripted(call('browser', { action: 'click', id: 7 }), call('done', { summary: 'Sent.' })), confirm: async () => true });
  assert.equal(out.status, 'done');
  assert.ok(acted(bridge));
});

test('runAgent: without a way to ask, a risky action is refused', async () => {
  const bridge = fakeBridge({ password: true });
  const out = await run({ bridge, llm: scripted(call('browser', { action: 'type', id: 2, text: 'hunter2' })) });
  assert.equal(out.status, 'stopped');
  assert.ok(!acted(bridge));
});

test('runAgent: an ordinary click is not asked about, and its target reaches onStep for the highlight', async () => {
  const rect = { x: 1, y: 2, w: 30, h: 10, monitor: 'DP-1' };
  const bridge = fakeBridge({ label: 'Play', rect });
  const steps = []; let paused = 0;
  const out = await run({ bridge, llm: scripted(call('browser', { action: 'click', id: 7 }), call('done', { summary: 'ok' })),
    confirm: async () => { throw new Error('should not ask'); }, onStep: (s) => steps.push(s), pause: async () => { paused++; } });
  assert.equal(out.status, 'done');
  assert.deepEqual(steps.find((s) => s.running).target, rect);
  assert.equal(paused, 1, 'a beat to see the highlight');
});

test('runAgent: the label from the last page reading is used when the preview has none', async () => {
  const bridge = fakeBridge({});
  bridge.call = async (tool, args) => {
    bridge.calls.push({ tool, args });
    if (tool === 'preview') return { ok: false, result: 'ERROR: no cdp' };
    if (tool === 'browser' && args.action === 'look') return { ok: true, result: 'Elements:\n[5] button "Delete"' };
    return { ok: true, result: 'ok' };
  };
  const asked = [];
  await run({ bridge, llm: scripted(call('browser', { action: 'look' }), call('browser', { action: 'click', id: 5 })), confirm: async (q) => { asked.push(q); return false; } });
  assert.equal(asked[0]?.reason, 'delete something');
});

// ---------------------------------------------------------------- the server side of asking
test('askUser: the answer, a stop, or the time limit', async () => {
  const t = { steps: [] };
  let ctrl = new AbortController();
  let p = askUser(t, ctrl.signal, { label: 'Clicking “Send”', reason: 'send or post something' }, 5000, () => {});
  assert.equal(t.status, 'confirm');
  assert.deepEqual(t.confirm, { label: 'Clicking “Send”', reason: 'send or post something' });
  state.answer(true);
  assert.equal(await p, true);
  assert.equal(t.confirm, null);
  assert.equal(state.answer, null);

  p = askUser(t, ctrl.signal, { label: 'x', reason: 'y' }, 5000, () => {});
  ctrl.abort();
  assert.equal(await p, false);

  ctrl = new AbortController();
  assert.equal(await askUser(t, ctrl.signal, { label: 'x', reason: 'y' }, 10, () => {}), false);
});

// ---------------------------------------------------------------- provider fallback
test('makeLLM: a model OpenRouter no longer serves falls back to the other provider, and stays there', async () => {
  const hits = [];
  const fetchImpl = async (url) => {
    hits.push(url);
    if (url.startsWith('https://openrouter.ai')) return new Response(JSON.stringify({ error: { message: 'This model is unavailable for free.', code: 404 } }), { status: 404 });
    return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [] } }] }), { status: 200 });
  };
  const llm = makeLLM({ baseUrl: 'https://openrouter.ai/api/v1', model: 'test/gone-model:free', key: 'k',
    fallback: { baseUrl: 'https://fallback.example/v1', model: 'small', key: 'k2' }, fetchImpl });
  const signal = new AbortController().signal;
  await llm([{ role: 'user', content: 'hi' }], [], signal);
  assert.deepEqual(hits, ['https://openrouter.ai/api/v1/chat/completions', 'https://fallback.example/v1/chat/completions']);
  await llm([{ role: 'user', content: 'hi' }], [], signal);
  assert.equal(hits.length, 3);
  assert.equal(hits[2], 'https://fallback.example/v1/chat/completions');
});

test('makeLLM: without a fallback, a 402 is an error', async () => {
  const fetchImpl = async () => new Response('{"error":{"message":"needs credits"}}', { status: 402 });
  const llm = makeLLM({ baseUrl: 'https://openrouter.ai/api/v1', model: 'test/other', key: 'k', fetchImpl });
  await assert.rejects(llm([], [], new AbortController().signal), /HTTP 402/);
});

// ---------------------------------------------------------------- perceive: text | clip
import { perceiveMode, videoRefused } from '../agent.mjs';

test('perceiveMode: text unless clip is asked for and everything it needs is there', () => {
  assert.equal(perceiveMode(undefined).mode, 'text');
  assert.equal(perceiveMode('text', { modelTakesVideo: true, canRecord: true }).mode, 'text');
  assert.deepEqual(perceiveMode('clip', { modelTakesVideo: false, canRecord: true }), { mode: 'text', why: 'the agent model does not take video' });
  assert.deepEqual(perceiveMode('clip', { modelTakesVideo: true, canRecord: false }), { mode: 'text', why: 'clip recording is not available' });
  assert.deepEqual(perceiveMode('CLIP', { modelTakesVideo: true, canRecord: true }), { mode: 'clip', why: null });
});

test('videoRefused: what counts as the provider refusing a clip', () => {
  assert.ok(videoRefused(new Error('model HTTP 402: requires at least $1.00 in balance for video')));
  assert.ok(videoRefused(new Error('model HTTP 400: unsupported content type video_url')));
  assert.ok(!videoRefused(new Error('The model is rate-limited right now')));
});

test('runAgent clip mode: clips go to the model; a refused clip drops the run to text and the task goes on', async () => {
  const bridge = fakeBridge({});
  bridge.call = async (tool, args) => {
    bridge.calls.push({ tool, args });
    if (tool === 'browser') return { ok: true, result: 'Tab: "Results"', video: 'AAAA' };
    return { ok: true, result: '{}' };
  };
  const seen = [];
  let refused = 0;
  const llm = async (messages) => {
    const hasClip = messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === 'video_url'));
    seen.push(hasClip);
    if (hasClip) { refused++; throw new Error('model HTTP 402: requires at least $1.00 in balance for video'); }
    return seen.length === 1 ? call('browser', { action: 'open', url: 'example.com' }) : call('done', { summary: 'Opened.' });
  };
  const steps = [];
  const out = await run({ bridge, llm, perceive: { mode: 'clip' }, onStep: (s) => steps.push(s) });
  assert.equal(out.status, 'done');
  assert.equal(refused, 1, 'one refusal, then no more clips');
  assert.deepEqual(seen, [false, true, false]);
  assert.ok(steps.some((s) => s.tool === 'perceive'));
});

test('runAgent text mode: a clip from the bridge is never sent', async () => {
  const bridge = fakeBridge({});
  bridge.call = async (tool) => (tool === 'browser' ? { ok: true, result: 'Tab', video: 'AAAA' } : { ok: true, result: '{}' });
  const sent = [];
  const out = await run({ bridge, llm: async (m) => { sent.push(JSON.stringify(m)); return sent.length === 1 ? call('browser', { action: 'open', url: 'x.com' }) : call('done', { summary: 'ok' }); } });
  assert.equal(out.status, 'done');
  assert.ok(!sent.some((m) => m.includes('video_url')));
});
