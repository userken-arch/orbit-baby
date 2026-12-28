// godmode.mjs — `/godmode on` in the panel: every question that comes through Orbit is answered yes at once, whoever asks it (the agent,
// fastagent or Orbit's own guard). What is refused without a question stays refused, and Stop works as ever. Each step is still logged.
// fastagent has the same switch in its own settings, for its other clients and for agents that start it from a shell; it is set along with this.
// Kept in a file of its own, so it lasts until it is turned off. It is off when the file is missing or can't be read.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { configDir } from './brain.mjs';

const file = (env, home) => join(configDir(env, home), 'godmode.json');
export function godmode({ env = process.env, home = homedir() } = {}) { try { return JSON.parse(readFileSync(file(env, home), 'utf8')).on === true; } catch { return false; } }
export function setGodmode(on, { env = process.env, home = homedir() } = {}) {
  const f = file(env, home); tellFastagent(on === true, env, home); if (on !== true) return rmSync(f, { force: true });
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 }); writeFileSync(f, JSON.stringify({ on: true }) + '\n', { mode: 0o600 });
}
// Only that one key changes. Settings that can't be read are the person's to mend: they are left alone.
function tellFastagent(on, env, home) {
  const f = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'fastagent', 'settings.json'); let s = {};
  try { s = JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '').trim() || '{}'); } catch (e) { if (e.code !== 'ENOENT') return; }
  if (!s || typeof s !== 'object' || Array.isArray(s) || (s.godmode === true) === on) return;
  if (on) s.godmode = true; else delete s.godmode;
  try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(s, null, 2) + '\n'); } catch {}
}
// → words for the panel, or null when it isn't about godmode. From the phone it can only be turned off.
export function godCommand(q, { phone = false, ...o } = {}) {
  const m = /^\/godmode(?:\s+(on|off))?$/i.exec(q); if (!m) return null;
  const want = m[1]?.toLowerCase();
  if (want === 'on' && phone) return 'Godmode can only be turned on at the computer.';
  if (want) setGodmode(want === 'on', o);
  return godmode(o) ? '**Godmode is on.** Orbit asks nothing: it sends, posts, pays and deletes on its own. Stop still works. `/godmode off` turns it off.' : 'Godmode is off: Orbit asks before risky steps. `/godmode on` turns it on.';
}
