# Another agent behind the orb, chosen in the panel as a person would: a stand-in agent on a hidden desktop. Usage: brain.py ORBIT FAKE_ACP
import json,os,shlex,shutil,subprocess,sys,threading,time
S=os.path.dirname(os.path.abspath(__file__)); APP,ACP=sys.argv[1:3]; T=S+'/brain'; ok=bad=0
sh=lambda *a,**k: subprocess.run(a,capture_output=True,text=True,timeout=8,**k).stdout
inst=lambda: {i['instance']:i for i in json.loads(sh('hyprctl','instances','-j'))}
def check(n,c,more=''):
    global ok,bad; ok+=bool(c); bad+=not c; print('PASS' if c else 'FAIL',n,f'  [{more}]' if not c else '',flush=True)
def until(f,s=5):
    t=time.time()
    while time.time()-t<s:
        if f(): return True
        time.sleep(.02)
    return False
# Its own mark finds its own desktop: another check may be starting one at the same time.
shutil.rmtree(T,ignore_errors=True); os.makedirs(T+'/bin',0o700); os.makedirs(T+'/home/work'); procs=[]; me=None
sh('hyprctl','eval',f'hl.exec_cmd("env ORBIT_MARK={T} {S}/nest.sh", {{ workspace = "special:orbittest silent", no_initial_focus = true }})')
def mine():
    for i in inst().values():
        try:
            if f'ORBIT_MARK={T}'.encode() in open(f"/proc/{i['pid']}/environ",'rb').read().split(b'\0'): return i
        except OSError: pass
until(mine,10); me=mine()
try:
    env={**os.environ,'HYPRLAND_INSTANCE_SIGNATURE':me['instance'],'WAYLAND_DISPLAY':me['wl_socket'],'VINPUT_EXTENT':'1280x800','GDK_BACKEND':'wayland'}
    time.sleep(.5); h=lambda *a: sh('hyprctl',*a,env=env); h('output','create','headless','OTEST'); time.sleep(.8)
    layers=lambda: sorted((l['w'],l['h'],l['x'],l['y']) for m in json.loads(h('-j','layers') or '{}').values() for lv in m['levels'].values() for l in lv if l['namespace']=='orbit-baby')
    shot=lambda n: subprocess.run(['grim','-o','OTEST',f'{S}/{n}.png'],env=env,timeout=8)
    state=lambda: open(T+'/orbit-baby.state').read() if os.path.exists(T+'/orbit-baby.state') else ''
    kb=subprocess.Popen([S+'/fastd'],env=env,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,text=True); procs.append(kb)
    def keys(c): kb.stdin.write(c+'\n'); kb.stdin.flush(); time.sleep(.3)
    # Only this agent is installed, as far as Orbit can see.
    open(T+'/bin/gemini','w').write(f'#!/bin/sh\nFAKE_LOG={shlex.quote(T+"/acp.log")} exec node {shlex.quote(ACP)} "$@"\n'); os.chmod(T+'/bin/gemini',0o755)
    for p in ('node','env','sh','hyprctl'): os.symlink(shutil.which(p),f'{T}/bin/{p}')
    bus=subprocess.Popen(['dbus-daemon','--session','--nofork','--print-address'],env={**os.environ,'XDG_RUNTIME_DIR':T},stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True); procs.append(bus)
    oenv={k:v for k,v in env.items() if not k.startswith('ORBIT_BABY_') and k!='XDG_CONFIG_HOME'}
    oenv.update(PATH=T+'/bin',HOME=T+'/home',XDG_RUNTIME_DIR=T,WAYLAND_DISPLAY=os.environ['XDG_RUNTIME_DIR']+'/'+me['wl_socket'],DBUS_SESSION_BUS_ADDRESS=bus.stdout.readline().strip(),ORBIT_BABY_FASTAGENT=os.environ['ORBIT_BABY_FASTAGENT'])
    run=lambda *a: subprocess.run([APP,*a],env=oenv,timeout=5); log=lambda: open(T+'/acp.log').read() if os.path.exists(T+'/acp.log') else ''
    over=lambda: next((l for l in layers() if l[0]>100),None)
    def tap(r,u): q=over(); subprocess.run([S+'/vinput2','click',str(q[2]+q[0]-r),str(q[3]+q[1]-u)],env=env,timeout=5)
    def do(t): run('toggle'); time.sleep(.5); keys('type '+t); keys('key Return')
    orb=subprocess.Popen([APP],env=oenv,stderr=open(S+'/brain.log','w')); procs.append(orb); until(layers); time.sleep(.6)
    run('toggle'); until(lambda: any(l[1]>190 for l in layers())); time.sleep(.4); shot('b1-who')
    for _ in range(5): keys('key Tab')
    keys('key space'); shot('b2-chosen'); keys('type ~/nowhere'); keys('key Return'); time.sleep(.3); F=T+'/home/.config/orbit-baby/brain.json'; check('a folder that is not there is refused',not os.path.exists(F))
    for _ in range(9): kb.stdin.write('key BackSpace\n')
    kb.stdin.flush(); time.sleep(.5); keys('type ~/work'); keys('key Return'); check('the agent and its folder are kept',until(lambda: os.path.exists(F)) and json.load(open(F))=={'use':'gemini','folder':T+'/home/work'},open(F).read() if os.path.exists(F) else ''); time.sleep(.5); shot('b3-ready')
    keys('type hello there'); keys('key Return'); check('the panel makes way, and the answer comes',until(lambda:'done' in state(),8),state()); time.sleep(.3); shot('b4-answer'); new_session=next(json.loads(l)['params'] for l in log().splitlines() if json.loads(l).get('method')=='session/new')
    hands=next(x for x in new_session['mcpServers'] if x['name']=='fastagent')
    check('it works in that folder, with the hands',new_session['cwd']==T+'/home/work' and os.path.samefile(hands['command'],APP) and hands['args'][0]=='--orbit-bridge' and os.path.exists(hands['args'][1]))
    do('run it'); check('its question shows over the orb',until(lambda:'needs-you' in state()),state()); time.sleep(1); shot('b5-asks'); tap(60,34); check('Allow reaches it, for once only',until(lambda:'"optionId":"once"' in log()) and until(lambda:'done' in state()),log()[-300:])
    do('run again'); until(lambda:'needs-you' in state()); time.sleep(1); tap(150,34); check("Don't reaches it too",until(lambda:'"optionId":"reject"' in log()),log()[-300:]); until(lambda:'done' in state())
    n=log().count('"optionId":"once"'); do('long change'); until(lambda:'needs-you' in state()); time.sleep(1); shot('b6-part1'); tap(60,34); time.sleep(1.2); shot('b7-part2'); check('Next part allows nothing yet',log().count('"optionId":"once"')==n and 'needs-you' in state(),state())
    tap(60,34); check('Allow under the last part does',until(lambda: log().count('"optionId":"once"')==n+1) and until(lambda:'done' in state()),log()[-300:])
    do('slow one'); until(lambda:'working' in state()); time.sleep(.8); tap(50,over()[1]//2); check('Stop: idle at once, and the agent is told',until(lambda:'idle' in state(),1) and until(lambda:'session/cancel' in log(),3),state()); time.sleep(.5)
    n=log().count('"session/new"'); do('hello again'); until(lambda:'done' in state()); check('one session for all of it',n==1 and log().count('"session/new"')==1)
    pids=[json.loads(l)['started'] for l in log().splitlines() if '"started"' in l]; k=orb.pid; orb.kill(); check('the app is killed outright: no agent is left',until(lambda: not any(os.path.exists(f'/proc/{p}') for p in pids),8),pids)
    check('GTK had nothing to complain of','CRITICAL' not in open(S+'/brain.log').read())
finally:
    for p in reversed(procs):
        if p.poll() is None: p.kill()
    if me: os.kill(int(me['pid']),15)
    print(ok,'passed',bad,'failed')
