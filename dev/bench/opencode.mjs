import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export const permission = { '*': 'deny', execute: 'allow', 'fastagent*': 'allow' };
const expected = Object.entries(permission).map(([action, effect]) => ({ action, resource: '*', effect }));
const system = '/etc/opencode';

const unverified = (why) => new Error(`Orbit could not verify OpenCode’s benchmark tools (${why}). Use a verified OpenCode setup before measuring.`);

export function verifyOpencode(command, { cwd, env }) {
  if (!command || process.platform !== 'linux') throw unverified('the checked Linux CLI is unavailable');
  const run = (args) => execFileSync(command, args, { cwd, env, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });
  let entries, version, sources;
  try {
    // The diagnostic reports config documents, but the managed directory can also load agents and plugins.
    entries = readdirSync(system);
  } catch (error) {
    if (error.code !== 'ENOENT') throw unverified('the system settings directory is unreadable');
  }
  if (entries?.length) throw unverified('system-managed settings are present');
  try { version = run(['--version']).trim(); } catch { throw unverified('the version check failed'); }
  // This combination of CLI, config sources and permission rules was checked at the provider.
  if (version !== 'opencode v2.5.0') throw unverified('this CLI version has not been checked');
  // --standalone: a private server, not the background service the temp profile cannot discover.
  try { sources = JSON.parse(run(['debug', 'config', '--standalone'])); } catch { throw unverified('the config diagnostic failed'); }
  if (!Array.isArray(sources)) throw unverified('the config diagnostic has an unknown format');
  const directories = new Set([system, join(env.XDG_CONFIG_HOME, 'opencode')]);
  const documents = sources.filter((source) => source?.type !== 'directory' || !directories.has(source.path));
  const [config] = documents, rules = config?.info?.permissions;
  if (documents.length !== 1 || config?.type !== 'document' || config.path !== env.OPENCODE_CONFIG ||
      !Array.isArray(rules) || rules.length !== expected.length ||
      !expected.every(({ action, resource, effect }, i) =>
        rules[i]?.action === action && rules[i]?.resource === resource && rules[i]?.effect === effect)) {
    throw unverified('the config sources or permissions differ from the benchmark');
  }
}
