# Working together, not Claude going off by itself

Notes from a long hands-on session on 25 December 2026: music, browsing and small desktop jobs,
driven by Claude Code with fastagent. It was not a test of the Orbit app itself. For later.

## The problem

Claude gets a request, runs off, and comes back with a result. Meanwhile the person watches the
screen move, can't tell what is happening, and has to interrupt to steer.

## What went wrong in the session

- **Silence reads as stuck.** Waiting for a song to end, or working through many steps, looked
  like a hang. It had to be interrupted more than once.
- **Too literal.** "I don't hear anything" meant "turn it up", and got a diagnosis of the sound setup.
- **Skipping past the good part.** Asked to scroll a page "for me", Claude jumped long stretches
  to reach the bottom. The point was to watch it, not to arrive.
- **Screen grabs fail often.** fastagent's screenshot returned
  `Wayland: Io error: Resource temporarily unavailable (os error 11)` many times, mostly right
  after a page or workspace change. A retry usually worked.
- **Switching workspaces under the person.** Grabbing the browser meant moving their view there.

## What worked

- Short requests with an obvious result: play, pause, volume, open this.
- Ending with one clear choice ("want me to play that one?").
- Saying plainly what couldn't be found or confirmed.

## Ideas, in the order I'd try them

1. **Say the next step on the orb before doing it**, in a few words, with Stop next to it.
2. **Never go quiet.** Any wait over a few seconds shows what it is waiting for. Waits can be
   cancelled by typing something else.
3. **Two modes the person can see: "Do it" and "Do it with me".** The second goes one step at a
   time at a watching pace, and pauses at forks.
4. **Hand the turn back.** When there is a choice of taste (which song, which result), show two or
   three options and let the person pick.
5. **Let the person take over mid-task.** If they click or type, stop, look at what changed, and
   carry on from there.
6. **Know what "this" means.** Read the window and tab the person is on at the moment they ask.
7. **Plain commands for the common things** (volume, play, pause, workspaces), with no model, so
   they are instant and cost nothing.

## Small jobs to start with

- [x] fastagent's screenshot error 11: cause found and fixed (25 December). It treated "nothing to read yet" from Wayland as a failure. See fastagent's HANDOFF.md.
- [ ] Try idea 2 in the orb.
- [ ] Sketch how "Do it with me" would look, before building it.

## Questions for you

- Should "with me" be the default, or something you switch on?
- How much talking is too much?
