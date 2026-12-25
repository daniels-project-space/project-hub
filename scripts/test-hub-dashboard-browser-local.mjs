// Isolated browser/Next/Convex test of the actual notes widget and transport.
// The temporary app omits unrelated dashboard providers that are not migrated.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { ConvexHttpClient } from 'convex/browser';
import { anyApi } from 'convex/server';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fontFixture = process.env.HUB_TEST_FONT_FIXTURE;
if (!fontFixture || !path.isAbsolute(fontFixture)) throw Error('Set HUB_TEST_FONT_FIXTURE to an absolute local Next font fixture path');
const backend = process.env.HUB_LOCAL_CONVEX_BACKEND || '/opt/youtube-automation/bin/convex-local-backend';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-notes-browser-')), app = path.join(tmp, 'app');
const instance = 'hub-notes-' + crypto.randomBytes(8).toString('hex');
const backendSecret = crypto.randomBytes(32).toString('hex'), sessionSecret = crypto.randomBytes(32).toString('hex');
const expires = Math.floor(Date.now()/1000)+180;
const payload = Buffer.from(JSON.stringify({ expiresAt: expires*1000 })).toString('base64url');
const session = payload + '.' + crypto.createHmac('sha256',sessionSecret).update(payload).digest('base64url');
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function port(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function run(cmd,args,env){const r=spawnSync(cmd,args,{cwd:app,env,encoding:'utf8',timeout:90000});if(r.status!==0)throw Error('Local setup failed');return r.stdout.trim();}
async function until(test,label,n=250){for(let i=0;i<n;i++){if(await test())return;await delay(100);}throw Error('Timed out: '+label);}
class CDP {
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=new Map();ws.on('message',raw=>{const message=JSON.parse(raw);if(!message.id){this.events.get(message.method)?.(message.params);return;}const p=this.pending.get(message.id);if(!p)return;this.pending.delete(message.id);if(message.error)p.reject(Error(message.error.message));else p.resolve(message.result);});}
  on(event,handler){this.events.set(event,handler);}
  async send(method,params={}){const id=++this.next;const p=new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}));this.ws.send(JSON.stringify({id,method,params}));return p;}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('Browser evaluation failed');return r.result.value;}
  close(){this.ws.close();}
}
async function tab(debugPort){const r=await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`,{method:'PUT'});const d=await r.json();const ws=new WebSocket(d.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});const c=new CDP(ws);await c.send('Page.enable');await c.send('Network.enable');return c;}
(async()=>{
  let server,next,chrome,first,second;
  try{
    fs.mkdirSync(app);
    for(const entry of ['src','convex','public','package.json','tsconfig.json','next.config.ts','postcss.config.mjs']){
      const source=path.join(root,entry);if(fs.existsSync(source))fs.cpSync(source,path.join(app,entry),{recursive:true});
    }
    if(process.env.HUB_PROBE_BREAK_RECONCILE==='1'){
      const file=path.join(app,'src/components/dashboard-grid.tsx'),source=fs.readFileSync(file,'utf8');
      const guard='if (!widgets || reconcileInFlight.current || reconcileUncertain.current) return;';
      if(source.split(guard).length!==2)throw Error('Reconcile fault-injection target changed');
      fs.writeFileSync(file,source.replace(guard,'if (!widgets) return;'));
    }
    fs.rmSync(path.join(app,'convex/crons.ts'),{force:true});
    fs.symlinkSync(path.join(root,'node_modules'),path.join(app,'node_modules'));
    fs.writeFileSync(path.join(app,'src/app/providers.tsx'),`"use client"; import { HubTransportProvider } from "@/lib/hub-react"; import {SettingsProvider} from "@/components/settings-provider"; export function Providers({children}:{children:React.ReactNode}) {return <HubTransportProvider><SettingsProvider>{children}</SettingsProvider></HubTransportProvider>}`);
    fs.writeFileSync(path.join(app,'src/components/widget-renderer.tsx'),`"use client"; export const WIDGET_TYPES=['notes','calendar']; export const WIDGET_SOURCES:Record<string,string>={}; export function WidgetRenderer({type}:{type:string}){return <span>Fixture widget {type}</span>}`);
    fs.writeFileSync(path.join(app,'src/app/page.tsx'),`"use client"; import {useState} from 'react'; import {NotesWidget} from "@/components/widgets/notes-widget"; import {DashboardGrid} from "@/components/dashboard-grid"; import {SettingsPanel} from "@/components/settings-panel"; import {useSettings} from "@/components/settings-provider"; import {notifyHubSessionChange} from "@/lib/hub-session-events"; export default function Page(){const [open,setOpen]=useState(false);const {get,set,syncError}=useSettings();return <main><button id="fixture-logout" onClick={async()=>{await fetch('/api/vault/session',{method:'DELETE'});notifyHubSessionChange(false)}}>Fixture logout</button><button id="fixture-login" onClick={()=>notifyHubSessionChange(true)}>Fixture login</button><output id="fixture-currency">{get('nwCurrency','GBP')}</output><button id="fixture-currency-change" onClick={()=>set('nwCurrency','USD')}>Fixture currency</button><output id="fixture-accent">{get('accent','brass')}</output><button id="fixture-accent-change" onClick={()=>set('accent','cyan')}>Fixture accent</button>{syncError&&<p id="fixture-settings-error">{syncError}</p>}<button id="fixture-settings" onClick={()=>setOpen(true)}>Fixture settings</button><SettingsPanel open={open} onClose={()=>setOpen(false)}/><NotesWidget/><DashboardGrid editMode/></main>}`);
    const p=await port(),site=await port(),web=await port(),debug=await port(),url=`http://127.0.0.1:${p}`,origin=`http://127.0.0.1:${web}`;
    server=spawn(backend,['--interface','127.0.0.1','--port',String(p),'--site-proxy-port',String(site),'--instance-name',instance,'--instance-secret',backendSecret,'--disable-beacon',path.join(tmp,'db.sqlite')],{cwd:app,stdio:'ignore'});
    await until(async()=>{try{return(await fetch(url+'/version')).ok}catch{return false}},'local backend');
    const key=run(backend,['keygen','admin-key','--instance-name',instance,'--instance-secret',backendSecret],process.env);
    const env={PATH:process.env.PATH,HOME:tmp,CONVEX_SELF_HOSTED_URL:url,CONVEX_SELF_HOSTED_ADMIN_KEY:key,CI:'1'};
    const convex=path.join(root,'node_modules/.bin/convex');
    run(convex,['dev','--once','--typecheck','disable','--codegen','disable'],env);
    run(convex,['env','set','PROJECT_HUB_VAULT_SESSION_SECRET',sessionSecret],env);
    const client=new ConvexHttpClient(url);
    await client.mutation(anyApi.widgets.reconcile,{vaultSession:session,types:['notes','calendar']});
    const nextEnv={PATH:process.env.PATH,HOME:tmp,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_CONVEX_URL:url,PROJECT_HUB_VAULT_SESSION_SECRET:sessionSecret,NEXT_FONT_GOOGLE_MOCKED_RESPONSES:fontFixture};
    next=spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port',String(web)],{cwd:app,env:nextEnv,stdio:'ignore',detached:true});
    await until(async()=>{if(next.exitCode!==null)throw Error('Next exited');try{return(await fetch(origin+'/api/vault/session')).ok}catch{return false}},'local Next',900);
    chrome=spawn(process.env.HUB_TEST_CHROME || '/usr/bin/google-chrome',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-proxy-server',`--remote-debugging-port=${debug}`,`--user-data-dir=${tmp}/chrome`,'about:blank'],{stdio:'ignore',detached:true});
    await until(async()=>{try{return(await fetch(`http://127.0.0.1:${debug}/json/version`)).ok}catch{return false}},'Chrome');
    first=await tab(debug);
    await first.send('Page.navigate',{url:origin+'/'});
    await until(()=>first.eval(`document.body?.innerText.includes('Vault sign-in required')`),'anonymous widget');
    assert.equal(await first.eval(`document.cookie.includes('project-hub-vault-session')`),false);
    await first.send('Network.setCookie',{name:'project-hub-vault-session',value:session,domain:'127.0.0.1',path:'/api/vault',httpOnly:true,expires});
    await first.send('Page.reload');
    await until(()=>first.eval(`!!document.querySelector('button[title="Add note"]')`),'signed-in first widget',500);
    second=await tab(debug);await second.send('Page.navigate',{url:origin+'/'});
    await until(()=>second.eval(`!!document.querySelector('button[title="Add note"]')`),'signed-in second widget',500);
    await until(async()=>await first.eval(`!!document.getElementById('w-notes')&&document.getElementById('fixture-currency').textContent==='GBP'`)&&await second.eval(`!!document.getElementById('w-notes')&&document.getElementById('fixture-currency').textContent==='GBP'`),'initial dashboard and settings');
    let intercepted=false, interceptCount=0;
    first.on('Fetch.requestPaused',async event=>{await first.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:502,responseHeaders:[{name:'content-type',value:'application/json'}],body:Buffer.from(JSON.stringify({error:'The operation could not be confirmed. Check its current state before trying again.'})).toString('base64')});intercepted=true;interceptCount++;});
    await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.getElementById('fixture-currency-change').click()`);
    await until(()=>intercepted,'synthetic uncertain settings response'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.getElementById('fixture-currency').textContent==='USD'&&document.getElementById('fixture-settings-error')?.textContent.includes('could not be confirmed')`)&&await second.eval(`document.getElementById('fixture-currency').textContent==='GBP'`),'local setting preserved and uncertainty shown');
    await first.eval(`document.getElementById('fixture-currency-change').click()`);
    await until(()=>second.eval(`document.getElementById('fixture-currency').textContent==='USD'`),'settings update reaches second tab',300);
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Dismiss').click()`);
    intercepted=false;interceptCount=0;
    await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Response'}]});
    await first.eval(`document.getElementById('fixture-accent-change').click()`);
    await until(()=>intercepted,'synthetic lost settings response after commit'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.getElementById('fixture-settings-error')?.textContent.includes('could not be confirmed')`)&&await second.eval(`document.getElementById('fixture-accent').textContent==='cyan'`),'committed setting and uncertain response');
    assert.equal(interceptCount,1,'An uncertain committed setting is not automatically repeated');
    await first.eval(`document.getElementById('fixture-settings').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="switch"][aria-label="Show Notes widget"]')`),'settings widget control');
    intercepted=false; await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.querySelector('[role="switch"][aria-label="Show Notes widget"]').click()`);
    await until(()=>intercepted,'settings toggle uncertain response'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.querySelector('[role="dialog"]').innerText.includes('widget change could not be confirmed')&&!!document.getElementById('w-notes')`)&&await second.eval(`!!document.getElementById('w-notes')`),'settings toggle failure reported');
    await first.eval(`document.querySelector('[role="switch"][aria-label="Show Notes widget"]').click()`);
    await until(async()=>await first.eval(`!document.getElementById('w-notes')`)&&await second.eval(`!document.getElementById('w-notes')`),'settings toggle hides widget in both tabs',300);
    await first.eval(`document.querySelector('[role="switch"][aria-label="Show Notes widget"]').click()`);
    await until(async()=>await first.eval(`!!document.getElementById('w-notes')`)&&await second.eval(`!!document.getElementById('w-notes')`),'settings toggle restores widget',300);
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    intercepted=false; await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.querySelector('button[aria-label="remove notes"]').click()`);
    await until(()=>intercepted,'dashboard remove uncertain response'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.body.innerText.includes('layout change could not be confirmed')&&!!document.getElementById('w-notes')`)&&await second.eval(`!!document.getElementById('w-notes')`),'dashboard remove failure reported');
    await first.eval(`document.querySelector('button[aria-label="remove notes"]').click()`);
    await until(async()=>await first.eval(`!document.getElementById('w-notes')`)&&await second.eval(`!document.getElementById('w-notes')`),'dashboard remove reaches both tabs',300);
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Add widget').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"]')`),'add widget dialog');
    await first.eval(`[...document.querySelector('[role="dialog"]').querySelectorAll('button')].find(e=>e.innerText.trim()==='Notes').click()`);
    await until(async()=>await first.eval(`!!document.getElementById('w-notes')`)&&await second.eval(`!!document.getElementById('w-notes')`),'dashboard add restores widget',300);
    await first.eval(`document.querySelector('button[title="Add note"]').click()`);
    await first.eval(`(()=>{const e=document.querySelector('textarea[placeholder="New note…"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Synthetic browser note');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until(()=>first.eval(`document.querySelector('button[title="Add note (⌘↵)"]')?.disabled===false`),'editable note');
    intercepted=false;
    await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.querySelector('button[title="Add note (⌘↵)"]').click()`);
    await until(()=>intercepted,'synthetic uncertain response');
    await first.send('Fetch.disable');
    await until(()=>first.eval(`document.querySelector('textarea[placeholder="New note…"]')?.value==='Synthetic browser note'&&document.body.innerText.includes('could not be confirmed')`),'draft preserved with uncertainty notice');
    await first.eval(`document.querySelector('button[title="Add note (⌘↵)"]').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic browser note')`)&&await second.eval(`document.body.innerText.includes('Synthetic browser note')`),'cross-tab live update',300);
    await first.eval(`document.querySelector('button[title="Synthetic browser note"]').click()`);
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Synthetic browser note').click()`);
    await until(()=>first.eval(`!!document.querySelector('textarea[rows="3"]')`),'compact edit input');
    await first.eval(`(()=>{const e=document.querySelector('textarea[rows="3"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Synthetic edited note');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    intercepted=false; await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.querySelector('textarea[rows="3"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))`);
    await until(()=>intercepted,'compact edit uncertain response'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic edited note')&&document.body.innerText.includes('could not be confirmed')`)&&await second.eval(`document.body.innerText.includes('Synthetic browser note')`),'compact edit draft retained');
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Synthetic edited note').click()`);
    await until(()=>first.eval(`!!document.querySelector('textarea[rows="3"]')`),'compact retained edit input');
    await first.eval(`(()=>{const e=document.querySelector('textarea[rows="3"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Synthetic edited note!');e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));})()`);
    await until(()=>second.eval(`document.body.innerText.includes('Synthetic edited note!')`),'compact edit cross-tab update',300);
    await first.eval(`document.querySelector('button[aria-label="Expand notes"]').click()`);
    await until(()=>first.eval(`!!document.querySelector('input[placeholder="New note… (Enter to add)"]')`),'expanded notes editor');
    await first.eval(`(()=>{const e=document.querySelector('input[placeholder="New note… (Enter to add)"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'Synthetic expanded note');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await until(()=>first.eval(`[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Add'&&!e.disabled)`),'expanded note ready');
    intercepted=false;
    await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Add').click()`);
    await until(()=>intercepted,'expanded synthetic uncertain response');
    await first.send('Fetch.disable');
    await until(()=>first.eval(`document.querySelector('input[placeholder="New note… (Enter to add)"]')?.value==='Synthetic expanded note'&&document.querySelector('[role="dialog"]')?.innerText.includes('could not be confirmed')`),'expanded draft and uncertainty notice');
    await first.eval(`[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Add').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic expanded note')`)&&await second.eval(`document.body.innerText.includes('Synthetic expanded note')`),'expanded note cross-tab update',300);
    await first.eval(`[...document.querySelector('[role="dialog"]').querySelectorAll('button')].find(e=>e.textContent.trim()==='Synthetic expanded note').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"] textarea[rows="3"]')`),'expanded edit input');
    await first.eval(`(()=>{const e=document.querySelector('[role="dialog"] textarea[rows="3"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Synthetic expanded edit');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    intercepted=false; await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await first.eval(`document.querySelector('[role="dialog"] textarea[rows="3"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}))`);
    await until(()=>intercepted,'expanded edit uncertain response'); await first.send('Fetch.disable');
    await until(async()=>await first.eval(`document.querySelector('[role="dialog"]').innerText.includes('Synthetic expanded edit')&&document.querySelector('[role="dialog"]').innerText.includes('could not be confirmed')`)&&await second.eval(`document.body.innerText.includes('Synthetic expanded note')`),'expanded edit draft retained');
    await first.eval(`[...document.querySelector('[role="dialog"]').querySelectorAll('button')].find(e=>e.textContent.trim()==='Synthetic expanded edit').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"] textarea[rows="3"]')`),'expanded retained edit input');
    await first.eval(`(()=>{const e=document.querySelector('[role="dialog"] textarea[rows="3"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,'Synthetic expanded edit!');e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));})()`);
    await until(()=>second.eval(`document.body.innerText.includes('Synthetic expanded edit!')`),'expanded edit cross-tab update',300);
    await first.eval(`document.querySelector('button[aria-label="close"]').click()`);
    assert.equal(await first.eval(`document.cookie.includes('project-hub-vault-session')`),false);
    await first.eval(`document.getElementById('fixture-logout').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Vault sign-in required')&&!document.body.innerText.includes('Synthetic edited note!')`)&&await second.eval(`document.body.innerText.includes('Vault sign-in required')&&!document.body.innerText.includes('Synthetic edited note!')`),'both tabs clear on sign-out');
    await first.send('Network.setCookie',{name:'project-hub-vault-session',value:session,domain:'127.0.0.1',path:'/api/vault',httpOnly:true,expires});
    await first.eval(`document.getElementById('fixture-login').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic edited note!')`)&&await second.eval(`document.body.innerText.includes('Synthetic edited note!')`),'both tabs recover after sign-in',300);
    await second.send('Page.navigate',{url:'about:blank'});
    await until(()=>second.eval(`location.href==='about:blank'`),'second dashboard closed');
    const rows=await client.query(anyApi.widgets.list,{vaultSession:session});
    const calendar=rows.find(row=>row.type==='calendar');assert(calendar);
    intercepted=false;interceptCount=0;
    await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:'Request'}]});
    await client.mutation(anyApi.widgets.remove,{vaultSession:session,id:calendar._id});
    await until(()=>intercepted,'synthetic uncertain reconciliation');
    await until(()=>first.eval(`document.body.innerText.includes('layout change could not be confirmed')`),'reconciliation failure shown');
    await first.eval(`window.dispatchEvent(new Event('focus'))`);
    await delay(2500);
    assert.equal(interceptCount,1,'An uncertain automatic reconciliation is not repeated on stream reconnect');
    assert.equal((await client.query(anyApi.widgets.list,{vaultSession:session})).some(row=>row.type==='calendar'),false);
    await first.send('Fetch.disable');
    console.log('PASS isolated Chrome + actual settings provider, settings panel, dashboard grid, notes widget, actual Next routes and disposable Convex: uncertain setting/widget/note operations reported, manual recovery, two-tab updates, session changes, and no reconciliation retry on reconnect. Widget contents and unrelated dashboard providers were replaced by fixtures.');
  }finally{
    first?.close();second?.close();
    for(const proc of [chrome,next])if(proc&&proc.exitCode===null){try{process.kill(-proc.pid,'SIGTERM')}catch{}await Promise.race([new Promise(r=>proc.once('exit',r)),delay(3000)]);}
    if(server&&server.exitCode===null){server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
