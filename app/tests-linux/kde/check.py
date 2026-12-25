# Orbit on KDE Plasma's window manager, used as a person would. Run by ../run.sh kde.
import glob, json, os, re, subprocess, sys, time
from kwin import Input, shot
S = os.path.dirname(os.path.abspath(__file__)); APP = sys.argv[1]; RUN = os.environ['XDG_RUNTIME_DIR']
def check(n, c, more=''): print('PASS' if c else 'FAIL', n, f'  [{more}]' if more != '' else '', flush=True)
def until(f, s=6):
    t = time.time()
    while time.time() - t < s:
        if f(): return True
        time.sleep(.05)
    return False
state = lambda: (json.load(open(f'{RUN}/orbit-baby.state')) if os.path.exists(f'{RUN}/orbit-baby.state') else {})
now = lambda: (state().get('state'), state().get('panel'))
asked = lambda: [json.load(open(f))['messages'] for f in sorted(glob.glob(f'{S}/asked*.json'), key=lambda f: int(re.findall(r'\d+', os.path.basename(f))[0]))]
fa = lambda: open(f'{S}/fa.log').read() if os.path.exists(f'{S}/fa.log') else ''
procs = []
def start(*a, **k): p = subprocess.Popen(a, **k); procs.append(p); return p
try:
    hands = Input(); env = {**os.environ, 'FAKE_FA_LOG': f'{S}/fa.log', 'ORBIT_BABY_BASE_URL': 'http://127.0.0.1:7477', 'STUB_PORT': '7477', 'ORBIT_BABY_API_KEY': 'test', 'ORBIT_BABY_MODEL': 'stub'}
    start('node', f'{S}/stub.mjs', S, env=env); start('wl-copy', '--primary', '--foreground', '0.5% equity, 4-year vesting with a 1-year cliff'); time.sleep(.5)
    orbit = start(APP, env=env, stderr=open(f'{S}/orbit.log', 'w')); run = lambda *a: subprocess.run([APP, *a], env=env, timeout=5)
    check('the orb shows', until(lambda: now() == ('idle', False)), now()); time.sleep(1); shot(f'{S}/0-orb.png')
    hands.click(640, 750); check('a click on the orb opens the panel', until(lambda: now() == ('idle', True)), now()); time.sleep(.8); shot(f'{S}/1-selected.png')
    hands.key('Return'); check('Enter alone asks about the selection', until(lambda: asked() and '1-year cliff' in str(asked()[-1][-1])), str(asked())[-80:]); until(lambda: now()[0] == 'idle'); time.sleep(.5); shot(f'{S}/2-answer.png')
    hands.type('and in kenya'); hands.key('Return'); check('what is typed is sent, with the conversation', until(lambda: len(asked()) == 2 and 'and in kenya' in str(asked()[-1][-1]) and len(asked()[-1]) >= 4), len(asked()))
    until(lambda: now()[0] == 'idle'); hands.key('Escape'); check('Esc closes the panel', until(lambda: now()[1] is False), now())
    run('toggle'); check('the shortcut command opens it', until(lambda: now()[1] is True), now()); time.sleep(.5); hands.click(60, 60); check('a click elsewhere closes it', until(lambda: now()[1] is False), now())
    def do(t): run('toggle'); time.sleep(.8); hands.type(t); hands.key('Return')
    do('open example.com and send it'); check('a task: the panel makes way and the question shows', until(lambda: now() == ('needs-you', False), 10), now()); time.sleep(1.2); shot(f'{S}/3-may-i-open.png')
    check('nothing has been done before the yes', 'open {' not in fa(), fa()[-120:])
    # The question stands just over the orb, Don't and Allow at its lower right: the so a wider question has Allow further right.
    def allow(x):
        before = now(); hands.click(x, 673); return until(lambda: now() != before, 4)
    check('Allow opens the address', allow(690) and until(lambda: 'open {' in fa()), fa()[-120:])
    check('then fastagent asks before Send', until(lambda: now()[0] == 'needs-you', 10), now()); time.sleep(1.2); shot(f'{S}/4-may-i-send.png')
    check('Allow sends, and the task is done', allow(800) and until(lambda: 'answer allow' in fa() and now()[0] == 'done', 10), fa()[-120:]); time.sleep(.5); shot(f'{S}/5-done.png')
    run('toggle'); time.sleep(.8); run('toggle'); time.sleep(.5)
    open(f'{S}/fa.log', 'w').close(); do('open the other one'); check('asked again for the next task', until(lambda: now()[0] == 'needs-you', 10), now())
    orbit.terminate(); check('quitting while it asks: nothing is done', until(lambda: orbit.poll() is not None) and 'open {' not in fa(), fa()[-120:])
finally:
    for p in reversed(procs):
        if p.poll() is None: p.terminate()
    print('END', flush=True)
