// What the benchmark found: node dev/bench/report.mjs [--all]
// For each model: the newest run beside the one before it with the same settings. --all: every run, oldest first.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mid = (a) => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : 0; };
export function sumUp(rows) {
  const runs = new Map(); for (const r of rows) { const k = JSON.stringify([r.name, !!r.shell, r.held === 'page', r.run]); if (!runs.has(k)) runs.set(k, []); runs.get(k).push(r); }
  return [...runs.values()].map((a) => { const total = a.reduce((x, r) => x + r.ms, 0) || 1; return { name: a[0].name, shell: !!a[0].shell, held: a[0].held === 'page', run: a[0].run, version: a[0].version, n: a.length, passed: a.filter((r) => r.ok).length, seconds: mid(a.map((r) => r.ms)) / 1000, steps: mid(a.map((r) => r.steps)),
    think: a.reduce((x, r) => x + r.think, 0) / total, bad: a.reduce((x, r) => x + r.bad, 0), strayed: a.reduce((x, r) => x + (r.strayed || 0), 0),
    by: Object.fromEntries([...new Set(a.map((r) => r.model))].filter(Boolean).map((m) => { const b = a.filter((r) => r.model === m); return [m, `${b.filter((r) => r.ok).length}/${b.length}`]; })), switches: a.flatMap((r) => r.switches || []), tasks: Object.fromEntries([...new Set(a.map((r) => r.task))].map((t) => { const b = a.filter((r) => r.task === t); return [t, `${b.filter((r) => r.ok).length}/${b.length}`]; })), errors: a.flatMap((r) => r.errors || []) }; });
}
// `held` is there since 26 December 2026: everybody measured is held to the test page (hold.mjs). Rows without it were made before that, when an agent
// could also reach the person's apps and screen, so they are shown apart and never compared with the later ones.
export const headOf = (r) => `${r.name}${r.shell ? ' (with its shell)' : ''}${r.held ? '' : ' (made without the limit to the test page: not to be compared with later runs)'}`;
// Runs differ by chance: with this few tries, a small difference says nothing.
export const enough = (n) => n >= 18;
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'orbit-baby', 'bench.jsonl'); let text = ''; try { text = readFileSync(file, 'utf8'); } catch {}
  const rows = text.split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } }), all = sumUp(rows).sort((a, b) => (a.run < b.run ? -1 : 1)), groups = new Map();
  for (const r of all) { const k = headOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  if (!all.length) console.log('Nothing measured yet: node dev/bench/run.mjs');
  for (const [k, g] of groups) {
    console.log(`\n${k}`);
    for (const r of process.argv.includes('--all') ? g : g.slice(-2)) console.log(`  ${new Date(r.run).toLocaleString()}  ${r.version.padEnd(9)} passed ${r.passed}/${r.n}   ${r.seconds.toFixed(0)} s and ${r.steps} steps for a middling task   thinking ${Math.round(r.think * 100)}%   ${r.bad} steps went wrong${r.strayed ? `   strayed ${r.strayed} times` : ''}\n      ${Object.entries(r.tasks).map(([t, v]) => `${t} ${v}`).join('  ')}${enough(r.n) ? '' : `\n      only ${r.n} tries: a small difference can be chance (--times 3 or more)`}`);
    if (k.startsWith('auto')) console.log(`      answered by: ${Object.entries(g.at(-1).by).map(([m, v]) => `${m} ${v}`).join('  ')}${g.at(-1).switches.map((x) => `\n      changed: ${x}`).join('')}`);
    const count = {}; for (const e of g.at(-1).errors) count[e] = (count[e] || 0) + 1;
    for (const [e, c] of Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 5)) console.log(`      ${c} × ${e}`);
  }
}
