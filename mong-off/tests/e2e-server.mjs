// Local end-to-end server: serves the repo statically and exposes the real Book2 handler on the replica DB.
// Usage: node mong-off/tests/e2e-server.mjs [port]   (stub config.js keeps Book1 in local mode for regression checks)
import {createServer} from 'node:http';import {readFile} from 'node:fs/promises';import {extname,join,normalize} from 'node:path';
import {handle,reset,sql} from './harness.mjs';
const root=new URL('../../',import.meta.url).pathname,port=+(process.argv[2]||8788);
const types={'.html':'text/html; charset=utf-8','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
let bytes=0,calls=0;
createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://x');
 if(req.method==='POST'&&url.pathname==='/book2'){let raw='';for await(const c of req)raw+=c;calls++;bytes+=raw.length;const out=await handle(JSON.parse(raw||'null'));const body=JSON.stringify(out.json);bytes+=body.length;res.writeHead(out.status,{'Content-Type':'application/json'});res.end(body);return;}
 if(url.pathname==='/__reset'){await reset();await sql("update book2_config set casual_enabled=true,gameweek_enabled=true");res.end('ok');return;}
 if(url.pathname==='/__stats'){res.end(JSON.stringify({bytes,calls}));return;}
 if(url.pathname==='/config.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end('window.BOOK_CONFIG={url:"",key:""};');return;}
 let p=normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/,'');if(p.endsWith('/'))p+='index.html';
 const data=await readFile(join(root,p));res.writeHead(200,{'Content-Type':types[extname(p)]||'application/octet-stream'});res.end(data);
}catch(e){res.writeHead(e.code==='ENOENT'?404:500);res.end(String(e.message));}}).listen(port,'127.0.0.1',()=>console.log('e2e server on',port));
