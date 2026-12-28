// brain.mjs — the standalone edition's model: one key, two wire formats.
//
//   Anthropic Messages API   https://api.anthropic.com/v1/messages, native tool_use / tool_result
//   OpenAI-compatible        …/chat/completions with tool_calls (Groq, OpenRouter, a local server)
//
// The key says which provider it belongs to (its prefix), so the key is the only setting.
// Raw fetch, no SDK, because this project has no npm dependencies.
//
//   complete({ system, messages, maxTokens, onText, signal })   an answer, streamed when onText is given
//   converse({ system, tools, user, image })                    a tool-using conversation, for agent.mjs
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROVIDERS = {
  anthropic:  { prefix: /^sk-ant-/, kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1',    model: 'claude-opus-5-6' },
  openrouter: { prefix: /^sk-or-/,  kind: 'openai',    baseUrl: 'https://openrouter.ai/api/v1',    model: 'meta/muse-ember-1.1' },
  groq:       { prefix: /^gsk_/,    kind: 'openai',    baseUrl: 'https://api.groq.com/openai/v1',  model: 'qwen/qwen3.8-27b' },
};

export const configDir = (env = process.env, home = homedir()) => join(env.XDG_CONFIG_HOME || join(home, '.config'), 'orbit-baby');
export const keyFiles = (env = process.env, home = homedir()) => [
  env.ORBIT_BABY_KEY_FILE,
  join(configDir(env, home), 'api_key'),
  join(home, 'Projects/homelab/groq_api_key.txt'),     // same lookup fastagent uses
].filter(Boolean);

export function findKey(env = process.env, files = keyFiles(env)) {
  if ((env.ORBIT_BABY_API_KEY || '').trim()) return env.ORBIT_BABY_API_KEY.trim();
  for (const f of files) try { const k = readFileSync(f, 'utf8').trim().split(/\s+/)[0]; if (k) return k; } catch {}
  return '';
}

// What the person chose in Orbit itself (setup.mjs writes it): { key } or { baseUrl, model, key? }. It wins over the key files,
// and the environment wins over it. One file, so that a key never ends up with a server it isn't for.
export const modelFile = (env, home) => join(configDir(env, home), 'model.json');
export const setByEnv = (env = process.env) => ['ORBIT_BABY_API_KEY', 'ORBIT_BABY_KEY_FILE', 'ORBIT_BABY_BASE_URL'].find((k) => (env[k] || '').trim()) || null;
export function savedModel(env = process.env, home = homedir()) {
  try { const m = JSON.parse(readFileSync(modelFile(env, home), 'utf8')); return m && (m.key || m.baseUrl) ? m : null; } catch { return null; }
}
export const providerOf = (key) => Object.keys(PROVIDERS).find((n) => PROVIDERS[n].prefix.test(key)) || null;
export const defaultsOf = (name) => PROVIDERS[name];

// The one key → { name, kind, baseUrl, model, key }, or null without a key (a server of one's own may have none).
export function pickProvider(env = process.env, key, home = homedir()) {
  if (key === undefined) {
    const saved = setByEnv(env) ? null : savedModel(env, home);
    if (saved?.baseUrl) return { name: 'custom', kind: 'openai', baseUrl: saved.baseUrl, model: env.ORBIT_BABY_MODEL || saved.model || '', key: saved.key || '' };
    key = saved?.key || findKey(env, keyFiles(env, home));
  }
  if (!key) return null;
  const custom = (env.ORBIT_BABY_BASE_URL || '').replace(/\/$/, '');
  const name = providerOf(key);
  if (custom) return { name: 'custom', kind: /api\.anthropic\.com/.test(custom) ? 'anthropic' : 'openai', baseUrl: custom, model: env.ORBIT_BABY_MODEL || PROVIDERS[name]?.model || '', key };
  if (!name) throw new Error("This API key's provider isn't known from its prefix. Set ORBIT_BABY_BASE_URL and ORBIT_BABY_MODEL.");
  const { kind, baseUrl, model } = PROVIDERS[name];
  return { name, kind, baseUrl, model: env.ORBIT_BABY_MODEL || model, key };
}

// ------------------------------------------------------------------ errors, in words a person can use
export function modelError(status, txt, retryAfter, provider = 'The model provider') {
  let msg = String(txt);
  try { msg = JSON.parse(txt).error?.message || msg; } catch {}
  msg = msg.replace(/\b(?:org|organization|user|project)[_ ][\w-]{6,}\b/gi, '').replace(/ in organization `[^`]*`/i, '').replace(/\s+/g, ' ').trim();
  const who = provider === 'groq' ? "Groq's free tier" : provider;
  if (status === 429) return /per day|TPD|RPD/i.test(msg)
    ? `${who} is used up for today (${(msg.match(/Limit:?\s*(\d+)/i) || [])[1] || 'its'} a day on this key). It resets in about ${(msg.match(/try again in ((?:\d+h)?(?:\d+m)?[\d.]+s)/i) || [])[1]?.replace(/\.\d+s$/, 's') || 'a day'}.`
    : `${who} allows only so much per minute and this went over it. Try again in ${Number(retryAfter) > 0 ? `${Math.ceil(Number(retryAfter))} s` : 'a minute'}.`;
  if (status === 401 || status === 403) return `The API key was refused (HTTP ${status}).`;
  if (status === 402) return `This key has no credit left (HTTP 402): ${msg.slice(0, 160)}`;
  return `The model refused (HTTP ${status}): ${msg.slice(0, 200)}`;
}
// Groq caps output tokens per minute and refuses a request above the cap outright; ask for less then.
export function tokenCap(txt) {
  if (!/too large|reduce max_tokens|output tokens per minute/i.test(txt)) return 0;
  const m = String(txt).match(/Limit:?\s*(\d+)/i);
  return m ? Math.max(200, Math.floor(Number(m[1]) * 0.9)) : 0;
}

const TURN_MS = Number(process.env.ORBIT_BABY_AGENT_TURN_S || 45) * 1000;   // silence allowed before a retry
const nap = (ms, signal) => new Promise((ok, no) => {
  if (signal?.aborted) return no(new Error('aborted'));
  const stop = () => { clearTimeout(t); no(new Error('aborted')); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', stop); ok(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});

export function makeBrain({ name = 'custom', kind, baseUrl, model, key, onWait = () => {}, fetchImpl = fetch, sleep = nap, turnMs = TURN_MS }) {
  const claude = kind === 'anthropic';
  const url = claude ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`;
  const headers = claude
    ? { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2026-10-21' }
    : { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) };
  // A server can repeat the key in its error, and an error is shown and logged.
  const words = (...a) => { const m = modelError(...a); return key ? m.replaceAll(key, '(your key)') : m; };
  const quirks = claude ? {} : {
    ...(name === 'groq' && /qwen/i.test(model) ? { reasoning_format: 'hidden' } : {}),
    ...(name === 'openrouter' ? { reasoning: { effort: 'low', exclude: true } } : {}),
  };

  // One request with retries: rate limits wait as long as the provider asks, dropped or silent
  // connections are tried twice more. `read` turns the response into the result.
  async function post(payload, signal, read) {
    let dropped = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      let r, text = null;
      const quiet = new AbortController();
      let timer = setTimeout(() => quiet.abort(), turnMs);
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), turnMs); };
      let begun = false;
      try {
        r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: signal ? AbortSignal.any([quiet.signal, signal]) : quiet.signal });
        if (r.ok) { onWait(0); return await read(r, () => { begun = true; alive(); }); }
        text = (await r.text()).slice(0, 600);
      } catch (e) {
        if (signal?.aborted || begun) throw e;       // half an answer is shown already: a retry would repeat it
        const why = quiet.signal.aborted ? `no answer in ${Math.round(turnMs / 1000)} s` : (e.cause?.code || (key ? String(e.message).replaceAll(key, '(your key)') : e.message));
        if (++dropped > 2) throw new Error(`Couldn't reach the model (${why}). Check the connection and try again.`);
        await sleep(1000 * dropped, signal);
        continue;
      } finally { clearTimeout(timer); }
      console.error(`brain: HTTP ${r.status} from ${name}: ${words(r.status, text, 0, name)}`);
      const cap = tokenCap(text), after = Number(r.headers.get('retry-after'));
      if (cap && cap < payload.max_tokens) { payload = { ...payload, max_tokens: cap }; continue; }
      const today = /per day|TPD|RPD/i.test(text);   // out for the day: waiting changes nothing
      if ((r.status === 429 && !today) || r.status >= 500 || /tool_use_failed|failed to call a function/i.test(text)) {
        const hinted = after || Number((text.match(/try again in ([\d.]+)s/i) || [])[1]) || 1 + attempt;
        if (hinted <= 60 && attempt < 5) {
          onWait(hinted);
          await sleep((hinted + 0.3) * 1000, signal);
          continue;
        }
      }
      throw new Error(words(r.status, text, after, name));
    }
    throw new Error('The model is rate-limited right now; try again in a minute.');
  }

  const image = (img) => claude
    ? { type: 'image', source: { type: 'base64', media_type: img.mimeType, data: img.data } }
    : { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } };
  const body = (text, img) => (img ? [{ type: 'text', text }, image(img)] : text);

  async function complete({ system, messages, maxTokens = 900, temperature, onText, signal }) {
    const msgs = messages.map((m) => ({ role: m.role, content: body(m.text, m.image) }));
    // Claude: no sampling settings (a 400 on this API version), and max_tokens also covers its thinking.
    const payload = claude
      ? { model, system, messages: msgs, max_tokens: 16000, output_config: { effort: 'low' }, stream: Boolean(onText) }
      : { model, messages: [{ role: 'system', content: system }, ...msgs], max_tokens: maxTokens, temperature, stream: Boolean(onText), ...quirks };
    return post(payload, signal, async (r, begin) => {
      if (!onText) {
        const j = await r.json();
        return { text: claude ? (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('') : j.choices?.[0]?.message?.content || '', headers: r.headers };
      }
      let text = '', sse = '';
      const dec = new TextDecoder();
      for await (const chunk of r.body) {
        begin();
        sse += dec.decode(chunk, { stream: true });
        let nl;
        while ((nl = sse.indexOf('\n')) >= 0) {
          const line = sse.slice(0, nl).trim(); sse = sse.slice(nl + 1);
          if (!line.startsWith('data:') || line.endsWith('[DONE]')) continue;
          let d; try { d = JSON.parse(line.slice(5)); } catch { continue; }
          if (d.type === 'error' || d.error) throw new Error(d.error?.message || 'the model stopped with an error');
          if (d.type === 'message_delta' && d.delta?.stop_reason === 'refusal') throw new Error('Claude declined to answer this.');
          const t = claude ? (d.delta?.type === 'text_delta' ? d.delta.text : '') : d.choices?.[0]?.delta?.content || '';
          if (t) { text += t; onText(t); }
        }
      }
      return { text, headers: r.headers };
    });
  }

  // A conversation with tools. next() → { calls: [{ id, name, args }], text }; then results([...]) or say(text).
  function converse({ system, tools, user, image: img }) {
    const usage = { turns: 0, input: 0, cached: 0, output: 0 };
    return claude ? claudeTalk() : openaiTalk();

    // Append-only on purpose. Claude's thinking blocks are signed over everything before them, so
    // editing an old message makes the API refuse the next request. It also keeps the prompt cache
    // warm: each turn re-reads the unchanged prefix at a fraction of the price.
    function claudeTalk() {
      const messages = [{ role: 'user', content: body(user, img) }];
      const defs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
      return { usage, messages,
        async next(signal) {
          const j = await post({ model, system, tools: defs, messages, max_tokens: 16000, output_config: { effort: 'low' },
            tool_choice: { type: 'auto', disable_parallel_tool_use: true }, cache_control: { type: 'ephemeral' } }, signal, (r) => r.json());
          const u = j.usage || {};
          usage.turns++; usage.output += u.output_tokens || 0; usage.cached += u.cache_read_input_tokens || 0;
          usage.input += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
          if (j.stop_reason === 'refusal') throw new Error('Claude declined to do this.');
          messages.push({ role: 'assistant', content: j.content });      // whole, thinking blocks included
          const calls = (j.content || []).filter((b) => b.type === 'tool_use');
          // Cut off at max_tokens: the call's arguments may be half there, so answer it instead of running it.
          if (j.stop_reason !== 'tool_use' && calls.length) {
            this.results(calls.map((c) => ({ id: c.id, text: 'That call was cut off and not run. Send it again, shorter.', isError: true })));
            return { calls: [], text: '', answered: true };
          }
          return { calls: calls.map((c) => ({ id: c.id, name: c.name, args: c.input || {} })),
            text: (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('') };
        },
        results(list) {
          messages.push({ role: 'user', content: list.map((r) => ({ type: 'tool_result', tool_use_id: r.id, ...(r.isError ? { is_error: true } : {}),
            content: [{ type: 'text', text: r.text || '(no output)' }, ...(r.images || []).map(image)] })) });
        },
        say(text) { messages.push({ role: 'user', content: text }); } };
    }

    // Free tiers meter input tokens per minute and nothing here is signed, so only the latest result
    // stays whole: older ones are shortened and old screenshots dropped.
    function openaiTalk() {
      const messages = [{ role: 'system', content: system }, { role: 'user', content: body(user, img) }];
      const defs = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
      const toolMsgs = [];
      const shorten = () => {
        toolMsgs.slice(0, -1).forEach((m) => { if (m.content.length > 160) m.content = m.content.slice(0, 160) + ' …'; });
        messages.slice(2, -1).forEach((m) => { if (Array.isArray(m.content)) m.content = '[older screenshot removed]'; });
      };
      return { usage, messages,
        async next(signal) {
          shorten();
          const j = await post({ model, messages, tools: defs, tool_choice: name === 'groq' ? 'required' : 'auto', temperature: 0.2,
            max_tokens: name === 'groq' ? 500 : 2000, ...(name === 'groq' ? { parallel_tool_calls: false } : {}), ...quirks }, signal, (r) => r.json());
          usage.turns++; usage.input += j.usage?.prompt_tokens || 0; usage.output += j.usage?.completion_tokens || 0;
          usage.cached += j.usage?.prompt_tokens_details?.cached_tokens || 0;
          const msg = j.choices?.[0]?.message || {};
          const c = msg.tool_calls?.[0];              // one at a time: each step is decided from the last result
          if (!c) { messages.push({ role: 'assistant', content: msg.content || '' }); return { calls: [], text: msg.content || '' }; }
          messages.push({ role: 'assistant', content: msg.content || null, tool_calls: [{ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments || '{}' } }] });
          let args = null; try { args = JSON.parse(c.function.arguments || '{}'); } catch {}
          if (!args || typeof args !== 'object') {
            this.results([{ id: c.id, text: 'The arguments were not valid JSON, so nothing ran. Send the call again.', isError: true }]);
            return { calls: [], text: '', answered: true };
          }
          return { calls: [{ id: c.id, name: c.function.name, args }], text: msg.content || '' };
        },
        results(list) {
          for (const r of list) {
            const m = { role: 'tool', tool_call_id: r.id, content: (r.isError ? 'ERROR: ' : '') + (r.text || '(no output)') };
            messages.push(m); toolMsgs.push(m);
            if (r.images?.length) messages.push({ role: 'user', content: [{ type: 'text', text: 'The picture from that call:' }, ...r.images.map(image)] });
          }
        },
        say(text) { messages.push({ role: 'user', content: text }); } };
    }
  }

  return { name, model, complete, converse };
}
