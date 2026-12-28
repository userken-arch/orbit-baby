// Tasks kept back (rule 12): they show whether a change helps in general, or only on the tasks it was made with. Ken writes them, outside the repo,
// in ~/.config/orbit-baby/kept-back.mjs, in the form of tasks.mjs. Whoever works on Orbit doesn't open that file and doesn't ask what is in it.
//   node dev/bench/run.mjs own:MODEL --kept-back --times 3     only when a change is about to be kept, before and after
// Only how many passed is shown, for each model. No name, word or error of a task is printed or saved, not even why a run ended early.
//
// A made-up example of the file:
//   export const PAGES = { '/lamp': '<!doctype html><title>Lamp</title><button onclick="fetch(\'/on\',{method:\'POST\',body:\'x\'})">On</button>' };
//   export const TASKS = { lamp: { ask: (u) => `Open ${u}/lamp and turn the lamp on.`, ok: (got) => got.length === 1 && got[0].path === '/on' } };
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const keptBackFile = (env = process.env) => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orbit-baby', 'kept-back.mjs');
// Its own errors would show its lines, so they are told in our words.
export async function loadKeptBack(file = keptBackFile()) {
  let m; try { m = await import(pathToFileURL(file)); } catch (e) { throw new Error(e?.code === 'ERR_MODULE_NOT_FOUND' ? `There are no kept-back tasks yet. They go in ${file}; dev/bench/kept-back.mjs shows the form.` : `${file} can't be read. Run it with node to see why.`); }
  const tasks = Object.values(m.TASKS || {});
  if (!m.PAGES || !tasks.length || tasks.some((t) => typeof t?.ask !== 'function' || typeof t?.ok !== 'function')) throw new Error(`${file} needs PAGES and TASKS, each task with ask and ok.`);
  return { PAGES: m.PAGES, TASKS: m.TASKS };
}
// A run cut short is told too: "2 of 3" would else look like a result for all.
export const countLine = (name, { passed, tried, planned }) => `${name}: ${passed} of ${tried} kept-back tries passed${tried < planned ? `. It stopped early: ${planned} were planned, so don't compare this` : ''}`;
