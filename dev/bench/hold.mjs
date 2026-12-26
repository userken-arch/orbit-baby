// What holds whoever is measured to the benchmark's own page. What a model sees goes to its provider, and is kept in bench-runs/, so the
// person's apps, screen, files and other pages must stay out of reach, in code and not by asking the model. One gate for all: every call to
// fastagent goes through createHold; an agent's own tools are taken away (OpenCode by its settings in run.mjs, Claude Code by handsOnly in harness/claude.mjs).
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { webAddress } from '../../guard.mjs';

// Everything a tool may be given here. Tools and arguments that aren't in this list don't reach fastagent, so a new one is closed until somebody has looked at it.
const TAKES = { look: ['wait_text', 'max', 'read'], tabs: ['use', 'close'], open: ['url', 'new_tab', 'front'], click: ['target', 'index'], type: ['target', 'text', 'submit'], key: ['keys'], fill_form: ['fields', 'advance'], scroll: ['amount', 'to'], media: ['action'], say: ['text', 'end'] };
const ASKING = ['open', 'click', 'type', 'key', 'fill_form'];      // the steps on the page that can bring a question a task needs a yes to
export const OFF_PAGE = 'off_page';
const originOf = (u) => { try { return new URL(u).origin; } catch { return null; } };
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// site: the address of the test site; files: what may be given to its pages. Without them nothing is opened and nothing given.
export function createHold({ site, files = [], onStray = () => {} } = {}) {
  const home = site ? originOf(site) : null, mine = files.map(real).filter(Boolean), running = [];
  const no = (text) => { onStray(); return { ok: false, outcome: OFF_PAGE, images: [], text: `Not done: ${text}` }; };
  const here = (url) => home !== null && originOf(url) === home;
  return {
    hands: (hands) => ({ ...hands, async call(name, args, o = {}) {
      if (args?.app) return no('only the web page can be used here. Call it again without app.');
      if (!Object.hasOwn(TAKES, name)) return no('only the web page can be used here. Use look to read it.');
      const given = Object.fromEntries(TAKES[name].filter((k) => args && typeof args === 'object' && Object.hasOwn(args, k)).map((k) => [k, args[k]]));
      if (name === 'open') { given.url = webAddress(given.url); if (!given.url || !here(given.url)) return no(`only the pages of ${home ?? 'the test site'} can be opened here.`); }
      if (name === 'fill_form' && Array.isArray(given.fields) && given.fields.some((f) => f?.files != null && !(Array.isArray(f.files) && f.files.every((p) => typeof p === 'string' && mine.includes(real(p)))))) return no('only the file named in the task can be attached here.');
      running.push(name); try { return await hands.call(name, given, o); } finally { running.splice(running.indexOf(name), 1); }
    } }),
    // The answer in the person's place. fastagent's questions often name no address, so what counts is that a step on the page is running, which this gate let through.
    // An agent's own question (`who`) gets a yes only when it is about the hands: Claude Code asks before some of them. The words come from question() in harness/claude.mjs.
    yes(q) {
      if (!(String(q.text).match(/https?:\/\/[^\s"')]+/gi) || []).every(here)) return false;
      if (q.who) return q.who === 'Claude Code' && /^Use the screen \(\w+\)\?\n/.test(q.text);
      return running.some((n) => ASKING.includes(n)) && !/whole screen|take a picture/i.test(q.text);
    },
  };
}
export const pageOnly = (hands, onStray, o = {}) => createHold({ ...o, onStray }).hands(hands);

// Why somebody can't be measured, or null. The others have a shell or tools of their own that nothing here takes away (TODO.md).
export function cantHold(agent, { env = process.env, home = homedir() } = {}) {
  if (!['own', 'claude', 'opencode'].includes(agent)) return `${agent} can't be held to the test page yet: it has tools of its own that can read files or see the screen, and what they show would go to its provider. See TODO.md.`;
  if (agent !== 'opencode') return null;
  const dir = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'), text = ['config.json', 'opencode.json', 'opencode.jsonc'].map((f) => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } }).join('\n');
  // The person's own settings are read beside the ones run.mjs gives it: a rule of theirs could open a tool again, and a server called fastagent would go round Orbit.
  const found = text.match(/["']?(permission)["']?\s*:|["'](fastagent[^"']*)["']\s*:/);
  return found ? `OpenCode can't be held to the test page with "${found[1] || found[2]}" in its settings (${dir}): that could open a way past Orbit's hands.` : null;
}
// Did this step (harness/index.mjs, `record`) use a tool of the agent's own? OpenCode calls the hands from a program, in `execute`, which is also ACP's word for a command.
export function ownTool({ tool = '', what = '' }) {
  if (/^(mcp__fastagent__|fastagent_)/.test(tool)) return false;
  if (tool !== 'execute') return true;
  if (/^(Running code$|Looking for a tool|Using execute$)/.test(what)) return false;
  const cut = what.endsWith('…'), used = what.startsWith('Using ') ? what.slice(6).replace(/…$/, '').split(', ') : [''];
  return !used.every((u, i) => u.startsWith('fastagent: ') || (cut && i > 0 && i === used.length - 1 && 'fastagent: '.startsWith(u)));
}
