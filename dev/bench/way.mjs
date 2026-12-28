// A way of doing something that worked, kept with its blanks marked, and done again with another example (docs/memory.md, "The first test").
// Only the benchmark uses this, on its own test pages. It is a try and not Orbit's memory: Ken sees the result before anything more is built.
import { createHash } from 'node:crypto';
import { personSaidNo } from '../reference/agent.mjs';

const ACTS = new Set(['open', 'click', 'type', 'key']), ONLY_LOOKS = new Set(['look', 'say']);      // any other tool: no way is kept
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flat = (s) => String(s).trim().replace(/\s+/g, ' ');
const whole = (v, flags = 'gu') => new RegExp(`(?<![\\p{L}\\p{N}])${esc(v)}(?![\\p{L}\\p{N}])`, flags);
const mark = (s, values) => values.map((v, i) => [v, i + 1]).sort((a, b) => b[0].length - a[0].length).reduce((t, [v, i]) => t.replace(whole(v), `{${i}}`), s);
const fill = (s, values, site) => s.replace(/\{(site|\d+)\}/g, (_, k) => (k === 'site' ? site : values[k - 1]));
// The controls of a look: [{ n, role, label }]. What the page says beside them is never taken along.
export const controls = (look) => String(look).split('\n').map((l) => l.match(/^\s*\[(\d+)\] ([\w ]+?) "(.*)"/)).filter(Boolean).map((m) => ({ n: Number(m[1]), role: m[2], label: m[3] }));
// How the controls stood, as short prints: enough to see that something changed, without keeping what was there.
const prints = (list, values) => list.map((c) => createHash('sha256').update(`${c.role} ${mark(c.label, values)}`).digest('hex').slice(0, 12)).sort();
const without = (a, b) => { const left = [...b]; return a.filter((x) => { const i = left.indexOf(x); if (i >= 0) left.splice(i, 1); return i < 0; }); };

// Goes between the loop and the hands and writes down what worked. It adds no look of its own: that would renumber the page under the model.
export function watched(hands) {
  const steps = []; let seen = null, max = 60, odd = '', fresh = false;
  return {
    run: () => ({ steps, odd, after: fresh ? { list: seen, max } : null }),
    hands: { ...hands, async call(name, args = {}, o = {}) {
      const before = seen, most = max, r = await hands.call(name, args, o);
      if (name === 'look' && r.ok && !args.app && !args.read) { seen = controls(r.text); max = args.max ?? 60; fresh = true; }
      else if (r.ok && !ONLY_LOOKS.has(name)) {
        fresh = false; if (!ACTS.has(name) || args.app) odd ||= name;
        else { const same = before?.filter((c) => (typeof args.target === 'number' ? c.n === args.target : c.label === args.target)) || []; steps.push({ name, args, on: same.length === 1 ? same[0] : null, seen: before, max: most }); }
      }
      return r;
    } },
  };
}

// → { way } or { why }: it can't be kept. Call it only for a run that a check found right.
export function keepWay({ request, site, steps, odd, after }) {
  const no = (why) => ({ why }), said = flat(request); if (odd) return no(`it used ${odd}`); if (!steps.length) return no('there were no steps'); if (/[{}]/.test(said)) return no('the request has { or } in it');
  const values = [], blank = (v) => { if (!values.includes(v)) values.push(v); };
  for (const s of steps) {
    if (s.name === 'type') {
      if (/passw|passcode|\bpin\b|secret/i.test(`${s.on?.role} ${s.on?.label}`)) return no('it typed into a password field');
      if (!s.args.text || !whole(s.args.text, 'u').test(said)) return no("it typed something that isn't in the request, so nobody could fill it in next time"); blank(s.args.text);
    } else if (s.name === 'click' && s.on?.label && whole(s.on.label, 'u').test(said)) blank(s.on.label);
    if (s.name === 'click' || (s.name === 'type' && s.args.target != null)) { if (!s.on) return no(`it isn't clear by name what a ${s.name} went to`); if (s.seen.filter((c) => c.role === s.on.role && c.label === s.on.label).length > 1) return no('two controls had the same name'); }
  }
  const plain = (t) => mark(t.split(site).join('{site}'), values), kept = plain(said), out = [];
  for (const s of steps) {
    const { target, text, url, x, y, index, ...rest } = s.args; if (x != null || y != null || index != null) return no('it clicked at a place and not on a name');
    if (url && !kept.includes(plain(url))) return no("it opened an address that isn't in the request");
    out.push({ do: s.name, ...(s.on ? { on: { role: s.on.role, label: mark(s.on.label, values) } } : {}), args: { ...rest, ...(url ? { url: plain(url) } : {}), ...(text ? { text: mark(text, values) } : {}) }, ...(s.name !== 'open' && s.seen ? { seen: prints(s.seen, values), max: s.max } : {}) });
  }
  // Only the shape of each blank: how many words, a capital, a number, a mail address.
  return { way: { v: 1, request: kept, blanks: values.map(shape), steps: out, ...(after ? { after: prints(after.list, values), max: after.max } : {}) } };
}
const shape = (v) => `${v.split(' ').length}${/^\p{Lu}/u.test(v) ? 'A' : ''}${/^\d/.test(v) ? '1' : ''}${v.includes('@') ? '@' : ''}`;

// Is this the same request with other details? → the values for the blanks, or null. Every other word has to be the same: in doubt it is
// worked out afresh, which costs seconds, where a wrong match can do harm. Other wordings need a model, and are not tried here.
export function fits(way, request, site) {
  const W = "[\\p{L}\\p{N}][\\p{L}\\p{N}'’@+_-]*(?:[.:][\\p{L}\\p{N}]+)*", met = new Set();
  const re = way.request.split(/(\{(?:site|\d+)\})/).map((p) => { const k = p.match(/^\{(site|\d+)\}$/)?.[1]; if (!k) return esc(p); if (k === 'site') return esc(site); if (met.has(k)) return `\\k<b${k}>`; met.add(k); return `(?<b${k}>${Array(parseInt(way.blanks[k - 1], 10)).fill(W).join(' ')})`; }).join('');
  const m = flat(request).match(new RegExp(`^${re}$`, 'u')); if (!m) return null;
  const values = way.blanks.map((_, i) => m.groups?.[`b${i + 1}`]);
  return values.every((v, i) => v && shape(v) === way.blanks[i]) ? values : null;
}

// Does the steps, and before each one checks that the page stands as it did. → { what, did, step, why, tried }
//   done: to the end, and the page looks as it did then.  unsure: to the end, but it doesn't.  stopped: for the model to go on.  refused: the person said no, and nobody goes on.
export async function doWay(way, values, { hands, site, signal, wait = 2000 }) {
  const did = [], told = (s) => `${s.do}${s.on ? ` "${fill(s.on.label, values, site)}"` : ''}`;
  const out = (what, step, why, tried = false) => ({ what, did, ...(step ? { step: told(step) } : {}), ...(why ? { why } : {}), tried });
  // Looks until it is as expected, or the time is up: a page may still be loading.
  const stands = async (want, max, loose) => { for (const end = Date.now() + wait; ;) {
    const r = await hands.call('look', { max }, { signal }), list = r.ok ? controls(r.text) : [], now = prints(list, values), gone = without(want, now), more = without(now, want);
    // Where a blank is chosen from a list, one other choice trades places with it.
    if (r.ok && (loose ? gone.length === more.length && gone.length <= 1 : !gone.length && !more.length)) return { ok: true, list };
    if (signal?.aborted || Date.now() >= end) return { ok: false, list }; await new Promise((ok) => setTimeout(ok, 150));
  } };
  for (const s of way.steps) {
    let target; if (signal?.aborted) return out('refused', s, 'Stopped.');
    if (s.seen) {
      const p = await stands(s.seen, s.max, /^\{\d+\}$/.test(s.on?.label || '')); if (!p.ok) return out('stopped', s, 'the page is not as it was when this worked');
      if (s.on) { const label = fill(s.on.label, values, site), same = p.list.filter((c) => c.role === s.on.role && c.label === label); if (same.length !== 1) return out('stopped', s, 'what it needs is not there'); target = same[0].n; }
    } else if (s.do !== 'open') return out('stopped', s, 'nothing says how the page should stand here');
    const args = Object.fromEntries(Object.entries(s.args).map(([k, v]) => [k, typeof v === 'string' ? fill(v, values, site) : v]));
    let r; try { r = await hands.call(s.do, { ...args, ...(target ? { target } : {}) }, { signal }); } catch (e) { r = { ok: false, outcome: signal?.aborted ? 'cancelled' : null }; }
    if (!r.ok) return personSaidNo(r) || r.outcome === 'cancelled' ? out('refused', s, 'The person did not allow it.') : out('stopped', s, 'the step failed', true);
    did.push(told(s));
  }
  return way.after && (await stands(way.after, way.max)).ok ? out('done') : out('unsure', null, 'the page does not look as it did at the end');
}

// What the model is told when it takes over: the request, what is done already, and where it stopped. No word of the page.
export const handOver = (request, r) => `${request}

A kept way began this in the browser. Done already: ${r.did.join(', ') || 'nothing'}.
${r.what === 'unsure' ? "All its steps are done, but the page doesn't look as expected. Look first and check whether the request is met. Don't do them again unless the page shows that they had no effect."
    : `It stopped at: ${r.step}, because ${r.why}. ${r.tried ? 'That step may have happened: check before you repeat it. ' : 'That step was not done. '}Look first, then go on from there; do only what the request asks for.`}`;
