// Orbit's tasks with the real fastagent and a scripted model, in a headless Chromium: is the question Orbit's to show, and does a no hold?
//   CDP_BASE=http://127.0.0.1:9233 node dev/check-hands.mjs       (a browser to spare; no key is used)
import { createServer } from 'node:http';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHands } from './reference/hands.mjs';
import { actFor } from './reference/server.mjs';
const base = process.env.CDP_BASE; if (!base) { console.error('CDP_BASE: which browser?'); process.exit(2); }
let sent = 0, bad = 0; const files = []; const web = createServer((q, r) => { if (q.url === '/sent') sent++; if (q.url.startsWith('/file?')) files.push(q.url.slice(6)); r.setHeader('content-type', 'text/html'); r.end('<title>Orbit check</title><h1>Hello</h1><button onclick="fetch(\'/sent\')">Send</button><button onclick="document.title=\'next\'">Next</button><label>CV <input type="file" onchange="fetch(\'/file?\' + this.files[0].name)"></label>'); });
await new Promise((ok) => web.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${web.address().port}/`;
const dir = mkdtempSync(join(tmpdir(), 'orbit-hands-')), hands = createHands({ cdpBase: base, dir }), check = (n, ok, more = '') => { bad += !ok; console.log(`${ok ? 'PASS' : 'FAIL'} ${n}  ${more}`); };
async function task(calls, onQuestion = () => {}) {
  let i = 0; const said = [], told = [], stop = new AbortController(), t0 = Date.now();
  const mind = { model: 'script', converse: () => ({ usage: {}, results: (l) => told.push(...l), say() {}, next: async () => ({ calls: [{ id: `c${i}`, name: calls[i][0], args: calls[i++][1] || {} }] }) }) };
  await actFor({ goal: 'do it', signal: stop.signal, send: (m) => { said.push(m); if (m.question) onQuestion(m.question, stop); } }, { hands, think: () => mind });
  return { said, told, last: said.at(-1), ms: Date.now() - t0, asked: said.find((m) => m.question)?.question.text };
}
const SEND = [['open', { url, new_tab: true }], ['click', { target: 'Send' }], ['done', { summary: 'Sent.' }]];
let r = await task([['open', { url, new_tab: true }], ['click', { target: 'Next' }], ['done', { summary: 'It says Hello.' }]]); check('open, read, click, done', r.said.at(-2).text === 'It says Hello.' && /Hello|Next/.test(r.told[0].text), `${r.ms} ms`);
r = await task(SEND, (q) => setTimeout(() => hands.answer(q.id, false), 300)); check("Don't: not sent, and the task is over", sent === 0 && /^You said no/.test(r.last.message), r.asked);
r = await task(SEND, (q, stop) => setTimeout(() => stop.abort(), 300)); await new Promise((ok) => setTimeout(ok, 1500)); check('Stop while it asks: not sent', sent === 0, `${r.ms} ms`);
r = await task(SEND, (q) => setTimeout(() => hands.answer(q.id, true), 300)); await new Promise((ok) => setTimeout(ok, 300)); check('Allow: sent, once', sent === 1 && r.last.type === 'done', JSON.stringify(r.last));
sent = 0; r = await task([['open', { url, new_tab: true }], ['open', { url: "javascript:document.querySelector('button').click()" }], ['done', { summary: 'x' }]]); await new Promise((ok) => setTimeout(ok, 300)); check('a javascript: address is not run', sent === 0 && /Not opened/.test(r.told[1].text), r.told[1].text);
const cv = join(dir, 'cv.txt'); writeFileSync(cv, 'x'); const give = [['open', { url, new_tab: true }], ['fill_form', { fields: [{ label: 'CV', files: [cv] }] }], ['done', { summary: 'x' }]];
r = await task(give, (q) => setTimeout(() => hands.answer(q.id, false), 100)); await new Promise((ok) => setTimeout(ok, 300)); check("a file, Don't: not attached", !files.length && r.asked.endsWith(realpathSync(cv)), JSON.stringify(r.asked));
r = await task(give, (q) => setTimeout(() => hands.answer(q.id, true), 100)); await new Promise((ok) => setTimeout(ok, 300)); check('a file, Allow: attached', files.join() === 'cv.txt', r.told[1]?.text); sent = 1;
if (process.env.FASTAGENT_ASK_S) { r = await task(SEND); check('nobody answers: not sent, and it says so', sent === 1 && /didn't answer/.test(r.last.message), `${r.ms} ms`); }
const none = createHands({ cdpBase: 'http://127.0.0.1:1', dir: join(dir, 'x') }), seen = []; let k = 0;
await actFor({ goal: 'open it', signal: new AbortController().signal, send: (m) => seen.push(m) }, { hands: none, think: () => ({ converse: () => ({ usage: {}, results() {}, say() {}, next: async () => ({ calls: [{ id: `n${k++}`, name: 'open', args: { url } }] }) }) }) }); check('no browser there: it says what is missing', /can't reach a browser/.test(seen.at(-1).message), seen.at(-1).message);
hands.close(); none.close(); web.close(); rmSync(dir, { recursive: true, force: true }); process.exit(bad ? 1 : 0);
