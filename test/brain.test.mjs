// One key, two wire formats. No network: fetch is scripted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickProvider, makeBrain } from '../dev/reference/brain.mjs';

const TOOLS = [{ name: 'look', description: 'd', inputSchema: { type: 'object' } }];
const signal = new AbortController().signal;
function scripted(...replies) {
  const sent = [];
  const fetchImpl = async (url, o) => { sent.push({ url, headers: o.headers, body: JSON.parse(o.body) }); const r = replies.shift(); return typeof r === 'function' ? r() : new Response(typeof r === 'string' ? r : JSON.stringify(r)); };
  return { sent, fetchImpl, sleep: async () => {} };
}
const brain = (kind, s, extra = {}) => makeBrain({ kind, name: kind === 'anthropic' ? 'anthropic' : 'groq', baseUrl: 'https://x', model: 'm', key: 'KEY', fetchImpl: s.fetchImpl, sleep: s.sleep, ...extra });

test('the key alone picks the provider; an unknown key needs a base URL', () => {
  assert.equal(pickProvider({}, 'sk-ant-abc').kind, 'anthropic');
  assert.equal(pickProvider({}, 'sk-or-abc').name, 'openrouter');
  assert.equal(pickProvider({}, 'gsk_abc').name, 'groq');
  assert.equal(pickProvider({ ORBIT_BABY_MODEL: 'other' }, 'gsk_abc').model, 'other');
  assert.equal(pickProvider({}, ''), null);
  assert.throws(() => pickProvider({}, 'zzz'), /ORBIT_BABY_BASE_URL/);
  assert.equal(pickProvider({ ORBIT_BABY_BASE_URL: 'http://localhost:1/v1/', ORBIT_BABY_MODEL: 'q' }, 'zzz').baseUrl, 'http://localhost:1/v1');
});

test('Claude: native tool use, history only ever appended to, thinking sent back untouched', async () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
  const use = (id) => ({ stop_reason: 'tool_use', content: [thinking, { type: 'tool_use', id, name: 'look', input: { max: 1 } }], usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 10 } });
  const s = scripted(use('a'), use('b'), use('c'));
  const talk = brain('anthropic', s).converse({ system: 'S', tools: TOOLS, user: 'go' });
  assert.deepEqual((await talk.next(signal)).calls, [{ id: 'a', name: 'look', args: { max: 1 } }]);
  talk.results([{ id: 'a', text: 'x'.repeat(5000), images: [{ mimeType: 'image/png', data: 'AA' }] }]);
  await talk.next(signal); talk.results([{ id: 'b', text: 'no', isError: true }]); await talk.next(signal);
  const [one, two, three] = s.sent.map((x) => x.body);
  assert.equal(s.sent[0].headers['x-api-key'], 'KEY');
  assert.deepEqual(two.messages.slice(0, 1), one.messages);
  assert.deepEqual(three.messages.slice(0, two.messages.length), two.messages, 'earlier turns are byte for byte the same');
  assert.deepEqual(two.messages[1].content[0], thinking);
  assert.equal(two.messages[2].content[0].content[0].text.length, 5000);
  assert.deepEqual(two.messages[2].content[0].content[1].source, { type: 'base64', media_type: 'image/png', data: 'AA' });
  assert.equal(three.messages.at(-1).content[0].is_error, true);
  assert.equal(one.tool_choice.type, 'auto');                 // forcing a tool is a 400 on current models
  for (const k of ['temperature', 'thinking']) assert.ok(!(k in one), k);
  assert.deepEqual(talk.usage, { turns: 3, input: 45, cached: 30, output: 6 });
});

test('Claude: a call cut off at max_tokens is answered, not run; a refusal is an error', async () => {
  const s = scripted({ stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 'a', name: 'type', input: { text: 'hal' } }] }, { stop_reason: 'refusal', content: [] });
  const talk = brain('anthropic', s).converse({ system: 'S', tools: TOOLS, user: 'go' });
  assert.deepEqual((await talk.next(signal)).calls, []);
  assert.equal(talk.messages.at(-1).content[0].tool_use_id, 'a');
  await assert.rejects(talk.next(signal), /declined/);
});

test('OpenAI-compatible: older results are shortened and older pictures dropped', async () => {
  const use = (id, args = '{}') => ({ choices: [{ message: { content: null, tool_calls: [{ id, function: { name: 'look', arguments: args } }] } }], usage: { prompt_tokens: 7, completion_tokens: 1 } });
  const s = scripted(use('a'), use('b', '{bad'), use('c'));
  const talk = brain('openai', s).converse({ system: 'S', tools: TOOLS, user: 'go' });
  await talk.next(signal); talk.results([{ id: 'a', text: 'x'.repeat(5000), images: [{ mimeType: 'image/png', data: 'AA' }] }]);
  assert.deepEqual((await talk.next(signal)).calls, [], 'arguments that are not JSON run nothing');
  await talk.next(signal);
  assert.equal(s.sent[1].body.messages[3].content.length, 5000);
  assert.equal(s.sent[2].body.messages[3].content.length, 162);
  assert.ok(!JSON.stringify(s.sent[2].body).includes('image_url'));
  assert.equal(s.sent[0].body.tools[0].function.name, 'look');
  assert.equal(s.sent[0].headers.Authorization, 'Bearer KEY');
});

test('streamed answers from both formats', async () => {
  const got = [];
  const onText = (t) => got.push(t);
  let s = scripted('event: x\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hm"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n');
  assert.equal((await brain('anthropic', s).complete({ system: 'S', messages: [{ role: 'user', text: 'q' }], onText })).text, 'Hello');
  assert.deepEqual(got, ['Hel', 'lo']);
  s = scripted('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n');
  assert.equal((await brain('openai', s).complete({ system: 'S', messages: [{ role: 'user', text: 'q' }], onText })).text, 'Hi');
});

test('rate limits wait and retry; a used-up day, a bad key and no credit do not', async () => {
  const no = (status, message, h = {}) => () => new Response(JSON.stringify({ error: { message } }), { status, headers: h });
  const ask = (s, o) => brain('openai', s, o).complete({ system: 'S', messages: [{ role: 'user', text: 'q' }], maxTokens: 2000 });
  const waits = [];
  let s = scripted(no(429, 'slow down', { 'retry-after': '3' }), { choices: [{ message: { content: 'ok' } }] });
  assert.equal((await ask(s, { onWait: (x) => waits.push(x) })).text, 'ok');
  assert.deepEqual(waits, [3, 0]);
  s = scripted(no(429, 'Rate limit reached for requests per day (RPD): Limit 100. Please try again in 21h7m12.5s.'));
  await assert.rejects(ask(s), /used up for today/); assert.equal(s.sent.length, 1);
  for (const [code, re] of [[401, /key was refused/], [402, /no credit/]]) { s = scripted(no(code, 'x')); await assert.rejects(ask(s), re); assert.equal(s.sent.length, 1); }
  s = scripted(no(429, 'Request too large. output tokens per minute: Limit 1000, Requested 2000. reduce max_tokens'), { choices: [{ message: { content: 'ok' } }] });
  await ask(s); assert.equal(s.sent[1].body.max_tokens, 900);
});

test('Groq "request too large" asks for less; errors hide account ids', async () => {
  const { tokenCap, modelError } = await import('../dev/reference/brain.mjs');
  const txt = JSON.stringify({ error: { message: 'Request too large for model `qwen/qwen3.8-27b` in organization `org_EXAMPLE` service tier `on_demand` on output tokens per minute (OTPM): Limit 1000, Requested 1600.' } });
  assert.equal(tokenCap(txt), 900);
  assert.equal(tokenCap('{"error":{"message":"Rate limit reached, try again in 2s"}}'), 0);
  assert.doesNotMatch(modelError(400, txt), /org_EXAMPLE/);
  assert.match(modelError(429, '{"error":{"message":"Rate limit reached for requests per day (RPD): Limit 100. Please try again in 21h7m12.5s."}}'), /used up for today.*21h7m12s/);
});
