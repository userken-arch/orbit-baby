#!/usr/bin/env node
// A stand-in for fastagent's program, `fa mcp`, with its chat socket: asks before "Send", as the real one does. Touches nothing on the screen.
// Give it to Orbit as ORBIT_BABY_FASTAGENT. FAKE_FA_LOG: a file that gets a line for each thing it was told.
// FAKE_FA_PAGES=1: open and click get the page itself, on this computer only, and look shows its words and links, so that the benchmark's read task can be done.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeChat } from './fake-chat.mjs';
const log = (l) => process.env.FAKE_FA_LOG && appendFileSync(process.env.FAKE_FA_LOG, l + '\n');
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n'), run = process.env.FASTAGENT_RUN || process.env.XDG_RUNTIME_DIR;
const waiting = new Map(), calls = new Map(); let n = 0, page = 'Start | about:blank', links = [];
const visit = async (url) => { if (new URL(url).hostname !== '127.0.0.1') throw new Error('Only this computer.'); const h = await (await fetch(url)).text(), text = (s) => s.replace(/<[^>]*>/g, ' ').trim(); links = [...h.matchAll(/<a href="([^"]*)">([^<]*)/g)].map(([, to, name]) => ({ to: new URL(to, url).href, name })); page = [`Test site | ${url}`, ...links.map((l, i) => `[${i + 1}] link "${l.name}"`), text(h)].join('\n'); };
const answer = (id, a) => { const w = waiting.get(id); if (!w) return; waiting.delete(id); chat.send({ type: 'ask_closed', id }); log(`answer ${a}`); w(a); };
const chat = process.env.FASTAGENT_CHAT === '1' ? fakeChat(join(run, 'fastagent-chat.sock'), (m) => { if (m.type === 'answer') answer(m.id, m.allow ? 'allow' : 'deny'); }) : null;
await chat?.ready;
log(`start chat=${process.env.FASTAGENT_CHAT} face=${process.env.FASTAGENT_FACE} key=${process.env.ORBIT_BABY_API_KEY ? 'seen' : 'none'} risk=${process.env.FASTAGENT_RISK ?? 'unset'}`); log(`screen=${process.env.WAYLAND_DISPLAY || process.env.DISPLAY ? 'seen' : 'none'}`);
const ask = (call, label, reason) => new Promise((ok) => { const id = `fa-q${++n}`; waiting.set(id, ok); calls.set(call, id); chat.send({ type: 'ask', id, text: `May I? ${label}: it would ${reason}.` }); });
const TOOLS = ['look', 'open', 'click', 'type', 'fill_form', 'screenshot', 'windows', 'reply'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } }));
createInterface({ input: process.stdin }).on('close', () => process.exit(0)).on('line', async (l) => {
  const m = JSON.parse(l), ok = (result) => out({ jsonrpc: '2.0', id: m.id, result });
  const say = (text, outcome) => ok({ content: [{ type: 'text', text }], ...(outcome ? { isError: true, structuredContent: { outcome } } : {}) });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake-fa' }, instructions: "RULES The person can also type to you in Orbit Baby's panel, on their screen: use reply." });
  if (m.method === 'tools/list') return ok({ tools: TOOLS });
  if (m.method === 'notifications/cancelled') { log('cancelled'); const id = calls.get(m.params.requestId); if (id) answer(id, 'cancelled'); return; }
  if (m.method !== 'tools/call') return;
  const { name, arguments: a } = m.params; log(`${name} ${JSON.stringify(a)}`);
  if (process.env.FAKE_FA_NO_BROWSER) return say('no browser answers at http://127.0.0.1:1.', 'no_browser');
  if (process.env.FAKE_FA_PAGES && (name === 'open' || (name === 'click' && links[a.target - 1]))) { await visit(name === 'open' ? a.url : links[a.target - 1].to); return say('opened'); }
  if (name === 'open') { await new Promise((r) => setTimeout(r, Number(process.env.FAKE_FA_MS || 0))); page = `Example Domain | ${a.url}\n[1] link "More information"\n[2] button "Send"`; return say('opened'); }
  if (name === 'look') return say(page);
  if (name === 'click' && a.target === 'Send') {
    const said = await ask(m.id, 'clicking "Send"', 'send or post something');
    return said === 'allow' ? say('clicked [2]') : say(`The person did not allow it (${said}).`, said === 'deny' ? 'person_denied' : 'cancelled');
  }
  say(`did ${name}`);
});
