// harness/watch.mjs — notices, while a turn runs, that it isn't getting anywhere. Plain rules and no model: it says so, it never stops anything.
//   quiet     nothing has been heard for a while, and no question is open
//   waiting   a question has been open for a while
//   repeated  the same thing has gone wrong twice
//   many      more steps than a small task takes
//   shell     it runs fastagent from the shell, where Orbit can't show its questions
// Each is told once a turn (quiet: once for each silence). words are for the person, on the orb.
import { runsFastagent } from '../../../harness/claude.mjs';

export function createWatch({ onTrouble, quietMs = 30_000, waitMs = 20_000, many = 25 }) {
  const told = new Set(), wrong = new Map(); let timer = null, doing = '', asking = false, steps = 0, over = false;
  const tell = (what, words) => { if (over) return; try { onTrouble({ what, words }); } catch {} };
  const once = (what, words) => { if (!told.has(what)) { told.add(what); tell(what, words); } };
  function arm() {
    clearTimeout(timer); if (over) return;
    timer = setTimeout(() => (asking ? once('waiting', 'Still waiting for your Allow or Don\'t') : tell('quiet', `Nothing new for ${Math.round(quietMs / 1000)} s${doing ? `. Last: ${doing}` : ''}`)), asking ? waitMs : quietMs); timer.unref?.();
  }
  arm();
  return {
    heard(text) { if (text) doing = String(text).replace(/\s+/g, ' ').slice(0, 80); arm(); },
    question(open) { if (open !== asking) { asking = open; arm(); } },
    step(e) {
      steps++; arm();
      if (runsFastagent(String(e.what ?? '').replace(/^Running /, ''))) once('shell', 'It uses fastagent from the shell: its questions show in the corner, not here');
      if (e.ok === false && e.by !== 'refused') { const k = `${e.tool}: ${e.error}`, n = (wrong.get(k) || 0) + 1; wrong.set(k, n); if (n === 2) once('repeated', `The same thing went wrong twice: ${e.error || e.tool || 'a step'}`); }
      if (steps === many) once('many', `${many} steps so far. Stop it if that seems wrong`);
    },
    end() { over = true; clearTimeout(timer); },
  };
}
