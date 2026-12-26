// The benchmark's side for a model with a key (Orbit's own loop, agent.mjs), without the person's own key: it is never looked for.
//   ORBIT_BENCH_KEY=… node dev/bench/run.mjs own:MODEL       a provider's key; without :MODEL, the model Orbit takes for that key
//   ORBIT_BENCH_URL=http://127.0.0.1:11434/v1 node dev/bench/run.mjs own:MODEL       a server of one's own, with or without a key
import { runAgent } from '../../agent.mjs';
import { pickProvider } from '../../brain.mjs';
import { askingFirst } from '../../guard.mjs';
import { wrong } from '../../harness/steps.mjs';
import { offPage } from './whole.mjs';

export const isOwn = (name) => name === 'own' || name.startsWith('own:');
// Takes the key out of the environment too, so that no program started later gets it.
export function takeKey(env = process.env) {
  const key = (env.ORBIT_BENCH_KEY || '').trim(), url = (env.ORBIT_BENCH_URL || '').trim().replace(/\/$/, ''); delete env.ORBIT_BENCH_KEY; delete env.ORBIT_BENCH_URL;
  return { key, url };
}
export function modelFor(name, { key, url }) {
  const model = name.slice(4);
  if (!key && !url) throw new Error("own needs a key made for testing in ORBIT_BENCH_KEY, or a server in ORBIT_BENCH_URL. Orbit's saved key isn't used.");
  if (url && !model) throw new Error('with ORBIT_BENCH_URL, say which model: own:MODEL');
  if (!key) return { name: 'custom', kind: 'openai', baseUrl: url, model, key: '' };
  return pickProvider({ ...(url ? { ORBIT_BABY_BASE_URL: url } : {}), ...(model ? { ORBIT_BABY_MODEL: model } : {}) }, key);
}
// The key or its provider stopped it, not the model: the run ends there, as with the agents.
export const outOfReach = (error) => /used up|allows only so much|rate-limited|no credit left|key was refused|Couldn't reach the model/i.test(error || '');

// Only the test browser. The person's apps and screen are out, in code: what they show would go to the model's provider, and be kept.
export const pageOnly = (hands, onStray = () => {}) => ({ ...hands, async call(name, args = {}, o = {}) {
  if (offPage(name, args)) { onStray(); return { ok: false, outcome: null, images: [], text: 'Not done: only the web page can be used here. Call it again without app.' }; }
  return hands.call(name, args, o);
} });

// One task → { text, undone, what, steps, bad, think, act, errors, usage }, as run.mjs needs them. Questions go to `send` and are answered through hands.answer.
export async function ownTurn({ text, hands, brain, signal, send, onStray }) {
  const steps = []; hands.listen((question) => send({ type: 'question', question }));
  try {
    const out = await runAgent({ goal: text, hands: pageOnly(askingFirst(hands), onStray), brain, signal, onStep: (s) => { if (!s.running && !['done', 'give_up'].includes(s.tool)) steps.push(s); } })
      .catch((e) => ({ status: signal.aborted ? 'stopped' : 'failed', error: e.message }));
    const sum = (k) => (out.timing || []).reduce((a, x) => a + x[k], 0), done = out.status === 'done';
    return { ...(done ? { text: out.summary || '' } : { undone: out.error || 'It could not be done.' }), what: done ? 'answered' : out.status,
      steps: steps.length, bad: steps.filter((s) => !s.ok).length, think: sum('think'), act: sum('act'), errors: steps.filter((s) => !s.ok).map((s) => `${s.tool}: ${wrong(s.result)}`), usage: out.usage };
  } finally { hands.listen(null); }
}
