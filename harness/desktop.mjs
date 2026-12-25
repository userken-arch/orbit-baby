// harness/desktop.mjs — desktop commands that only look or switch workspace, so Claude Code runs them without a question.
// Each rule is a whole command with no wildcard: on Hyprland `dispatch` takes Lua, which can also start programs.
const LOOKS = ['activeworkspace', 'activewindow', 'workspaces', 'clients', 'monitors'].flatMap((w) => [`hyprctl ${w}`, `hyprctl ${w} -j`]);
const GOES = Array.from({ length: 10 }, (_, i) => `hyprctl dispatch 'hl.dsp.focus({ workspace = ${i + 1} })'`);

// → { allow, hint } for this desktop. Only Hyprland so far.
export function desktop(env = process.env) {
  if (!env.HYPRLAND_INSTANCE_SIGNATURE) return { allow: [], hint: '' };
  return {
    allow: [...LOOKS, ...GOES].map((c) => `Bash(${c})`),
    hint: `This is Hyprland with Lua dispatch. These run without asking the person when written exactly so: ${LOOKS.join(', ')}; and to switch workspace (1 to 10): ${GOES[0]}. Use them as written, without variables or scripting around them.`,
  };
}
