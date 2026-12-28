#!/usr/bin/env node
// telegram.mjs — talk to Orbit from your phone. server.mjs starts it when ~/.config/orbit-baby/telegram.json is there; it asks the server
// as the panel does (/api/ask, /api/task/answer), so who answers, what is asked first and Stop are the same. One chat is heard: the one
// paired with `node telegram.mjs setup`, which also needs Orbit restarted to take effect. `node telegram.mjs off` forgets it.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomInt } from 'node:crypto';
import { createInterface } from 'node:readline/promises';

export const configFile = (env = process.env, home = homedir()) => join(env.XDG_CONFIG_HOME || join(home, '.config'), 'orbit-baby', 'telegram.json');
export function config(env, home) {
  try { const c = JSON.parse(readFileSync(configFile(env, home), 'utf8')); return typeof c.token === 'string' && Number.isSafeInteger(c.chat) ? c : null; } catch { return null; }
}

// The token is part of the address, so no error from here carries the address.
export function telegram(token, api = 'https://api.telegram.org') {
  return async (method, body = {}, signal = AbortSignal.timeout(20_000)) => {
    let j;
    try { j = await (await fetch(`${api}/bot${token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })).json(); }
    catch { throw new Error(`Telegram ${method} didn't get through`); }
    if (!j.ok) throw Object.assign(new Error(`Telegram ${method}: ${j.description || j.error_code}`), { code: j.error_code });
    return j.result;
  };
}

export const pieces = (s, n = 4000) => { const out = []; for (let t = String(s); t; ) { let at = t.length <= n ? t.length : t.lastIndexOf('\n', n); if (at < n / 2) at = n; out.push(t.slice(0, at)); t = t.slice(at).replace(/^\n/, ''); } return out; };

const HELP = 'Send me what you want done. /stop stops it, /new starts a new conversation.';
export function startTelegram({ token, chat, base, secret, api, log = console.error, since = Date.now() / 1000 - 30, retryMs = 5000 }) {
  const tg = telegram(token, api), quit = new AbortController();
  const ours = { 'Content-Type': 'application/json', 'X-Orbit-Token': secret };
  let running = null, asked = null, fresh = false;
  const say = async (text, more = {}) => { let m; for (const part of pieces(text)) m = await tg('sendMessage', { chat_id: chat, text: part, ...more }); return m; };
  const quietly = (p) => p.catch((e) => log(e.message));
  const unbutton = (q, note) => quietly(tg('editMessageText', { chat_id: chat, message_id: q.message, text: `${q.text}\n\n${note}` }));

  async function question(q) {
    if (asked) { const old = asked; asked = null; if (old.id !== q?.id) await unbutton(old, 'Answered or closed.'); else asked = old; }
    if (!q || asked) return;
    const key = randomBytes(6).toString('hex'), text = `${q.who || 'Orbit'} asks:\n${q.text}`.slice(0, 3900);
    // Cut off, the person would allow what they haven't read.
    if (`${q.who || 'Orbit'} asks:\n${q.text}`.length > 3900) { await answer(q.id, false); return void await say('That question was too long to show here, so I said no.'); }
    const m = await say(text, { reply_markup: { inline_keyboard: [[{ text: q.more ? 'Next part' : 'Allow', callback_data: `a:${key}` }, { text: "Don't", callback_data: `d:${key}` }]] } });
    asked = { id: q.id, key, text, more: q.more === true, message: m.message_id };
  }
  const answer = async (id, allow) => (await fetch(`${base}/api/task/answer`, { method: 'POST', headers: ours, body: JSON.stringify({ id, allow }) })).ok;

  async function run(q) {
    const ctrl = running = new AbortController();
    let text = '', wrong = '', done = false, note = null, label = '', shown = 0;
    const step = async (l) => {
      if (!l || l === label || Date.now() - shown < 2000) return;       // Telegram limits how often a chat is written to
      label = l; shown = Date.now();
      if (!note) note = await say(`… ${l}`, { disable_notification: true });
      else await quietly(tg('editMessageText', { chat_id: chat, message_id: note.message_id, text: `… ${l}` }));
    };
    try {
      quietly(tg('sendChatAction', { chat_id: chat, action: 'typing' }));
      const res = await fetch(`${base}/api/ask`, { method: 'POST', headers: ours, body: JSON.stringify({ q, act: true, fresh, from: 'phone' }), signal: ctrl.signal });
      if (!res.ok) throw new Error(`Orbit's server said ${res.status}.`);
      fresh = false;
      let buf = ''; const dec = new TextDecoder();
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true }); let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
          if (m.type === 'delta') text += m.text;
          else if (m.type === 'step') await step(m.label);
          else if (m.type === 'question') await question(m.question);
          else if (m.type === 'undone' || m.type === 'error') wrong = m.message;
          else if (m.type === 'done') done = true;
        }
      }
      if (!done && !wrong) wrong = 'The answer was cut short.';
      await say([text, wrong].filter(Boolean).join('\n\n') || 'Done.');
    } catch (e) { await quietly(say(ctrl.signal.aborted ? 'Stopped.' : e.message)); }
    finally { if (asked) { const old = asked; asked = null; await unbutton(old, 'Closed.'); } running = null; }
  }

  async function hear({ message: m, callback_query: c }) {
    if (c) {
      if (c.from?.id !== chat || c.message?.chat?.id !== chat) return;
      const [verb, key] = String(c.data).split(':'), q = asked?.key === key ? asked : null;
      let took = false;
      if (q) { asked = null; took = await answer(q.id, verb === 'a'); await unbutton(q, !took ? "That didn't get through: it wasn't allowed." : verb === 'a' ? (q.more ? 'Read. The next part is below.' : 'Allowed.') : "Don't."); }
      return void await tg('answerCallbackQuery', { callback_query_id: c.id, ...(q ? {} : { text: 'That question is closed.' }) });
    }
    // Anyone can find a bot and write to it: only the paired person, in their own chat with it, is heard.
    if (!m || m.chat?.id !== chat || m.from?.id !== chat) return;
    const q = String(m.text || '').trim();
    if (m.date < since) return void await say(`I was off when you sent this, so I haven't done it: ${q.slice(0, 200)}`);
    if (!q) return void await say('I can only read text so far.');
    if (q === '/start' || q === '/help') return void await say(HELP);
    if (q === '/stop') return running ? running.abort() : void await say('Nothing is running.');
    if (running) return void await say('Still on the last one. /stop stops it.');
    if (q === '/new') { fresh = true; return void await say('New conversation.'); }
    run(q).catch((e) => log(e.message));                  // not awaited: /stop and Allow have to be heard meanwhile
  }

  (async () => {
    let offset = 0;
    while (!quit.signal.aborted) {
      try {
        const got = await tg('getUpdates', { offset, timeout: 50, allowed_updates: ['message', 'callback_query'] }, AbortSignal.any([quit.signal, AbortSignal.timeout(65_000)]));
        for (const u of got) { offset = u.update_id + 1; await quietly(hear(u)); }
      } catch (e) {
        if (quit.signal.aborted) break;
        log(e.message); await new Promise((r) => setTimeout(r, retryMs));
      }
    }
  })();
  // A picture of the screen, to the paired chat and nowhere else. As a file if Telegram won't have it as a photo.
  async function photo({ data, mimeType = 'image/png' }) {
    const send = async (method, field) => {
      const form = new FormData(); form.set('chat_id', String(chat)); form.set(field, new Blob([Buffer.from(data, 'base64')], { type: mimeType }), `screen.${mimeType.split('/')[1]}`);
      let j; try { j = await (await fetch(`${api || 'https://api.telegram.org'}/bot${token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) })).json(); } catch { j = null; }
      return j?.ok === true;
    };
    if (!await send('sendPhoto', 'photo') && !await send('sendDocument', 'document')) throw new Error("The picture didn't get through to Telegram.");
  }
  return { photo, stop() { quit.abort(); running?.abort(); } };
}

// ------------------------------------------------------------------ pairing
// The code goes from this screen to the phone, so a stranger who finds the bot can't become the one who is heard.
export async function pair({ token, code, api, waitMs = 300_000 }) {
  const tg = telegram(token, api), end = Date.now() + waitMs;
  let offset = 0;
  while (Date.now() < end) {
    for (const u of await tg('getUpdates', { offset, timeout: 20 }, AbortSignal.timeout(30_000))) {
      offset = u.update_id + 1; const m = u.message;
      if (m?.chat?.type !== 'private' || String(m.text || '').trim() !== code) continue;
      await tg('getUpdates', { offset, timeout: 0 });                  // the code itself is not a request
      await tg('sendMessage', { chat_id: m.chat.id, text: `Paired. ${HELP}` });
      return m.chat.id;
    }
  }
  throw new Error('No code came in five minutes. Run setup again.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = configFile(), what = process.argv[2];
  if (what === 'off') { rmSync(file, { force: true }); console.log('Telegram is off. Restart Orbit.'); }
  else if (what === 'setup') {
    console.log('In Telegram, open @BotFather, send /newbot, and copy the token it gives you.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const token = (await rl.question('Paste the token here: ')).trim();
      if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error("That doesn't look like a bot token.");
      const me = await telegram(token)('getMe'), code = String(randomInt(100_000, 1_000_000));
      console.log(`Now send this code to @${me.username} from your phone: ${code}`);
      const chat = await pair({ token, code });
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, JSON.stringify({ token, chat }) + '\n', { mode: 0o600 }); chmodSync(file, 0o600);
      console.log('Paired. Restart Orbit, then write to your bot.');
    } catch (e) { console.error(e.message); process.exitCode = 1; }
    finally { rl.close(); }
  } else console.log('node telegram.mjs setup | off');
}
