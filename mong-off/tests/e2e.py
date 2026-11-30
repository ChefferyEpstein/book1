# Two real browser sessions (desktop Chef + mobile Tom) playing Book2 through the UI against the local server.
import json, sys, time
from playwright.sync_api import sync_playwright, expect
BASE='http://127.0.0.1:8788'; PAGE=BASE+'/mong-off/index.html?api='+BASE
results=[]
def check(name, cond, detail=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ')+name+(' :: '+str(detail) if not cond and detail else ''))
def api(action, name, **kw):
    import urllib.request, uuid
    body=json.dumps({'action':action,'name':name,'pin':'1234','requestId':str(uuid.uuid4()),**kw}).encode()
    req=urllib.request.Request(BASE+'/book2',data=body,headers={'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req) as r: return json.loads(r.read())
    except urllib.error.HTTPError as e: return {'error':json.loads(e.read()).get('error'),'status':e.code}

BOT_SHOT="""async()=>{const o=window.__book2;if(!o||!o.canShoot())return 'wait';const {nextCommand}=await import('./tests/bot.mjs');
 const c=nextCommand(o.match.state,o.myIdx());if(c.kind==='place'){await o.place(c.x,c.y);return 'place';}await o.shoot({angle:c.angle,power:c.power,pocket:c.pocket,spin:c.spin});return 'shot';}"""
STATE="()=>{const o=window.__book2;return o&&o.match?{id:o.match.id,seq:o.match.seq,status:o.match.status,winner:o.match.winner,turn:o.match.turn,state:o.match.state,anim:!!o.anim||o.queue.length>0||!!o.pending}:null}"
TABLE="()=>{const m=window.__mongTable();return JSON.stringify(m.balls.map(b=>b.potted?[b.id]:[b.id,b.x,b.y]))}"

def login(ctx, name):
    ctx.add_init_script("sessionStorage.setItem('book1.cred', JSON.stringify({name:%s,pin:'1234'}))" % json.dumps(name))
    pg=ctx.new_page(); errors=[]; pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type=='error' else None)
    pg.goto(PAGE); pg.wait_for_selector('#online .who'); return pg, errors

def play_out(pages, max_steps=600):
    for _ in range(max_steps):
        s=[p.evaluate(STATE) for p in pages]
        if s[0] and s[0]['status']!='playing' and s[1] and s[1]['status']!='playing' and not s[0]['anim'] and not s[1]['anim']: return s
        moved=False
        for p in pages:
            r=p.evaluate(BOT_SHOT)
            if r!='wait': moved=True
        time.sleep(0.25 if moved else 0.6)
    return [p.evaluate(STATE) for p in pages]

urllib_reset=__import__('urllib.request').request.urlopen(BASE+'/__reset').read()
with sync_playwright() as pw:
    br=pw.chromium.launch()
    ca=br.new_context(viewport={'width':1280,'height':900})
    cb=br.new_context(**pw.devices['iPhone 13'])
    A,errA=login(ca,'Chef'); B,errB=login(cb,'Tom')
    check('both sessions reach the online lobby', 'Signed in as' in A.inner_text('#online') and 'Signed in as' in B.inner_text('#online'))
    check('mode defaults to Online inside Book1 and table is hidden in lobby', A.eval_on_selector('#mode','e=>e.value')=='online' and not A.is_visible('#table'))
    # --- challenge via UI ---
    A.select_option('#online select[name=opponent]','Tom'); A.select_option('#online select[name=target]','1'); A.click('#online form[data-act=challenge] button')
    A.wait_for_selector('#online .ok'); check('challenge sent message', 'Challenge sent' in A.inner_text('#online'))
    check('outgoing challenge listed with Recall', A.locator('#online [data-act=recall]').count()==1)
    B.wait_for_selector('#online [data-act=accept]', timeout=30000); check('opponent sees incoming challenge (mobile)', True)
    check('lobby badge shows pending count', '1' in B.inner_text('#online nav'))
    B.click('#online [data-act=accept]'); B.wait_for_selector('#table', state='visible')
    check('accepting opens the live table', B.is_visible('#table'))
    A.wait_for_selector('#online [data-act=open]', timeout=30000); A.click('#online [data-act=open]'); A.wait_for_selector('#table', state='visible')
    sa,sb=A.evaluate(STATE),B.evaluate(STATE)
    check('both see the same match and turn', sa['id']==sb['id'] and sa['turn']==sb['turn'])
    who=A if sa['turn']==0 else B
    other=B if who is A else A
    check('turn indicators agree (one "Your shot", one "Waiting")', ('Your shot' in who.inner_text('#online .turn')) and ('Waiting' in other.inner_text('#online .turn')))
    # --- the break is played with real pointer input: click to lock aim, drag the cue back, release ---
    box=who.locator('#table').bounding_box(); sx=box['width']/1100; sy=box['height']/600
    cue=(box['x']+(50+250)*sx, box['y']+(50+250)*sy); target=(box['x']+(50+720)*sx, box['y']+(50+250)*sy)
    seq0=sa['seq']
    if who is A:
        who.mouse.move(*target); who.mouse.click(*target)
        start=(cue[0]-40*sx, cue[1]); who.mouse.move(*start); who.mouse.down(); who.mouse.move(start[0]-200*sx, start[1], steps=8); who.mouse.up()
    else:
        who.touchscreen.tap(*target)  # lock aim on touch
        pad=who.locator('#pull').bounding_box(); cx=pad['x']+pad['width']/2; cy=pad['y']+5
        who.dispatch_event('#pull','pointerdown',{'pointerId':7,'clientX':cx,'clientY':cy,'isPrimary':True,'pointerType':'touch','buttons':1})
        who.dispatch_event('#pull','pointermove',{'pointerId':7,'clientX':cx,'clientY':cy+110,'pointerType':'touch','buttons':1})
        who.dispatch_event('#pull','pointerup',{'pointerId':7,'clientX':cx,'clientY':cy+110,'pointerType':'touch'})
    for _ in range(60):
        if other.evaluate(STATE)['seq']>seq0 and not other.evaluate(STATE)['anim']: break
        time.sleep(0.5)
    check('UI break shot accepted and replayed on the opponent screen', other.evaluate(STATE)['seq']>seq0)
    time.sleep(1.5)
    check('both tables reconcile to the same settled positions after the break', A.evaluate(TABLE)==B.evaluate(TABLE), (A.evaluate(TABLE)[:120],B.evaluate(TABLE)[:120]))
    # --- reconnection: Tom reloads mid-match ---
    B.reload(); B.wait_for_selector('#online [data-act=open]', timeout=30000); B.click('#online [data-act=open]'); time.sleep(1)
    check('reconnect restores the live match', B.evaluate(STATE)['seq']==A.evaluate(STATE)['seq'] and A.evaluate(TABLE)==B.evaluate(TABLE))
    # --- play the rest of the match through the client (prediction, animation, reconcile on both screens) ---
    end=play_out([A,B])
    check('complete online match finishes on both screens', end[0]['status']=='done' and end[1]['status']=='done', end)
    check('same winner on both screens', end[0]['winner']==end[1]['winner'] and end[0]['winner'] in ('Chef','Tom'))
    check('final tables identical', A.evaluate(TABLE)==B.evaluate(TABLE))
    check('result message shown', 'won' in A.inner_text('#online .turn'))
    A.click('#online [data-act=back]'); A.click('#online [data-act=tab][data-tab=history]'); A.wait_for_selector('#online .list li')
    check('history tab lists the match', 'Tom' in A.inner_text('#online'))
    A.click('#online [data-act=tab][data-tab=rankings]'); A.wait_for_selector('#online table')
    check('rankings table renders with head-to-head', 'Head to head' in A.inner_text('#online') and end[0]['winner'] in A.inner_text('#online table'))
    # --- fouls and ball in hand through the UI ---
    m=api('challenge','Ethan',opponent='Chef',target=3)
    A.click('#online [data-act=tab][data-tab=lobby]'); A.wait_for_selector('#online [data-act=accept]', timeout=30000); A.click('#online [data-act=accept]'); A.wait_for_selector('#table',state='visible')
    st=A.evaluate(STATE)
    if st['turn']==1:  # Chef to break: feather the break to foul
        A.evaluate("()=>window.__book2.shoot({angle:3.14159,power:0.05,pocket:null,spin:{x:0,y:0}})")
        time.sleep(3); mm=api('match','Ethan',match=st['id'])
        r=api('place','Ethan',match=st['id'],seq=mm['seq'],engine='mong-off-0.3',x=150,y=150)
        time.sleep(1); r2=api('shot','Ethan',match=st['id'],seq=r['match']['seq'],engine='mong-off-0.3',angle=3.0,power=0.05,pocket=None,spin={'x':0,'y':0})
    else:
        mm=api('match','Ethan',match=st['id']); api('shot','Ethan',match=st['id'],seq=mm['seq'],engine='mong-off-0.3',angle=3.14159,power=0.05,pocket=None,spin={'x':0,'y':0})
    for _ in range(40):
        s=A.evaluate(STATE)
        if s['state']['h'] and s['turn']==1 and not s['anim']: break
        time.sleep(0.5)
    check('ball in hand arrives for Chef after an opponent foul', A.evaluate(STATE)['state']['h'])
    check('ball-in-hand prompt shown', 'Ball in hand' in A.inner_text('#online .turn') or 'Ball in hand' in A.inner_text('#status'))
    box=A.locator('#table').bounding_box(); sx=box['width']/1100; sy=box['height']/600
    A.mouse.click(box['x']+(50+300)*sx, box['y']+(50+120)*sy); time.sleep(0.3)
    check('confirm button enabled for a legal spot', A.is_enabled('#confirmplace'))
    A.click('#confirmplace'); time.sleep(1.5)
    st2=A.evaluate(STATE); cuepos=json.loads(A.evaluate(TABLE))[0]
    check('placement confirmed by the server', not st2['state']['h'] and abs(cuepos[1]-300)<1 and abs(cuepos[2]-120)<1, (st2['state']['h'],cuepos))
    A.click('#online [data-act=back]')
    # --- gameweek through the UI (others via API) ---
    api('weekCreate','Chef',size=10)
    A.click('#online [data-act=tab][data-tab=savings]'); A.fill('#online input[name=amount]','60000'); A.click('#online form[data-act=deposit] button'); A.wait_for_selector('#online .ok')
    check('deposit via UI updates savings', '60,000' in A.inner_text('#online .stats'))
    A.fill('#online input[name=amount]','50000')
    check('cap enforced in the UI before submit (max = room under cap)', A.eval_on_selector('#online input[name=amount]','e=>e.max==="40000"&&e.validity.rangeOverflow'))
    r=api('deposit','Chef',amount=50000); check('server rejects over-cap deposit with clear message', 'capped at 100,000' in (r.get('error') or ''), r)
    A.click('#online [data-act=tab][data-tab=gameweek]'); A.click('#online [data-act=enter][data-source=reserve]'); A.wait_for_selector('#online .ok')
    check('entered gameweek from savings via UI', 'You are in' in A.inner_text('#online'))
    B.click('#online [data-act=back]') if B.locator('#online [data-act=back]').count() else None
    B.click('#online [data-act=tab][data-tab=gameweek]'); time.sleep(0.4)
    check('Tom cannot enter from main with 0 chips (button disabled)', not B.is_enabled('#online [data-act=enter][data-source=main]'))
    import urllib.request
    others=['Lorcan','Ethan','Jack','Josh','Lukas','Rishi','Ewan','Callum','Ross']
    for n in others[:8]: r=api('weekEnter',n,week=api('view','Chef')['week']['id'],source='main'); 
    wk=api('view','Chef')['week']; check('ten entries', len(wk['state']['entries'])==9+0 or len(wk['state']['entries'])==10, len(wk['state']['entries']))
    if len(wk['state']['entries'])<10:
        api('weekEnter','Bish',week=wk['id'],source='main')
    # Regime view: draw via the admin panel
    R=ca.new_page(); R.goto(PAGE+'&view=regime'); R.wait_for_selector('#online [data-act=weekDraw]'); R.click('#online [data-act=weekDraw]'); time.sleep(1)
    wk=api('view','Chef')['week']; check('regime panel draw creates 30 fixtures', wk['status']=='league' and len(wk['state']['fixtures'])==30)
    A.click('#online [data-act=tab][data-tab=lobby]'); A.click('#online [data-act=tab][data-tab=gameweek]'); A.wait_for_selector('#online [data-act=fixture]')
    check('my fixtures listed with Play buttons', A.locator('#online [data-act=fixture]').count()==6)
    check('standings table rendered', 'Standings' in A.inner_text('#online'))
    A.click('#online [data-act=fixture] >> nth=0'); A.wait_for_selector('#table',state='visible'); fm=A.evaluate(STATE)
    opp=[x for x in [*wk['state']['fixtures']] if (x['p1']=='Chef' or x['p2']=='Chef')][0]; oname=opp['p2'] if opp['p1']=='Chef' else opp['p1']
    ff=api('forfeit',oname,match=fm['id'],seq=fm['seq']); print('    forfeit response:', str(ff)[:200], 'fixture', opp['id'], 'match fixture', fm.get('id'))
    for _ in range(60):
        if A.evaluate(STATE)['status']=='done': break
        time.sleep(0.5)
    check('fixture result recorded automatically from the match', A.evaluate(STATE)['status']=='done' and A.evaluate(STATE)['winner']=='Chef')
    A.click('#online [data-act=back]'); A.click('#online [data-act=tab][data-tab=gameweek]'); time.sleep(0.5)
    txt=A.inner_text('#online'); check('fixture list shows the authoritative result', ('8–0' in txt) or ('0–8' in txt), txt[:400])
    # finish the week by API forfeits (rank by list order) and watch prizes render
    order=['Chef','Lorcan','Ethan','Jack','Josh','Lukas','Rishi','Ewan','Callum','Bish','Ross']
    def rank(n): return order.index(n) if n in order else 99
    for _ in range(12):
        wk=api('week','Chef',week=wk['id'])
        if wk['status']=='closed': break
        if wk['status']=='league' and all(f['result'] for f in wk['state']['fixtures']) and all(d['result'] for d in wk['state']['deciders']):
            r=api('weekPlayoffs','Chef',week=wk['id'])
            if 'error' in r:
                api('weekTiebreak','Chef',week=wk['id'],order=sorted(wk['state']['entries'].keys(),key=rank))
                st=api('week','Chef',week=wk['id'])['state']
                # add deciders for tied pairs who have not met
                from itertools import combinations
                rows={}
                for f in st['fixtures']:
                    for p,d in ((f['p1'],f['result']['s1']-f['result']['s2']),(f['p2'],f['result']['s2']-f['result']['s1'])):
                        w,dd=rows.get(p,(0,0)); rows[p]=(w+(1 if f['result']['winner']==p else 0),dd+d)
                for a,b in combinations(sorted(rows),2):
                    if rows[a]==rows[b] and not any({a,b}=={x['p1'],x['p2']} for x in st['fixtures']+st['deciders']): api('weekDecider','Chef',week=wk['id'],p1=a,p2=b)
                api('weekPlayoffs','Chef',week=wk['id'])
            continue
        for f in wk['state']['fixtures']+wk['state']['deciders']+wk['state']['playoffs']:
            if f.get('result') or not f.get('p1') or not f.get('p2'): continue
            mm=api('fixtureStart',f['p1'],week=wk['id'],fixture=f['id'])
            if 'error' in mm: continue
            loser=f['p2'] if rank(f['p1'])<rank(f['p2']) else f['p1']; api('forfeit',loser,match=mm['id'],seq=mm['seq'])
    wk=api('week','Chef',week=wk['id'])
    check('gameweek reaches closed with prizes', wk['status']=='closed' and sum(p['amount'] for p in wk['state']['prizes'])==500000, wk['status'])
    A.click('#online [data-act=tab][data-tab=lobby]'); A.click('#online [data-act=tab][data-tab=gameweek]'); time.sleep(0.4)
    check('prizes paid list rendered', 'Prizes paid' in A.inner_text('#online'))
    B.click('#online [data-act=tab][data-tab=savings]'); time.sleep(0.3)
    check('mobile layout has no horizontal overflow', B.evaluate("document.documentElement.scrollWidth<=window.innerWidth+1"))
    A.screenshot(path='/tmp/e2e-desktop.png', full_page=True); B.screenshot(path='/tmp/e2e-mobile.png', full_page=True)
    bad=[e for e in errA+errB if 'favicon' not in e and 'reconciled' not in e]
    check('no page errors in either session', not bad, bad[:5])
    br.close()
stats=json.loads(__import__('urllib.request').request.urlopen(BASE+'/__stats').read())
print('server traffic during e2e:', stats)
failed=[r for r in results if not r[1]]
print(f"\n{len(results)-len(failed)}/{len(results)} e2e checks passed"); sys.exit(1 if failed else 0)
