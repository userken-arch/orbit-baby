// What the agents did, turn by turn, from the activity log: node dev/steps.mjs [how many turns] [--model part-of-its-name]
import { createLog } from './reference/harness/log.mjs';
const args = process.argv.slice(2), at = args.indexOf('--model'), only = at >= 0 ? args.splice(at, 2)[1] : '', n = Number(args[0]) || 5;
const s = (ms) => (ms === undefined ? '-' : `${(ms / 1000).toFixed(1)}s`).padStart(7);
const turns = new Map();
for (const e of createLog().recent(1e6, { all: true })) if (e.turn && (!only || (e.model || '').includes(only))) { if (!turns.has(e.turn)) turns.set(e.turn, []); turns.get(e.turn).push(e); }
for (const all of [...turns.values()].slice(-n)) {
  const end = all.find((e) => e.kind === 'turn'), steps = all.filter((e) => !e.kind), trouble = all.filter((e) => e.kind === 'trouble'), sum = (k) => steps.reduce((a, e) => a + (e[k] || 0), 0);
  console.log(`\n${new Date(all[0].at).toLocaleString()} · ${all[0].agent} · ${end?.models || end?.model || all[0].model || 'model not known'} · ${end ? `${end.what} in ${s(end.ms).trim()}` : 'no end recorded'} · ${steps.length} steps, ${steps.filter((e) => e.ok === false).length} went wrong`);
  console.log(`  thinking ${s(sum('think')).trim()}, acting ${s(sum('ms')).trim()}, waiting for Allow ${s(sum('waited')).trim()}`);
  if (trouble.length) console.log(`  trouble: ${trouble.map((e) => `${e.what} (after step ${e.step})`).join(', ')}`);
  for (const e of all.filter((x) => x.kind === 'switch')) console.log(`  model changed after step ${e.step}: ${e.from} (${e.what}) → ${e.model}`);
  console.log('    think    act');
  for (const e of steps) console.log(`  ${s(e.think)}${s(e.ms)} ${e.ok === false ? '✗' : ' '} ${e.what.slice(0, 90)}${e.by === 'refused' ? ' [refused]' : ''}${e.error ? `\n                    ${e.error}` : ''}`);
}
if (!turns.size) console.log('No turns recorded yet.');
