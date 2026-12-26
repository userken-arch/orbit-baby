// The whole run of a benchmark task: every word, call and result, to read afterwards why it went as it did. Only the benchmark uses this,
// on its own test pages. Never import it from Orbit itself: what a person types, or their pages show, is not kept (AGENTS.md, rule 5).
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { OFF_PAGE } from './hold.mjs';

// A call that reaches past the test browser, to the person's own apps and screen.
export const offPage = (name, args) => !!args?.app || ['windows', 'screenshot', 'send_screenshot_to_phone'].includes(name);

export function createWhole({ now = Date.now } = {}) {
  let list = [], t0 = now(), off = false;
  const add = (e) => { list.push({ ms: now() - t0, ...e }); };
  return {
    start(ask) { list = []; t0 = now(); off = false; add({ who: 'person', words: ask }); },
    // `words`: the model's last words. After a look past the test pages they can repeat what it saw there.
    end(words) { if (words) add({ who: 'model', ...(off ? { left: 'words' } : { words }) }); return list; },
    // For an agent: what it asks of Orbit's hands, and what it gets. From the first call past the test pages on, only the names are kept.
    hands: (hands) => ({ ...hands, async call(name, args = {}, o = {}) {
      add({ who: 'model', call: name, ...(off ? { left: 'args' } : { args }) }); const away = offPage(name, args);
      const result = (r) => add({ who: 'hands', call: name, ok: !!r.ok, ...(r.outcome ? { outcome: r.outcome } : {}), ...(off ? { left: 'result' } : { result: r.text, ...(r.images?.length ? { pictures: r.images.length } : {}) }) });
      // What the hold refused (hold.mjs) showed nothing.
      try { const r = await hands.call(name, args, o); if (away && r.outcome !== OFF_PAGE) off = true; result(r); return r; } catch (e) { if (away) off = true; result({ ok: false, text: e.message }); throw e; }
    } }),
    // For a model with a key: its words and calls, and the results as it was given them, Orbit's notes included.
    brain: (brain) => ({ ...brain, converse(o) {
      const talk = brain.converse(o);
      return { get usage() { return talk.usage; },
        async next(signal) {
          let r; try { r = await talk.next(signal); } catch (e) { add({ who: 'orbit', error: e.message }); throw e; }
          if (r.text) add({ who: 'model', words: r.text }); for (const c of r.calls) add({ who: 'model', call: c.name, args: c.args });
          if (r.answered) add({ who: 'model', error: 'a call that was cut off or was not valid JSON; nothing ran' });
          return r;
        },
        results(l) { for (const r of l) add({ who: 'hands', ok: !r.isError, result: r.text, ...(r.images?.length ? { pictures: r.images.length } : {}) }); talk.results(l); },
        say(text) { add({ who: 'orbit', words: text }); talk.say(text); } };
    } }),
  };
}
// One line for each try, for the person's eyes alone.
export function keepWhole(file, row) { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); appendFileSync(file, JSON.stringify(row) + '\n', { mode: 0o600 }); }
