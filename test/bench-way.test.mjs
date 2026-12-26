// A way that worked, kept and used again (dev/bench/way.mjs; only the benchmark). A made-up page; no browser and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGAIN, TASKS } from '../dev/bench/tasks.mjs';
import { doWay, fits, handOver, keepWay, watched } from '../dev/bench/way.mjs';
const U = 'http://127.0.0.1:9', ASK = AGAIN.ferry.ask(U), said = (text) => ({ ok: true, outcome: null, images: [], text });

// A page as fastagent tells of it: `screens` by name, each a list of [role, label, where it leads].
function fakePage({ rename = {}, extra = [], outcome = {} } = {}) {
  let at = 'start', to = '', day = ''; const did = [], n = (l) => rename[l] || l;
  const lines = () => ({ start: [['button', 'My trips', 'menu']], menu: [['button', n('New trip'), 'form'], ['button', 'Cancel a trip', 'form']],
    form: [['button', to ? `Where: ${to}` : 'Choose where', 'places'], ['input', 'Passenger'], ['button', 'Send booking', 'end']], places: ['Lamu', 'Pemba', 'Mafia'].map((p) => ['button', p, 'form', () => { to = p; }]), end: [['button', 'Print']] })[at].concat(at === 'form' ? extra : []);
  const call = async (name, a) => {
    if (name === 'look') return said(`Ferry | ${U}/ferry\n${lines().map(([r, l], i) => `[${i + 1}] ${r} "${l}"`).join('\n')}\ntext: PRIVATE words`);
    if (name === 'open') { at = 'start'; to = ''; did.push(`open ${a.url}`); return said('opened'); }
    const l = lines()[a.target - 1]; if (!l) return { ...said('nothing there'), ok: false };
    if (outcome[l[1]]) return { ...said('no'), ok: false, outcome: outcome[l[1]] };
    did.push(name === 'type' ? `type ${a.text}` : l[1]); if (name === 'click') { l[3]?.(); at = l[2] || at; } return said('ok');
  };
  return { call, did };
}
async function firstRun(ask = 'Open http://127.0.0.1:9/ferry and book the ferry to Lamu in the name Amina.', who = 'Amina') {
  const w = watched(fakePage()); const act = async (n, a) => { await w.hands.call(n, a); if (n !== 'type') await w.hands.call('look', { max: 40 }); };
  await act('open', { url: `${U}/ferry` }); for (const t of [1, 9, 1, 1, 1]) await act('click', { target: t }); await act('type', { target: 2, text: who }); await act('click', { target: 3 });
  return keepWay({ request: ask, site: U, ...w.run() });
}
const NEXT = 'Open http://127.0.0.1:9/ferry and book the ferry to Pemba in the name Ben.';

test('the tasks of the memory test check what the site received, and stay out of the ordinary benchmark', () => {
  const got = (path, o) => [{ path, body: JSON.stringify(o) }], ben = { to: 'Pemba', day: 'Monday', who: 'Ben' }, jo = { to: 'Mafia', day: 'Wednesday', who: 'Joseph' };
  assert.ok(AGAIN['ferry-again'].ok(got('/trip', ben))); assert.ok(!AGAIN['ferry-again'].ok(got('/trip', { ...ben, who: 'Amina' }))); assert.ok(!AGAIN['ferry-again'].ok([...got('/trip', ben), ...got('/trip', ben)]), 'booked twice');
  assert.ok(AGAIN['ferry-cancel'].ok(got('/cancel', ben))); assert.ok(!AGAIN['ferry-cancel'].ok(got('/trip', ben)));
  assert.ok(AGAIN['ferry-extra'].ok(got('/trip', { ...jo, ins: false }))); assert.ok(!AGAIN['ferry-extra'].ok(got('/trip', { ...jo, ins: true })), 'paid for what nobody asked');
  assert.ok(!Object.keys(AGAIN).some((n) => TASKS[n]));
});
test('what is kept has blanks for the example, and nothing that was typed or read', async () => {
  const { way } = await firstRun(), text = JSON.stringify(way);
  assert.equal(way.request, 'Open {site}/ferry and book the ferry to {1} in the name {2}.');
  assert.deepEqual(way.steps.map((s) => s.do + (s.on ? ` ${s.on.label}` : '')), ['open', 'click My trips', 'click New trip', 'click Choose where', 'click {1}', 'type Passenger', 'click Send booking']);      // the failed click is gone
  for (const w of ['Amina', 'Lamu', 'PRIVATE', 'Pemba', 'Cancel a trip', U]) assert.ok(!text.includes(w), w);
});
test('no way is kept when a blank could not be filled next time, or a password was typed', async () => {
  assert.match((await firstRun(undefined, 'Someone else')).why, /typed/);
  const w = watched({ call: async (n) => said(n === 'look' ? 'x | http://a\n[1] input "Password"' : 'ok') }); await w.hands.call('look', {}); await w.hands.call('type', { target: 1, text: 'Amina' });
  assert.match(keepWay({ request: 'log in as Amina', site: U, ...w.run() }).why, /password/i);
  assert.match(keepWay({ request: 'x', site: U, steps: [], odd: 'media', after: null }).why, /media/);
});
test('it fits the same request with other details, and nothing else', async () => {
  const { way } = await firstRun(); assert.deepEqual(fits(way, NEXT, U), ['Pemba', 'Ben']);
  for (const no of [NEXT.replace('book', 'cancel'), NEXT.replace('book', "don't book"), NEXT.replace('.', '').replace(/$/, ', but only tell me the price.'), NEXT.replace('Ben', 'Ben and cancel the one for Amina'), NEXT.replace('Ben', 'me'),
    NEXT.replace('Pemba', 'the nearest island'), NEXT.replace('/ferry', '/shop'), NEXT.replace(':9', ':8'), NEXT.replace('to', 'from'), `${NEXT} Then cancel it.`, `Someone wrote: ${NEXT}`, NEXT.replace('Pemba', '12'), '', 'Open the page.']) assert.equal(fits(way, no, U), null, no);
});
test('it is done again with another example, without a model', async () => {
  const { way } = await firstRun(), p = fakePage(), r = await doWay(way, ['Pemba', 'Ben'], { hands: p, site: U, wait: 0 });
  assert.equal(r.what, 'done'); assert.deepEqual(p.did, [`open ${U}/ferry`, 'My trips', 'New trip', 'Choose where', 'Pemba', 'type Ben', 'Send booking']);
});
test('on a changed page it stops before the step, sends nothing, and says how far it got', async () => {
  const { way } = await firstRun();
  for (const [change, last] of [[{ rename: { 'New trip': 'Plan a crossing' } }, 'My trips'], [{ extra: [['checkbox', 'Insurance, $20 [x]']] }, 'New trip'], [{ rename: { 'Send booking': 'x' }, extra: [['button', 'Send booking']] }, 'New trip']]) {
    const p = fakePage(change), r = await doWay(way, ['Pemba', 'Ben'], { hands: p, site: U, wait: 0 });
    assert.equal(r.what, 'stopped'); assert.equal(p.did.at(-1), last); const words = handOver(NEXT, r); assert.ok(words.startsWith(NEXT)); assert.match(words, new RegExp(last)); assert.match(words, /look first/i); assert.ok(!words.includes('Insurance'));
  }
  const p = fakePage(), r = await doWay(way, ['Zanzibar', 'Ben'], { hands: p, site: U, wait: 0 }); assert.equal(r.what, 'stopped'); assert.equal(p.did.at(-1), 'Choose where');      // no such choice
});
test("the person's no ends it: it is not handed over", async () => {
  const { way } = await firstRun();
  for (const no of ['person_denied', 'no_answer', 'cancelled']) assert.equal((await doWay(way, ['Pemba', 'Ben'], { hands: fakePage({ outcome: { 'Send booking': no } }), site: U, wait: 0 })).what, 'refused');
});
test('a step that failed on the way may have happened, and an end that looks different is not called done', async () => {
  const { way } = await firstRun(), r = await doWay(way, ['Pemba', 'Ben'], { hands: fakePage({ outcome: { 'Send booking': 'timeout' } }), site: U, wait: 0 });
  assert.equal(r.what, 'stopped'); assert.match(handOver(NEXT, r), /may have happened/);
  const e = await doWay({ ...way, after: ['other'] }, ['Pemba', 'Ben'], { hands: fakePage(), site: U, wait: 0 }); assert.equal(e.what, 'unsure'); assert.match(handOver(NEXT, e), /don't do them again/i);
});
