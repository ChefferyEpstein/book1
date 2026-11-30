# Book1 regression: load the app (local mode via stub config), log in as an admin, visit every tab and Regime section,
# and compare page errors with the main-branch build.
import sys
from playwright.sync_api import sync_playwright
BASE='http://127.0.0.1:8788/'
def run(path):
    with sync_playwright() as pw:
        br=pw.chromium.launch(); ctx=br.new_context(viewport={'width':1280,'height':900})
        ctx.add_init_script("sessionStorage.setItem('book1.cred', JSON.stringify({name:'Chef',pin:'1917',role:'admin'}))")
        pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
        pg.goto(BASE+path); pg.wait_for_timeout(2500)
        pg.evaluate("()=>{const s=loadStore();s.players.forEach(p=>{if(p.name==='Chef')p.role='admin'});localStorage.setItem('book1.2-local',JSON.stringify(s));}")
        pg.reload(); pg.wait_for_timeout(2500)
        tabs=pg.eval_on_selector_all('nav button, .tabs button, [role=tab]','els=>els.map(e=>e.textContent.trim()).filter(Boolean)')
        visited=[]
        for t in dict.fromkeys(tabs):
            try:
                pg.get_by_role('button',name=t,exact=True).first.click(timeout=2000); pg.wait_for_timeout(250); visited.append(t)
            except Exception as e: pass
        regime=[]
        try:
            pg.get_by_role('button',name='Regime',exact=True).first.click(timeout=2000); pg.wait_for_timeout(400)
            for s in ['Approvals','Enter results','Treasury','Roll call','Game week','8 Man','Cards','Chip requests','Players','Book2','Backup']:
                try: pg.get_by_role('button',name=s).first.click(timeout=1500); pg.wait_for_timeout(250); regime.append(s)
                except Exception: pass
        except Exception: pass
        try: pg.get_by_role('button',name='Regime',exact=True).first.click(timeout=1500); pg.wait_for_timeout(300); pg.get_by_role('button',name='Book2',exact=True).first.click(timeout=1500); pg.wait_for_timeout(600)
        except Exception: pass
        body=pg.inner_text('body')+(' [REGIME-IFRAME]' if pg.locator('iframe[title="Book2 regime controls"]').count() else '')
        br.close(); return visited,regime,errs,body
v_main,r_main,e_main,_=run('__main_index.html')
v_new,r_new,e_new,body=run('index.html')
print('main tabs:',len(v_main),'regime:',r_main); print('new  tabs:',len(v_new),'regime:',r_new)
print('main errors:',e_main[:5]); print('new errors:',e_new[:5])
new_errs=[e for e in e_new if e not in e_main]
ok=len(v_new)>=len(v_main) and set(r_main)<=set(r_new) and '[REGIME-IFRAME]' in body and not new_errs
print('Book2 regime iframe present:', '[REGIME-IFRAME]' in body)
print('REGRESSION', 'PASS' if ok else 'FAIL', new_errs[:5]); sys.exit(0 if ok else 1)
