import json,os,subprocess,sys,time,glob
S=os.path.dirname(os.path.abspath(__file__)); APP=sys.argv[1]; T=S+'/run'; RUN=T
sh=lambda *a,**k: subprocess.run(a,capture_output=True,text=True,timeout=8,**k).stdout
inst=lambda: {i['instance']:i for i in json.loads(sh('hyprctl','instances','-j'))}
ok=bad=0
def check(n,c,more=''):
    global ok,bad; ok+=bool(c); bad+=not c; print('PASS' if c else 'FAIL',n,f'  [{more}]' if more!='' else '',flush=True)
def until(f,s=4):
    t=time.time()
    while time.time()-t<s:
        if f(): return round((time.time()-t)*1000)
        time.sleep(.02)
front=sh('hyprctl','-j','activewindow'); front=json.loads(front or '{}').get('address'); old=inst(); procs=[]
import threading
seen=[]; quit_=threading.Event()
def watch():
    while not quit_.is_set():
        w=json.loads(sh('hyprctl','-j','activewindow') or '{}'); k=(w.get('class'),(w.get('workspace') or {}).get('name'))
        if not seen or seen[-1][1]!=k: seen.append((time.strftime('%H:%M:%S'),k))
        time.sleep(.25)
threading.Thread(target=watch,daemon=True).start()
# Its own mark finds its own desktop: brain.py starts one at the same time.
def mine():
    for i in inst().values():
        try:
            if f'ORBIT_MARK={T}'.encode() in open(f"/proc/{i['pid']}/environ",'rb').read().split(b'\0'): return i
        except OSError: pass
sh('hyprctl','eval',f'hl.exec_cmd("env ORBIT_MARK={T} {S}/nest.sh", {{ workspace = "special:orbittest silent", no_initial_focus = true }})')
until(mine,10); me=mine(); new=me['instance']
try:
    env={**os.environ,'HYPRLAND_INSTANCE_SIGNATURE':new,'WAYLAND_DISPLAY':me['wl_socket'],'VINPUT_EXTENT':'1280x800','ORBIT_BABY_BASE_URL':'http://127.0.0.1:7476','ORBIT_BABY_API_KEY':'test','ORBIT_BABY_MODEL':'stub','GDK_BACKEND':'wayland'}
    h=lambda *a: sh('hyprctl',*a,env=env); hj=lambda w: json.loads(h('-j',w) or 'null'); time.sleep(.5); print('output:',h('output','create','headless','OTEST').strip()); time.sleep(.8)
    layers=lambda: sorted((l['w'],l['h'],l['x'],l['y']) for m in hj('layers').values() for lv in m['levels'].values() for l in lv if l['namespace']=='orbit-baby')
    shot=lambda n: subprocess.run(['grim','-o','OTEST',f'{S}/{n}.png'],env=env,timeout=8)
    import re; state=lambda: re.sub(r',"pid":\d+','',open(f'{RUN}/orbit-baby.state').read().strip()) if os.path.exists(f'{RUN}/orbit-baby.state') else None
    kb=subprocess.Popen([f'{S}/fastd'],env=env,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,text=True); procs.append(kb)
    def keys(c): kb.stdin.write(c+'\n'); kb.stdin.flush(); time.sleep(.35)
    import shutil; shutil.rmtree(T,ignore_errors=True); os.makedirs(T,0o700)
    bus=subprocess.Popen(['dbus-daemon','--session','--nofork','--print-address'],env={**os.environ,'XDG_RUNTIME_DIR':T},stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True); procs.append(bus)
    oenv={**env,'DBUS_SESSION_BUS_ADDRESS':bus.stdout.readline().strip(),'XDG_RUNTIME_DIR':T,'WAYLAND_DISPLAY':os.environ['XDG_RUNTIME_DIR']+'/'+me['wl_socket'],'HOME':S+'/home','XDG_CONFIG_HOME':S+'/home/.config','ORBIT_CHAT':'1','ORBIT_TEST_DIR':T,'FAKE_FA_LOG':T+'/fa.log'}
    run=lambda *a: subprocess.run([APP,*a],env=oenv,timeout=5,capture_output=True,text=True)
    for f in glob.glob(S+'/asked*.json'): os.remove(f)
    procs.append(subprocess.Popen(['node',S+'/stub.mjs',S])); procs.append(subprocess.Popen(['foot','-e','sleep','300'],env=env,stderr=subprocess.DEVNULL)); until(lambda: hj('activewindow'))
    had=hj('activewindow').get('class'); wl=subprocess.Popen(['wl-copy','--primary','--foreground','0.5% equity, 4-year vesting with a 1-year cliff'],env=env); procs.append(wl); time.sleep(.3)
    orb=subprocess.Popen([APP],env=oenv,stderr=open(S+'/orbit.log','w')); procs.append(orb); check('the orb shows',until(layers) is not None,layers()); time.sleep(.6)
    check('state file says idle',state()=='{"state":"idle","panel":false}',state())
    x,y=layers()[0][2]+32,layers()[0][3]+32; subprocess.run([S+'/vinput2','click',str(x),str(y)],env=env,timeout=5); check('a click on the orb opens the panel',until(lambda: any(l[0]>300 for l in layers())) is not None,layers()); time.sleep(.5); shot('1-selected')
    check('state file: panel open',state()=='{"state":"idle","panel":true}',state()); keys('key Return'); check('state goes to working',until(lambda:'working' in (state() or ''),2) is not None,state())
    check('…and back when the answer is there',until(lambda:'idle' in (state() or ''),6) is not None,state()); time.sleep(.3); shot('2-answer'); check('the panel grew to show all of the answer',layers()[-1][1]>190,layers())
    q=json.load(open(S+'/asked1.json'))['messages'][-1]['content']; q=q if isinstance(q,str) else q[0]['text']; check('Enter alone asks to explain the selection','Explain this' in q and '1-year cliff' in q,q[:90])
    keys('type and in Kenya?'); keys('key Return'); time.sleep(2); a=json.load(open(S+'/asked2.json'))['messages']; check('a second question carries on the conversation, same text',len(a)>=4 and 'and in Kenya?' in str(a[-1]),len(a))
    keys('key Escape'); time.sleep(.3); check('Esc closes; the window before has the keyboard',all(l[0]<100 for l in layers()) and hj('activewindow').get('class')==had,had)
    run('toggle'); time.sleep(.7); shot('3-again'); keys('type plain question'); keys('key Return'); time.sleep(.1); keys('key Escape'); s=state(); check('closed while it answers: the orb works on',s=='{"state":"working","panel":false}',s)
    check('…then says done',until(lambda:'done' in (state() or ''),5) is not None,state()); q=str(json.load(open(S+'/asked3.json'))['messages'][-1]); check('text already asked about is not sent again by itself','selected' not in q,q[:80])
    run('toggle'); time.sleep(.5); shot('4-waiting'); check('…and the answer is there on opening',state()=='{"state":"idle","panel":true}'); run('toggle'); time.sleep(.2)
    away=lambda x=20,y=20: subprocess.run([S+'/vinput2','move',str(x),str(y)],env=env,timeout=5)
    def pick(t):
        global wl
        w=subprocess.Popen(['wl-copy','--primary','--foreground',t],env=env); procs.append(w); time.sleep(.3)
    asked=lambda: json.load(open(sorted(glob.glob(S+'/asked*.json'),key=lambda f:int(re.findall(r'\d+',f.split('/')[-1])[0]))[-1]))['messages']; last=lambda: str(asked()[-1]['content'])
    def say(t): open(S+'/answer.txt','w').write(t)
    width=lambda: max(l[0] for l in layers()); kid=lambda: sh('pgrep','-P',str(orb.pid)).split(); idle=lambda s=8: until(lambda:'working' not in (state() or ''),s)
    away(); pick('mouse far away'); run('toggle'); time.sleep(.5); keys('key Return'); idle(); check('by shortcut, mouse elsewhere: the selection is seen and sent','mouse far away' in last(),last()[-60:]); shot('6-keeps'); check('…with the conversation so far',len(asked())>4,len(asked()))
    print('  sheet:',[(l['w'],l['h']) for m in hj('layers').values() for lv in m['levels'].values() for l in lv if 'away' in l['namespace']]); away(200,300); away(900,200); time.sleep(.3); keys('type x'); check('moving the mouse away keeps the panel and the keyboard',width()>100); keys('key BackSpace')
    subprocess.run([S+'/vinput2','click','100','100'],env=env,timeout=5); time.sleep(.4); check('a click elsewhere closes it and gives the keyboard back',width()<100 and hj('activewindow').get('class')==had); 
    pick('two   '+'word '*6000); run('toggle'); time.sleep(.5); check('a long selection keeps the panel its width',width()==640,layers()); shot('7-long')
    say('Use `*.rs` and `*.py` as patterns, call `f(*args, **kw)`. 2*3*4 is **24**, *really*. https://example.com/averyveryveryveryveryveryveryveryveryveryveryveryverylongaddress/that/goes/on'); keys('type code?'); keys('key Return'); idle(); time.sleep(.3); shot('8-code'); check('an answer with code: nothing GTK refused','Failed to set text' not in open(S+'/orbit.log').read())
    say('word '*400); keys('type long'); keys('key Return'); time.sleep(.8); k=kid(); os.kill(int(k[0]),9); time.sleep(.6); shot('9-cut'); check('the server dies in mid-answer: over, not hanging','working' not in state(),state())
    say(''); time.sleep(2.2); keys('type again'); keys('key Return'); print('  working after',until(lambda:'working' in (state() or ''),6),'ms more; answered after',idle(12),'ms'); shot('9-again'); check('…and the next question starts it again','again' in last() and kid()!=k,last()[:60]); check('…without the half answer in it','word word' not in str(asked()[:-1])); keys('key Escape')
    port=re.findall(r'127.0.0.1:(\d+).*pid=%s\b'%kid()[0],sh('ss','-ltnp'))[0]; import urllib.request,urllib.error
    def web(p,**h):
        try: return urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{port}{p}',headers=h),timeout=3).status
        except urllib.error.HTTPError as e: return e.code
    check('its server answers nobody else',(web('/api/health'),web('/api/toggle'),web('/'))==(403,403,403) and port!='7475',port)
    def cpu(n=4):
        t=lambda: sum(int(x) for x in open(f'/proc/{orb.pid}/stat').read().rsplit(')',1)[1].split()[11:13]); a=t(); time.sleep(n); return round((t()-a)/n,1)
    print('CPU, % of a core: idle',cpu(),flush=True); run('toggle'); time.sleep(.5); print('  panel open',cpu(),flush=True); run('toggle')
    send=lambda m: (open(T+'/part','w').write(json.dumps(m)),os.rename(T+'/part',T+'/chat-send.json')); heard=lambda: [m for m in (json.load(open(T+'/heard.json')) if os.path.exists(T+'/heard.json') else []) if m['type']=='answer']
    procs.append(subprocess.Popen(['node',S+'/chat.mjs'],env=oenv)); time.sleep(2); send({'type':'ask','id':'fa-1','text':'Send this message to Amina? “I will be ten minutes late.”'}); until(lambda: len(layers())==2); time.sleep(1); shot('10-ask'); check('Claude asks: over the orb, keyboard untouched',len(layers())==2 and 'needs-you' in state() and hj('activewindow').get('class')==had,layers())
    q=[l for l in layers() if l[0]>100][0]; subprocess.run([S+'/vinput2','click',str(q[2]+q[0]-60),str(q[3]+q[1]-34)],env=env,timeout=5); check('Allow sends yes',until(lambda: [m['allow'] for m in heard()]==[True],3) is not None,heard()); time.sleep(.3)
    # A task, with the stand-in fastagent: steps over the orb, its question, Stop
    fa=lambda: open(T+'/fa.log').read() if os.path.exists(T+'/fa.log') else ''; over=lambda: next((l for l in layers() if l[0]>100),None); there=lambda: hj('activewindow').get('class')==had; tap=lambda r,u: (lambda q: subprocess.run([S+'/vinput2','click',str(q[2]+q[0]-r),str(q[3]+q[1]-u)],env=env,timeout=5))(over())
    def do(t): run('toggle'); time.sleep(.6); keys('type '+t); keys('key Return')
    # With one's own key, Orbit asks before it opens an address.
    def yes(): until(lambda:'needs-you' in (state() or ''),6); away(); time.sleep(2.5); tap(60,34)    # armed after a moment; the pointer comes to it, as a hand does
    do('open example.com and send it'); check('a task: nothing is opened before the yes',until(lambda:'needs-you' in (state() or ''),6) is not None and 'open {' not in fa(),state()); yes(); check('a task: the panel makes way, the orb works, the keyboard is back',until(lambda: 'open ' in fa(),4) is not None and state()=='{"state":"working","panel":false}' and there() and over(),(state(),over())); shot('12-step')
    check('its question shows over the orb',until(lambda:'needs-you' in (state() or ''),5) is not None,state()); tap(60,34); time.sleep(.2); check('a click as it appears answers nothing','answer' not in fa()); time.sleep(.9); shot('13-task-asks'); check('…and takes no keyboard',there()); tap(60,34)
    check('Allow goes to fastagent, and it is done',until(lambda:'done' in (state() or ''),5) is not None and 'answer allow' in fa(),fa().split(chr(10))[-4:]); time.sleep(.3); shot('14-done'); check('what came of it stands over the orb',over() is not None)
    run('toggle'); time.sleep(.6); shot('15-done-panel'); check('…and in the panel',layers()[-1][1]>110 and state()=='{"state":"idle","panel":true}',layers()); run('toggle'); time.sleep(.3); check('seen: nothing over the orb any more',over() is None,layers())
    open(T+'/fa.log','w').close(); do('send it again'); yes(); until(lambda:'open ' in fa(),4); until(lambda:'needs-you' in (state() or ''),6); time.sleep(2.5); tap(150,34); check("Don't ends the task there",until(lambda:'done' in (state() or ''),4) is not None and fa().strip().endswith('answer deny'),fa().split(chr(10))[-3:]); time.sleep(.3); shot('16-no')
    q=str(asked()); check('the task before is part of the conversation','Sent it to' in q,q[-120:]); tap(50,over()[1]//2); check('OK puts the line away',until(lambda: over() is None,2) is not None)
    open(T+'/fa.log','w').close(); do('open the other one'); yes(); until(lambda:'open ' in fa(),4); time.sleep(.3); tap(50,over()[1]//2); check('Stop: idle at once, and the step is taken back',until(lambda:'idle' in (state() or ''),1) is not None and until(lambda:'cancelled' in fa(),2) is not None,fa().split(chr(10))[-3:]); time.sleep(1.6); check('…with nothing done after it','click' not in fa()); shot('17-stopped')
    do('open it once more'); yes(); until(lambda:'open ' in fa().split('cancelled')[-1],5); run('toggle'); time.sleep(.5); shot('18-panel-meanwhile'); check('the panel can be opened meanwhile',state()=='{"state":"working","panel":true}',state()); keys('type never mind, what is two and two'); keys('key Return'); check('asking something else ends the task',until(lambda: 'cancelled' in fa().split('cancelled',1)[-1],3) is not None and until(lambda:'idle' in (state() or ''),6) is not None,state()); check('…and is answered',any('never mind' in open(f).read() for f in glob.glob(S+'/asked*.json'))); shot('19-instead'); keys('key Escape')
    r=run('--help'); check('an unknown word is refused','there is toggle' in (r.stderr or '')+open(S+'/orbit.log').read()); run('looks'); run('looks'); time.sleep(.6); check('looks: one window',len(layers())==2,layers()); x=[l for l in layers() if l[0]>100][0]; subprocess.run([S+'/vinput2','click',str(x[2]+x[0]//2),str(x[3]+50)],env=env,timeout=5); time.sleep(.3)
    h('eval','hl.monitor({ output = "OTEST", mode = "1280x800@60", position = "0x0", scale = 2 })'); time.sleep(1); run('toggle'); time.sleep(.4); run('toggle'); time.sleep(.8); check('at 2x the orb keeps its size',layers()[0][:2]==(64,64),layers()); shot('11-2x')
    k=kid(); orb.terminate(); time.sleep(.6); check('ended by a logout: state file and server gone',orb.poll() is not None and state() is None and not os.path.exists('/proc/'+k[0]),orb.poll())
    # The first time: no key anywhere, a home of its own
    H=T+'/home'; os.makedirs(H); oenv={k:v for k,v in oenv.items() if k not in ('ORBIT_BABY_API_KEY','ORBIT_BABY_BASE_URL','ORBIT_BABY_MODEL','ORBIT_CHAT','XDG_CONFIG_HOME')}; oenv['HOME']=H; h('eval','hl.monitor({ output = "OTEST", mode = "1280x800@60", position = "0x0", scale = 1 })'); F=H+'/.config/orbit-baby/model.json'
    orb=subprocess.Popen([APP],env=oenv,stderr=open(S+'/orbit2.log','w')); procs.append(orb); until(layers); time.sleep(.6); before=len(asked()); n=len(glob.glob(S+'/asked*.json')); run('toggle'); check('no key: the panel asks for one',until(lambda: any(l[1]>190 for l in layers()),4) is not None,layers()); time.sleep(.3); shot('20-first')
    keys('type nonsense-key-here'); shot('21-hidden'); keys('key Return'); time.sleep(.6); shot('22-refused'); check('a key it does not know is not kept',not os.path.exists(F))
    for _ in range(17): kb.stdin.write('key BackSpace\n')
    kb.stdin.flush(); time.sleep(.8); keys('key Tab'); keys('key space'); keys('type http://127.0.0.1:7476'); keys('key Tab'); keys('type stub'); keys('key Tab'); keys('type own-secret-123'); shot('23-own'); keys('key Return'); check("a server of one's own is kept",until(lambda: os.path.exists(F),4) is not None,open(F).read() if os.path.exists(F) else ''); time.sleep(.5); shot('24-ready')
    check('…readable by the person alone',oct(os.stat(F).st_mode&0o777)=='0o600' if os.path.exists(F) else False); keys('type hello there'); keys('key Return'); check('…and the first question is answered by it',until(lambda: len(glob.glob(S+'/asked*.json'))>n and 'hello there' in last(),5) is not None,last()[:40]); idle(); n=len(glob.glob(S+'/asked*.json'))
    keys('type gsk_0123456789abcdefghij'); keys('key Return'); time.sleep(.6); shot('25-key-as-question'); check('a key typed as a question is not sent',len(glob.glob(S+'/asked*.json'))==n); keys('key Escape'); time.sleep(.3); check('Esc goes back to the question',state()=='{"state":"idle","panel":true}',state())
    said=open(S+'/orbit2.log').read()+sh('ps','-eo','args'); check('the key is in no log and no command line','own-secret-123' not in said and 'nonsense-key-here' not in said and 'gsk_0123456789' not in said); check('GTK had nothing to complain of','CRITICAL' not in said and 'Failed to set text' not in said,[l for l in said.split(chr(10)) if 'CRITICAL' in l][:2]); orb.terminate(); time.sleep(.5)
finally:
    for p in reversed(procs):
        if p.poll() is None: p.kill()
    os.kill(int(me['pid']),15); time.sleep(.5); print('hidden desktop gone:',new not in inst(),'| focus on the real desktop over time:',seen); print(ok,'passed',bad,'failed')
