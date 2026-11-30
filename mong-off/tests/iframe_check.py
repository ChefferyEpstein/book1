# Regression for the launch bug: Book2 inside Book1's sandboxed iframe must still submit forms (challenge, deposit).
import json, urllib.request, sys
from playwright.sync_api import sync_playwright
BASE='http://127.0.0.1:8788'; urllib.request.urlopen(BASE+'/__reset').read()
ok=True
with sync_playwright() as pw:
    br=pw.chromium.launch()
    for sandbox in ['allow-scripts allow-same-origin allow-modals','allow-scripts allow-same-origin allow-modals allow-forms']:
        urllib.request.urlopen(BASE+'/__reset').read()
        ctx=br.new_context(); ctx.add_init_script("sessionStorage.setItem('book1.cred', JSON.stringify({name:'Chef',pin:'1234'}))")
        pg=ctx.new_page(); pg.goto(BASE+'/__stats')
        pg.set_content(f'<iframe id="f" sandbox="{sandbox}" src="{BASE}/mong-off/index.html?api={BASE}" style="width:1200px;height:900px"></iframe>')
        fr=pg.frame_locator('#f'); fr.locator('#online .who').wait_for()
        fr.locator('#online select[name=opponent]').select_option('Tom'); fr.locator('#online form[data-act=challenge] button').click()
        fr.locator('#online .ok').wait_for(timeout=10000); sent='Challenge sent' in fr.locator('#online').inner_text()
        body=json.dumps({'action':'view','name':'Tom','pin':'1234'}).encode()
        v=json.loads(urllib.request.urlopen(urllib.request.Request(BASE+'/book2',data=body,headers={'Content-Type':'application/json'})).read())
        got=any(m['p1']=='Chef' and m['status']=='pending' for m in v['matches'])
        print(('PASS' if sent and got else 'FAIL'),'challenge from iframe sandbox="'+sandbox+'"'); ok=ok and sent and got
        ctx.close()
    br.close()
sys.exit(0 if ok else 1)
