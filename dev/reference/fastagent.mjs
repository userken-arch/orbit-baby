// fastagent.mjs — where is fastagent, and how is its tool server started?
//
// The tool server is one program: `fa mcp`. Looked for in this order:
//   1. ORBIT_BABY_FASTAGENT: the program itself, or a fastagent checkout
//   2. `fa` on PATH
//   3. a checkout next to Orbit's own folder (../fastagent)
// A setting that points at nothing is an error, not a reason to quietly use another copy.
import { homedir } from 'node:os';
import { accessSync, constants, existsSync, statSync, readFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOT_PASSED_ON } from './guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const kind = (p) => { try { const s = statSync(p); return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null; } catch { return null; } };
const runs = (p) => { try { accessSync(p, constants.X_OK); return kind(p) === 'file'; } catch { return false; } };

// → { command, args, from }. Throws, with words for the panel, when there is nothing to start.
export function findFastagent({ env = process.env, platform = process.platform, beside = join(HERE, '../../..', 'fastagent'), warn = console.error } = {}) {
  const exe = platform === 'win32' ? 'fa.exe' : 'fa';
  const program = (command, from) => ({ command, args: ['mcp'], from });
  const checkout = (dir, from) => {
    const built = join(dir, 'rust', 'fa', 'target', 'release', exe);
    if (runs(built)) return program(built, from);
    // Before `fa mcp` there was a Node server, and a checkout may still hold one.
    const old = join(dir, 'mcp-server.mjs');
    if (!existsSync(old)) return null;
    warn(`fastagent: no built fa in ${dir}, so starting its mcp-server.mjs instead. To build fa: cargo build --release --manifest-path "${join(dir, 'rust', 'fa', 'Cargo.toml')}"`);
    return { command: process.execPath, args: [old], from: `${from}, mcp-server.mjs` };
  };

  const set = env.ORBIT_BABY_FASTAGENT;
  if (set) {
    const p = resolve(set);
    const found = kind(p) === 'dir' ? checkout(p, 'ORBIT_BABY_FASTAGENT') : runs(p) ? program(p, 'ORBIT_BABY_FASTAGENT') : null;
    if (found) return found;
    throw new Error(`ORBIT_BABY_FASTAGENT is ${set}, but there is no fastagent program there.`);
  }
  // Absolute entries only: "." on PATH would run whatever the current folder holds.
  for (const dir of (env.PATH || env.Path || '').split(delimiter)) if (isAbsolute(dir) && runs(join(dir, exe))) return program(join(dir, exe), 'PATH');
  const found = checkout(beside, 'the checkout next to Orbit');
  if (found) return found;
  throw new Error('fastagent isn\'t installed, so Orbit can answer but not act. Put its program, fa, on your PATH, or set ORBIT_BABY_FASTAGENT to it.');
}

// What createMcp needs. Looked up at each start, so installing or building fa needs no restart of Orbit.
// FASTAGENT_CHAT off: in Claude mode fastagent starts Orbit with it on, and a second `fa mcp` that inherited it
// would take the chat socket from Claude Code's, leaving the panel talking to itself.
// The browser to work in: what Orbit was started with, then what the person told fastagent (CDP_BASE, or "browser" in its settings),
// and only then the usual port of a browser they started themselves. fastagent's own last resort is another port.
export function browserBase(env = process.env, home = homedir(), platform = process.platform) {
  const folder = platform === 'win32' ? env.APPDATA : env.XDG_CONFIG_HOME || join(home, '.config');
  let set = null; try { set = JSON.parse(readFileSync(join(folder, 'fastagent', 'settings.json'), 'utf8')).browser; } catch {}
  return env.ORBIT_BABY_CDP_BASE || env.CDP_BASE || (typeof set === 'string' && set) || 'http://127.0.0.1:9222';
}
export const fastagentServer = (cdpBase) => ({ command: findFastagent, env: { CDP_BASE: cdpBase, FASTAGENT_CHAT: '0', ...NOT_PASSED_ON } });
