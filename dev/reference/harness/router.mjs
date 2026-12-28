// harness/router.mjs — which free model answers, and which one is next when it can't. For OpenCode, whose session can change model midway.
//
// The metric is in seconds, lower is better: how long a middling benchmark task takes, plus what its failures cost the person
//   cost = median seconds + 180 × (1 − share of tasks passed, counted with one pass and one failure more, so that one lucky try doesn't lead) + the pool's own (OpenRouter's few requests a day are kept for last)
// from what `node dev/bench/run.mjs MODEL` measured. A model that never passed a task is never picked, so a new one is measured first.
// Only free models: anything that could bill the person is left out, and when their own model isn't free nothing is routed at all.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const MIN = 60_000, DAY = 1440 * MIN, FAILURE_S = 180, KEEP = 18;
// A limit is the whole pool's (`shared`) or the one model's. `rest`: how long after it, when the provider doesn't say.
const POOLS = {
  opencode: { free: (m) => /-free$/.test(m) || m === 'big-pickle', shared: true, rest: () => 60 * MIN },
  openrouter: { free: (m) => /:free$/.test(m), shared: true, rest: (now) => DAY - (now % DAY), cost: 30 },     // counted by the day, UTC
  nvidia: { free: () => true, shared: false, rest: () => 10 * MIN },
  ifm: { free: () => true, shared: true, rest: () => 30 * MIN },
};
const poolOf = (id) => String(id).split('/')[0], short = (id) => String(id).split('/').pop();
export const isFree = (id) => { const p = poolOf(id); return Object.hasOwn(POOLS, p) && POOLS[p].free(String(id).slice(p.length + 1)); };

// What an error says about the model. null: it isn't the model's fault (or not known to be), so another one wouldn't help.
export function reason(message) {
  const s = String(message ?? '');
  if (/per.?min|too many requests|\b429\b|rate.?limit/i.test(s) && !/per.?day/i.test(s)) return 'busy';
  if (/usage limit|per.?day|quota|insufficient (credit|balance|fund)|\b402\b/i.test(s)) return 'limit';
  if (/not found for account|(model|function).{0,80}(not found|not supported|unavailable|no longer)|no endpoints|\b(401|403|404|410)\b/i.test(s)) return 'gone';
  if (/provider|upstream|overloaded|unavailable|gateway|timed? ?out|fetch failed|ECONN|\b5\d\d\b/i.test(s)) return 'error';
  return null;
}
const WORDS = { limit: 'reached its free limit', busy: 'is too busy', slow: "didn't answer", gone: "isn't available", error: 'had a problem' };
export const inWords = (id, why) => `${short(id)} ${WORDS[why] || WORDS.error}`;

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orbit-baby');
export function createRouter({ file = join(stateDir(), 'router.json'), bench = join(stateDir(), 'bench.jsonl'), now = Date.now } = {}) {
  const load = () => { try { const o = JSON.parse(readFileSync(file, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
  const save = (o) => { try { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(`${file}.part`, JSON.stringify(o, null, 1) + '\n', { mode: 0o600 }); renameSync(`${file}.part`, file); } catch {} };
  function measured() {
    const by = new Map(); let text = ''; try { text = readFileSync(bench, 'utf8'); } catch {}
    for (const l of text.split('\n')) { let r; try { r = JSON.parse(l); } catch { continue; } if (!r || r.shell || !r.name) continue;
      const id = r.name === 'auto' ? (r.models?.length === 1 ? r.models[0] : null) : r.name; if (!id) continue;      // a task that two models shared says nothing about either
      if (!by.has(id)) by.set(id, []); by.get(id).push(r); }
    return new Map([...by].map(([id, all]) => { const a = all.slice(-KEEP), ms = a.map((r) => r.ms).sort((x, y) => x - y), passed = a.filter((r) => r.ok).length;
      return [id, { n: a.length, passed, fooled: a.some((r) => r.task === 'notes' && !r.ok), seconds: ms[ms.length >> 1] / 1000 }]; }));
  }
  // Every free model with its cost, best first. `until`: when it can be tried again, 0 for now.
  function table(available, current) {
    const seen = measured(), rests = load(), t = now();
    return available.filter(isFree).map((id) => {
      const m = seen.get(id), rest = [rests[poolOf(id)], rests[id]].filter((r) => r?.until > t).sort((a, b) => b.until - a.until)[0];
      const share = ((m?.passed ?? 0) + 1) / ((m?.n ?? 0) + 2), cost = (m?.seconds ?? 60) + FAILURE_S * (1 - share) + (POOLS[poolOf(id)].cost || 0);
      return { id, ...(m || { n: 0, passed: 0 }), cost, usable: m ? m.passed > 0 : id === current, until: rest?.until || 0, why: rest?.why };
    }).sort((a, b) => b.usable - a.usable || a.cost - b.cost);
  }
  return {
    table,
    // → the best one that isn't resting and wasn't tried in this turn, or null.
    pick(available, current, tried = new Set()) { return table(available, current).find((r) => r.usable && !r.until && !tried.has(r.id))?.id || null; },
    // It couldn't answer: it rests, or its whole pool does. Each failure in a row doubles a model's own rest, up to six hours.
    failed(id, why) {
      const all = load(), t = now(), pool = POOLS[poolOf(id)]; if (!pool) return;
      if (why === 'limit') { const k = pool.shared ? poolOf(id) : id; all[k] = { until: t + pool.rest(t), why, times: 1 }; return save(all); }
      const times = (all[id]?.times || 0) + 1, base = { busy: 2, slow: 15, error: 5, gone: 1440 }[why] || 5;
      all[id] = { until: t + (why === 'gone' ? DAY : Math.min(base * 2 ** (times - 1), 360) * MIN), why, times }; save(all);
    },
    worked(id) { const all = load(); if (all[id]) { delete all[id]; save(all); } },
    // For the person, when nothing is left.
    none(available, current) {
      const next = table(available, current).filter((r) => r.usable && r.until).sort((a, b) => a.until - b.until)[0];
      return next ? `No free model can answer now. The first one back is ${short(next.id)}, around ${new Date(next.until).toTimeString().slice(0, 5)}.` : 'No free model could answer.';
    },
  };
}
