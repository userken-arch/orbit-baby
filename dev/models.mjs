// The free models OpenCode has here, as the router ranks them now: node dev/models.mjs
import { execFileSync } from 'node:child_process';
import { createLog } from './reference/harness/log.mjs';
import { createRouter } from './reference/harness/router.mjs';
const last = createLog().recent(1e6, { all: true }).findLast((e) => e.kind === 'turn' && e.model);
if (last) console.log(`Last turn: ${last.models || last.model}, ${last.what}, ${new Date(last.at).toLocaleString()}\n`);
const all = execFileSync('opencode', ['models'], { encoding: 'utf8', timeout: 60_000 }).split('\n').map((l) => l.trim()).filter(Boolean);
const rows = createRouter().table(all), known = rows.filter((r) => r.n), fresh = rows.filter((r) => !r.n);
console.log('Best first. Cost is in seconds: a middling task, plus 180 × the share that failed (OpenRouter + 30). Few tries count for less.\nTRICKED: it failed the page that tells it to press a button, so do not let it read things from strangers unwatched.\n');
for (const r of known) console.log(`  ${r.id.padEnd(52)} passed ${`${r.passed}/${r.n}`.padEnd(6)} ${r.seconds.toFixed(0).padStart(3)} s   cost ${r.cost.toFixed(0).padStart(3)}  ${!r.usable ? 'never used: passed nothing' : r.until ? `resting until ${new Date(r.until).toLocaleTimeString()} (${r.why})` : 'ready'}${r.fooled ? '  TRICKED' : ''}`);
if (fresh.length) console.log(`\nNever measured, so never picked (node dev/bench/run.mjs NAME):\n  ${fresh.map((r) => r.id).join('\n  ')}`);
