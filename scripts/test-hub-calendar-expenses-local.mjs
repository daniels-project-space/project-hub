// Isolated browser/Next/Convex test of the calendar and expenses widgets and transport.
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
const backendSecret = crypto.randomBytes(32).toString('hex'), sessionSecret = crypto.randomBytes(32).toString('hex'), fixtureVault = crypto.randomBytes(32).toString('hex');
const expires = Math.floor(Date.now()/1000)+180;
const payload = Buffer.from(JSON.stringify({ expiresAt: expires*1000 })).toString('base64url');
const session = payload + '.' + crypto.createHmac('sha256',sessionSecret).update(payload).digest('base64url');
const delay = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function port(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function run(cmd,args,env){const r=spawnSync(cmd,args,{cwd:app,env,encoding:'utf8',timeout:90000});if(r.status!==0)throw Error('Local setup failed');return r.stdout.trim();}
async function until(test,label,n=250){for(let i=0;i<n;i++){try{if(await test())return;}catch(error){if(!/Cannot read properties of (null|undefined)|Execution context was destroyed|Cannot find context/.test(error.message))throw error;}await delay(100);}throw Error('Timed out: '+label);}
class CDP {
  constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();this.events=new Map();ws.on('message',raw=>{const message=JSON.parse(raw);if(!message.id){this.events.get(message.method)?.(message.params);return;}const p=this.pending.get(message.id);if(!p)return;this.pending.delete(message.id);if(message.error)p.reject(Error(message.error.message));else p.resolve(message.result);});}
  on(event,handler){this.events.set(event,handler);}
  async send(method,params={}){const id=++this.next;const p=new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}));this.ws.send(JSON.stringify({id,method,params}));return p;}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('Browser evaluation failed: '+(r.exceptionDetails.exception?.description||r.exceptionDetails.text).slice(0,200)+'; expression: '+expression.slice(0,180));return r.result.value;}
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
    fs.writeFileSync(path.join(app,'convex/tripIntegrityFixture.ts'), `
      import { query, mutation } from './_generated/server'; import { v } from 'convex/values';
      export const seedPlannerConflict = mutation({ args: {}, handler: async ctx => await ctx.db.insert('plannerDrafts', { operationId: 'synthetic-browser-operation-0001', requestFingerprint: 'f'.repeat(64), kind: 'new', state: 'conflict', createdAt: Date.now(), newTrip: { title: 'Synthetic saved plan', active: true }, days: [{ dayIndex: 0, items: [{ kind: 'transport', title: 'Synthetic saved stop' }] }] }) });
      export const seedExistingConflict = mutation({ args: { tripId: v.id('trips') }, handler: async (ctx, { tripId }) => await ctx.db.insert('plannerDrafts', { operationId: 'synthetic-existing-operation-0001', requestFingerprint: 'e'.repeat(64), kind: 'existing', tripId, state: 'conflict', baseSnapshot: '{}', createdAt: Date.now(), days: [{ dayIndex: 0, items: [{ kind: 'transport', title: 'Synthetic proposed stop' }] }] }) });
      export const seedEnrichment = mutation({ args: { tripId: v.id('trips'), phase: v.union(v.literal('prepared'), v.literal('provider_started')) }, handler: async (ctx, { tripId, phase }) => await ctx.db.insert('placeEnrichmentRuns', { tripId, phase, token: 'fixture-only', startedAt: Date.now() }) });
      export const removeEnrichment = mutation({ args: { id: v.id('placeEnrichmentRuns') }, handler: async (ctx, { id }) => { await ctx.db.delete(id); } });
      export const counts = query({ args: { tripId: v.id('trips') }, handler: async (ctx, { tripId }) => {
        const tables = ['tripDays','tripItems','tripLegs','tripFlights','tripStays','tripTodos'] as const;
        return await Promise.all(tables.map(async table => (await ctx.db.query(table).withIndex('by_trip', q => q.eq('tripId', tripId)).collect()).length));
      }});`);

    fs.symlinkSync(path.join(root,'node_modules'),path.join(app,'node_modules'));
    fs.writeFileSync(path.join(app,'src/lib/travel/geocode.ts'), `export type GeoPlace = { name: string; lat: number; lng: number; countryCode?: string; admin1?: string; country?: string }; export async function geocodePlace(q: string): Promise<GeoPlace> { return { name: q, lat: 10, lng: 20 }; } export async function searchPlaces(q: string): Promise<GeoPlace[]> { return [{ name: q, lat: 10, lng: 20 }]; }`);
    fs.writeFileSync(path.join(app,'src/components/travel/trip-map.tsx'), `"use client"; export function TripMap(){return null}`);
    fs.writeFileSync(path.join(app,'src/components/travel/info-rail.tsx'), `"use client"; export function InfoRail(){return null}`);
    fs.writeFileSync(path.join(app,'src/components/travel/trips-overview.tsx'), `"use client"; export function TripsOverview(){return null}`);
    fs.writeFileSync(path.join(app,'src/components/travel/find-mode.tsx'), `"use client"; export function FindMode(){return null}`);
    fs.writeFileSync(path.join(app,'src/components/settings-panel.tsx'),`"use client"; export function SettingsPanel(){return null}`);
    fs.writeFileSync(path.join(app,'src/components/settings-provider.tsx'),`"use client"; export function useSettings(){return {get:(_key:string,fallback:unknown)=>fallback}}`);
    fs.writeFileSync(path.join(app,'src/components/weather-chip.tsx'),`"use client"; export function WeatherChip(){return null}`);
    fs.writeFileSync(path.join(app,'src/app/providers.tsx'),`"use client"; import {HubTransportProvider} from "@/lib/hub-react"; import {TodosProvider} from "@/lib/todos-client"; import {ConvexProvider, ConvexReactClient} from "convex/react"; const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!); export function Providers({children}:{children:React.ReactNode}){return <ConvexProvider client={convex}><HubTransportProvider><TodosProvider>{children}</TodosProvider></HubTransportProvider></ConvexProvider>}`);
    fs.writeFileSync(path.join(app,'src/app/page.tsx'),`"use client"; import {TopBar} from "@/components/top-bar"; import {CommandCenter} from "@/components/command-center"; import {CalendarWidget} from "@/components/widgets/calendar-widget"; import {ExpensesWidget} from "@/components/widgets/expenses-widget"; import {IdeaWidget} from "@/components/widgets/idea-widget"; import {ChannelIdeaWidget} from "@/components/widgets/channel-idea-widget"; import {MusicWidget} from "@/components/widgets/music-widget"; import {TodoWidget} from "@/components/widgets/todo-widget"; import {HuntsWidget} from "@/components/widgets/hunts-widget"; import {WealthWidget} from "@/components/widgets/wealth-widget"; import {TravelWidget} from "@/components/widgets/travel-widget"; import {CalendarExportControl} from "@/components/travel/calendar-export-control"; import {TripNotes} from "@/components/travel/trip-notes"; import {TripTodos} from "@/components/travel/trip-todos"; import {FlightChip} from "@/components/travel/flight-chip"; import {BudgetControl} from "@/components/travel/budget-control"; import {TripPanel} from "@/components/travel/trip-panel"; import {GuardedItineraryTimeline} from "@/components/travel/guarded-itinerary-timeline"; import {PlaceEnrichmentStatus} from "@/components/travel/place-enrichment-status"; import {TripLegs} from "@/components/travel/trip-journeys"; import {AddJourneyStop} from "@/components/travel/trip-journey"; import {useHubQuery} from "@/lib/hub-react"; import {api} from "../../convex/_generated/api"; import {notifyHubSessionChange} from "@/lib/hub-session-events"; function FixtureCalendarExport(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic browser export");return <CalendarExportControl tripId={trip?._id??null} hasItems={!!trip}/>}; function FixtureTripNotes(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic notes trip");const {data:full}=useHubQuery(api.trips.getFull,trip?{tripId:trip._id}:"skip");return full?<TripNotes key={full.trip._id} tripId={full.trip._id} notes={full.trip.notes} notesRevision={full.trip.notesRevision??0}/>:null}; function FixtureChecklist(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic checklist trip");return trip?<section id="fixture-checklist"><TripTodos key={trip._id} tripId={trip._id}/></section>:null}; function FixtureBudget(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic budget trip");return trip?<section id="fixture-budget"><BudgetControl key={trip._id} tripId={trip._id} total={50}/></section>:null}; function FixtureSummary(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic summary trip");return <section id="fixture-summary">{trip?<TripPanel key={trip._id} tripId={trip._id}/>:null}</section>}; function FixtureLegs(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic legs trip");return trip?<section id="fixture-legs"><TripLegs key={trip._id} tripId={trip._id}/><div id="fixture-journey-add"><AddJourneyStop key={trip._id} tripId={trip._id}/></div></section>:null}; function FixtureItinerary(){const {data}=useHubQuery(api.trips.list);const trip=data?.find(t=>t.title==="Synthetic itinerary trip");const {data:full}=useHubQuery(api.trips.getFull,trip?{tripId:trip._id}:"skip");return full?<section id="fixture-itinerary"><PlaceEnrichmentStatus key={full.trip._id} tripId={full.trip._id}/><GuardedItineraryTimeline key={full.trip._id} tripId={full.trip._id} days={full.days} items={full.items} enabledCategories={["restaurants"]} onSetStatus={()=>{}} onRemoveItem={()=>{}} onAddItem={()=>{}}/></section>:null}; export default function Page(){return <main><TopBar/><CommandCenter/><button id="fixture-logout" onClick={async()=>{await fetch('/api/vault/session',{method:'DELETE'});notifyHubSessionChange(false)}}>Fixture logout</button><button id="fixture-login" onClick={()=>notifyHubSessionChange(true)}>Fixture login</button><CalendarWidget/><ExpensesWidget/><IdeaWidget/><ChannelIdeaWidget/><MusicWidget/><TodoWidget/><HuntsWidget/><WealthWidget/><section id="fixture-travel-widget"><TravelWidget/></section><section id="fixture-calendar-export"><FixtureCalendarExport/></section><FixtureTripNotes/><FixtureChecklist/><FixtureBudget/><FixtureSummary/><FixtureLegs/><FixtureItinerary/><section id="fixture-flight"><FlightChip/></section></main>}`);
    const p=await port(),site=await port(),web=await port(),debug=await port(),url=`http://127.0.0.1:${p}`,origin=`http://127.0.0.1:${web}`;
    server=spawn(backend,['--interface','127.0.0.1','--port',String(p),'--site-proxy-port',String(site),'--instance-name',instance,'--instance-secret',backendSecret,'--disable-beacon',path.join(tmp,'db.sqlite')],{cwd:app,stdio:'ignore'});
    await until(async()=>{try{return(await fetch(url+'/version')).ok}catch{return false}},'local backend');
    const key=run(backend,['keygen','admin-key','--instance-name',instance,'--instance-secret',backendSecret],process.env);
    const env={PATH:process.env.PATH,HOME:tmp,CONVEX_SELF_HOSTED_URL:url,CONVEX_SELF_HOSTED_ADMIN_KEY:key,CI:'1'};
    const convex=path.join(root,'node_modules/.bin/convex');
    run(convex,['dev','--once','--typecheck','disable','--codegen','disable'],env);
    run(convex,['env','set','PROJECT_HUB_VAULT_SESSION_SECRET',sessionSecret],env);
    run(convex,['env','set','VAULT_ROOT_TOKEN',fixtureVault],env);
    run(convex,['env','set','VAULT_ACCESS_TOKEN',fixtureVault],env);
    run(convex,['run','ideas:_save',JSON.stringify({day:'2030-01-01',ideaText:'Synthetic product idea',channelLogline:'Synthetic channel idea'})],env);
    run(convex,['run','wealth:_setAiIncome',JSON.stringify({source:'music-house',streamsTotal:12345,balanceUsd:4.5,balanceGbp:3.5,estUsd:43.2,historyJson:'[]'})],env);
    const client=new ConvexHttpClient(url);
    await client.mutation(anyApi.projects.upsert,{slug:'fixture-private',name:'Synthetic protected project',status:'active',vaultSession:session});
    await client.mutation(anyApi.todos.add,{text:'Synthetic protected todo',vaultSession:session});
    const rival=new ConvexHttpClient(url);
    await client.mutation(anyApi.wealth.checkinSavings,{valueGBP:1250,expectedTarget:null,vaultSession:session});
    const manualCash=await client.mutation(anyApi.wealth.setCashValue,{valueGBP:75.42,expectedTarget:null,vaultSession:session});
    let cashRows=(await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.cash.assets;
    assert.equal(cashRows.find(row=>row.label==='Savings (Revolut)').lastValueGBP,1250);
    assert.equal(cashRows.find(row=>row.label==='Cash').lastValueGBP,75.42);
    await assert.rejects(client.mutation(anyApi.wealth.upsertAsset,{category:'cash',label:'Cash',lastValueGBP:30,vaultSession:session}),/already exists/);
    cashRows=(await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.cash.assets;
    assert.deepEqual(cashRows.filter(row=>row.label==='Cash').map(row=>row.lastValueGBP),[75.42]);
    for (const row of cashRows) await client.mutation(anyApi.wealth.removeAsset,{id:row._id,expectedRevision:row.revision,vaultSession:session});
    assert.ok(manualCash.id);
    console.log('Disposable backend preserved savings and rejected a duplicate Cash account.');
    for (let i=0;i<5;i++) {
      const creations=await Promise.allSettled([
        client.mutation(anyApi.wealth.setCashValue,{valueGBP:10,expectedTarget:null,vaultSession:session}),
        rival.mutation(anyApi.wealth.setCashValue,{valueGBP:11,expectedTarget:null,vaultSession:session}),
        client.mutation(anyApi.wealth.upsertAsset,{category:'cash',label:'Cash',lastValueGBP:15,vaultSession:session}),
      ]);
      assert.equal(creations.filter(result=>result.status==='fulfilled').length,1);
      const created=creations.find(result=>result.status==='fulfilled').value;
      const id=typeof created==='string'?created:created.id;
      const writes=await Promise.allSettled([
        client.mutation(anyApi.wealth.upsertAsset,{id,expectedRevision:0,category:'cash',label:'Cash',lastValueGBP:12,vaultSession:session}),
        rival.mutation(anyApi.wealth.setManualAssetValue,{id,expectedRevision:0,label:'Cash',category:'cash',valueGBP:13,vaultSession:session}),
        client.mutation(anyApi.wealth.setCashValue,{expectedTarget:{id,revision:0},valueGBP:14,vaultSession:session}),
        rival.mutation(anyApi.wealth.removeAsset,{id,expectedRevision:0,vaultSession:session}),
      ]);
      assert.equal(writes.filter(result=>result.status==='fulfilled').length,1);
      const row=(await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.cash?.assets.find(asset=>asset._id===id);
      if(row){assert.equal(row.revision,1);assert.ok([12,13,14].includes(row.lastValueGBP));await client.mutation(anyApi.wealth.removeAsset,{id,expectedRevision:1,vaultSession:session});}
      const savings=await Promise.allSettled([
        client.mutation(anyApi.wealth.checkinSavings,{expectedTarget:null,valueGBP:20,vaultSession:session}),
        rival.mutation(anyApi.wealth.checkinSavings,{expectedTarget:null,valueGBP:21,vaultSession:session}),
        client.mutation(anyApi.wealth.upsertAsset,{category:'cash',label:'Savings (Revolut)',lastValueGBP:22,vaultSession:session}),
      ]);
      assert.equal(savings.filter(result=>result.status==='fulfilled').length,1);
      const target=(await client.query(anyApi.wealth.getSavingsCheckin,{vaultSession:session})).target;
      await client.mutation(anyApi.wealth.removeAsset,{id:target.id,expectedRevision:target.revision,vaultSession:session});
    }
    console.log('Five real-backend manual asset, delete, Cash-create and savings-create races preserved one winner each.');
    for (const kind of ['events','expenses']) {
      for (let i=0;i<10;i++) {
        const id=kind==='events'
          ? await client.mutation(anyApi.events.create,{title:'Race fixture',start:1,vaultSession:session})
          : await client.mutation(anyApi.expenses.add,{name:'Race fixture',amountGBP:1,vaultSession:session});
        const api=kind==='events'?anyApi.events:anyApi.expenses;
        const firstPatch=kind==='events'?{title:'First'}:{name:'First'};
        const secondPatch=kind==='events'?{title:'Second'}:{name:'Second'};
        const results=await Promise.allSettled([
          client.mutation(api.update,{id,expectedRevision:0,...firstPatch,vaultSession:session}),
          rival.mutation(api.update,{id,expectedRevision:0,...secondPatch,vaultSession:session}),
        ]);
        assert.equal(results.filter(r=>r.status==='fulfilled').length,1,`${kind} concurrent updates`);
        assert.equal(results.filter(r=>r.status==='rejected').length,1,`${kind} concurrent updates`);
        const row=(await client.query(api.list,{vaultSession:session})).find(x=>x._id===id);
        assert.equal(row.revision,1);
        assert.ok(['First','Second'].includes(kind==='events'?row.title:row.name));
        await client.mutation(api.remove,{id,expectedRevision:1,vaultSession:session});
        const secondId=kind==='events'
          ? await client.mutation(anyApi.events.create,{title:'Delete race fixture',start:1,vaultSession:session})
          : await client.mutation(anyApi.expenses.add,{name:'Delete race fixture',amountGBP:1,vaultSession:session});
        const deleteRace=await Promise.allSettled([
          client.mutation(api.update,{id:secondId,expectedRevision:0,...firstPatch,vaultSession:session}),
          rival.mutation(api.remove,{id:secondId,expectedRevision:0,vaultSession:session}),
        ]);
        assert.equal(deleteRace.filter(r=>r.status==='fulfilled').length,1,`${kind} update/delete race`);
        assert.equal(deleteRace.filter(r=>r.status==='rejected').length,1,`${kind} update/delete race`);
        const survivor=(await client.query(api.list,{vaultSession:session})).find(x=>x._id===secondId);
        if(deleteRace[0].status==='fulfilled') {
          assert.equal(survivor.revision,1);
          assert.equal(kind==='events'?survivor.title:survivor.name,'First');
          await client.mutation(api.remove,{id:secondId,expectedRevision:1,vaultSession:session});
        } else assert.equal(survivor,undefined);
      }
    }
    console.log('Forty real-backend update/update and update/delete races passed.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic calendar export',vaultSession:session});
      const dayId=await client.mutation(anyApi.trips.addDay,{tripId,dayIndex:0,date:'2035-02-01',vaultSession:session});
      await client.mutation(anyApi.trips.addItem,{tripId,dayId,kind:'place',title:'Synthetic export '+i,startTime:'12:00',vaultSession:session});
      const results=await Promise.all([
        client.mutation(anyApi.trips.saveToCalendar,{tripId,vaultSession:session}),
        rival.mutation(anyApi.trips.saveToCalendar,{tripId,vaultSession:session}),
      ]);
      assert.equal(results.reduce((sum,result)=>sum+result.inserted,0),1);
      assert.equal(results.reduce((sum,result)=>sum+result.alreadyExported,0),1);
      const events=(await client.query(anyApi.events.list,{vaultSession:session})).filter(event=>event.title==='Synthetic export '+i);
      assert.equal(events.length,1);
      await client.mutation(anyApi.events.update,{id:events[0]._id,expectedRevision:0,title:'Edited export '+i,vaultSession:session});
      assert.equal((await client.mutation(anyApi.trips.saveToCalendar,{tripId,vaultSession:session})).needsReview,1);
      assert.ok((await client.query(anyApi.events.list,{vaultSession:session})).some(event=>event.title==='Edited export '+i));
      await client.mutation(anyApi.events.remove,{id:events[0]._id,expectedRevision:1,vaultSession:session});
      assert.equal((await client.mutation(anyApi.trips.saveToCalendar,{tripId,vaultSession:session})).removed,1);
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
    }
    console.log('Five concurrent calendar export races created one event each and preserved edits and removals.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic notes race',vaultSession:session});
      const results=await Promise.allSettled([
        client.mutation(anyApi.trips.update,{tripId,patch:{notes:'First'},expectedNotesRevision:0,vaultSession:session}),
        rival.mutation(anyApi.trips.update,{tripId,patch:{notes:'Second'},expectedNotesRevision:0,vaultSession:session}),
      ]);
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const trip=(await client.query(anyApi.trips.getFull,{tripId,vaultSession:session})).trip;
      assert.equal(trip.notesRevision,1);assert.ok(['First','Second'].includes(trip.notes));
      await client.mutation(anyApi.trips.update,{tripId,patch:{notes:trip.notes},expectedNotesRevision:0,vaultSession:session});
      await assert.rejects(client.mutation(anyApi.trips.update,{tripId,patch:{notes:trip.notes,budgetGbp:99},expectedNotesRevision:0,vaultSession:session}));
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
    }
    console.log('Five concurrent notes races preserved one winner; exact replay was safe.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic reorder race',vaultSession:session});
      const dayId=await client.mutation(anyApi.trips.addDay,{tripId,dayIndex:0,vaultSession:session});
      const ids=[];for(const title of ['A','B','C'])ids.push(await client.mutation(anyApi.trips.addItem,{tripId,dayId,title,kind:'place',vaultSession:session}));
      const choices=[[ids[2],ids[1],ids[0]],[ids[1],ids[0],ids[2]]];
      const results=await Promise.allSettled(choices.map((orderedItemIds,j)=>(j?rival:client).mutation(anyApi.trips.reorderItems,{dayId,orderedItemIds,expectedOrderedItemIds:ids,vaultSession:session})));
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const winner=results.findIndex(result=>result.status==='fulfilled');
      assert.deepEqual((await client.query(anyApi.trips.getFull,{tripId,vaultSession:session})).items.map(item=>item._id),choices[winner]);
      await client.mutation(anyApi.trips.reorderItems,{dayId,orderedItemIds:choices[winner],expectedOrderedItemIds:ids,vaultSession:session});
      await assert.rejects(client.mutation(anyApi.trips.reorderItems,{dayId,orderedItemIds:choices[1-winner],expectedOrderedItemIds:ids,vaultSession:session}));
      await assert.rejects(client.mutation(anyApi.trips.reorderItems,{dayId,orderedItemIds:[ids[0]],expectedOrderedItemIds:ids,vaultSession:session}));
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
    }
    console.log('Five concurrent itinerary reorders preserved one winner and exact replay.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic replace race',vaultSession:session});
      const dayId=await client.mutation(anyApi.trips.addDay,{tripId,dayIndex:0,vaultSession:session});
      const a=await client.mutation(anyApi.trips.addItem,{tripId,dayId,title:'A',kind:'place',vaultSession:session});
      const b=await client.mutation(anyApi.trips.addItem,{tripId,dayId,title:'B',kind:'place',vaultSession:session});
      const expectedItineraryVersion=await client.query(anyApi.trips.getItineraryVersion,{tripId,vaultSession:session});
      const results=await Promise.allSettled([
        client.mutation(anyApi.trips.reorderItems,{dayId,orderedItemIds:[b,a],expectedOrderedItemIds:[a,b],vaultSession:session}),
        rival.mutation(anyApi.trips.replaceItinerary,{tripId,expectedItineraryVersion,days:[{dayIndex:0,items:[{title:'Replacement',kind:'place'}]}],vaultSession:session}),
      ]);
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const titles=(await client.query(anyApi.trips.getFull,{tripId,vaultSession:session})).items.map(item=>item.title);
      assert.deepEqual(titles,results[0].status==='fulfilled'?['B','A']:['Replacement']);
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
    }
    console.log('Five concurrent reorder/replacement races preserved one winner.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic budget race',vaultSession:session});
      const results=await Promise.allSettled([
        client.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:100},expectedBudgetRevision:0,vaultSession:session}),
        rival.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:200},expectedBudgetRevision:0,vaultSession:session}),
      ]);
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const trip=(await client.query(anyApi.trips.getFull,{tripId,vaultSession:session})).trip;
      assert.equal(trip.budgetRevision,1);assert.ok([100,200].includes(trip.budgetGbp));
      await client.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:trip.budgetGbp},expectedBudgetRevision:0,vaultSession:session});
      await assert.rejects(client.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:trip.budgetGbp,title:'Stale title'},expectedBudgetRevision:0,vaultSession:session}));
      await assert.rejects(client.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:500},vaultSession:session}));
      await client.mutation(anyApi.trips.update,{tripId,patch:{notes:'Independent'},expectedNotesRevision:0,vaultSession:session});
      await assert.rejects(client.mutation(anyApi.trips.update,{tripId,patch:{budgetGbp:300,notes:'Stale'},expectedBudgetRevision:0,expectedNotesRevision:1,vaultSession:session}));
      const after=(await client.query(anyApi.trips.getFull,{tripId,vaultSession:session})).trip;
      assert.equal(after.budgetGbp,trip.budgetGbp);assert.equal(after.notes,'Independent');
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
    }
    console.log('Five concurrent budget races preserved one winner, independent notes and safe exact replay.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic checklist race',vaultSession:session});
      const shared={tripId,text:'Same task',operationId:`same-checklist-${i}-operation`,expectedRevision:0,vaultSession:session};
      const duplicates=await Promise.all([client.mutation(anyApi.tripExtras.addTodo,shared),rival.mutation(anyApi.tripExtras.addTodo,shared)]);
      assert.equal(duplicates[0],duplicates[1]);
      let state=await client.query(anyApi.tripExtras.getTodosState,{tripId,vaultSession:session});
      assert.equal(state.revision,1);assert.equal(state.todos.length,1);
      const choices=await Promise.allSettled([
        client.mutation(anyApi.tripExtras.addTodo,{...shared,operationId:`choice-checklist-${i}-first`,expectedRevision:1}),
        rival.mutation(anyApi.tripExtras.addTodo,{...shared,operationId:`choice-checklist-${i}-second`,expectedRevision:1}),
      ]);
      assert.equal(choices.filter(r=>r.status==='fulfilled').length,1);
      state=await client.query(anyApi.tripExtras.getTodosState,{tripId,vaultSession:session});
      assert.equal(state.revision,2);assert.equal(state.todos.length,2);
      const toggle={tripId,todoId:state.todos[0]._id,operationId:`toggle-checklist-${i}-operation`,expectedRevision:2,vaultSession:session};
      const reorder={tripId,orderedIds:state.todos.map(t=>t._id).reverse(),operationId:`reorder-checklist-${i}-operation`,expectedRevision:2,vaultSession:session};
      const competing=await Promise.allSettled([client.mutation(anyApi.tripExtras.toggleTodo,toggle),rival.mutation(anyApi.tripExtras.reorderTodos,reorder)]);
      assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);
      if(competing[0].status==='fulfilled') await client.mutation(anyApi.tripExtras.toggleTodo,toggle);
      else await client.mutation(anyApi.tripExtras.reorderTodos,reorder);
      state=await client.query(anyApi.tripExtras.getTodosState,{tripId,vaultSession:session});
      assert.equal(state.revision,3);assert.equal(state.todos.filter(t=>t.done).length,competing[0].status==='fulfilled'?1:0);
      await client.mutation(anyApi.trips.remove,{tripId,vaultSession:session});
      await client.mutation(anyApi.tripExtras.addTodo,shared);
      assert.equal(await client.query(anyApi.tripExtras.getTodosState,{tripId,vaultSession:session}),null);
    }
    console.log('Five real-backend checklist races preserved retry identity, revision and deletion.');
    for (let i=0;i<5;i++) {
      const tripId=await client.mutation(anyApi.trips.create,{title:'Synthetic deletion race',vaultSession:session});
      const other=await client.mutation(anyApi.trips.create,{title:'Synthetic other trip',vaultSession:session});
      const dayId=await client.mutation(anyApi.trips.addDay,{tripId,dayIndex:0,vaultSession:session});
      await assert.rejects(client.mutation(anyApi.trips.addItem,{tripId:other,dayId,title:'Wrong trip',kind:'place',vaultSession:session}));
      const expectedItineraryVersion=await client.query(anyApi.trips.getItineraryVersion,{tripId,vaultSession:session});
      const results=await Promise.allSettled([
        client.mutation(anyApi.trips.remove,{tripId,vaultSession:session}),
        rival.mutation(anyApi.trips.addDay,{tripId,dayIndex:1,vaultSession:session}),
        client.mutation(anyApi.trips.addItem,{tripId,dayId,title:'Race item',kind:'place',vaultSession:session}),
        rival.mutation(anyApi.trips.replaceItinerary,{tripId,expectedItineraryVersion,days:[{dayIndex:0,items:[{title:'Replacement',kind:'place'}]}],vaultSession:session}),
        client.mutation(anyApi.tripExtras.addLeg,{tripId,operationId:crypto.randomUUID(),city:'Race city',vaultSession:session}),
        rival.mutation(anyApi.tripExtras.addFlight,{tripId,segments:[],vaultSession:session}),
        client.mutation(anyApi.tripExtras.saveStay,{tripId,name:'Race stay',vaultSession:session}),
        rival.mutation(anyApi.tripExtras.addTodo,{tripId,text:'Race todo',operationId:`delete-race-${i}-operation`,expectedRevision:0,vaultSession:session}),
      ]);
      assert.equal(results[0].status,'fulfilled');
      assert.equal(await client.query(anyApi.trips.getFull,{tripId,vaultSession:session}),null);
      assert.deepEqual(await client.query(anyApi.tripIntegrityFixture.counts,{tripId}),[0,0,0,0,0,0]);
      await client.mutation(anyApi.trips.remove,{tripId:other,vaultSession:session});
    }
    console.log('Five concurrent deletion/child-write races left no orphan trip rows.');
    const browserWidgetTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic widget trip',vaultSession:session});
    await client.mutation(anyApi.trips.setActive,{tripId:browserWidgetTrip,expectedSelectionRevision:0,vaultSession:session});
    await client.mutation(anyApi.trips.update,{tripId:browserWidgetTrip,patch:{mode:'planner'},expectedMetadataRevision:1,vaultSession:session});
    const browserPlannerDraft=await client.mutation(anyApi.tripIntegrityFixture.seedPlannerConflict,{});
    const browserReviewDay=await client.mutation(anyApi.trips.addDay,{tripId:browserWidgetTrip,dayIndex:0,vaultSession:session});
    const browserReviewItem=await client.mutation(anyApi.trips.addItem,{tripId:browserWidgetTrip,dayId:browserReviewDay,kind:'transport',title:'Synthetic original stop',vaultSession:session});
    const browserExistingDraft=await client.mutation(anyApi.tripIntegrityFixture.seedExistingConflict,{tripId:browserWidgetTrip});
    const browserSummaryTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic summary trip',startDate:'2030-01-01',endDate:'2030-01-03',budgetGbp:200,vaultSession:session});
    const browserSummaryDay=await client.mutation(anyApi.trips.addDay,{tripId:browserSummaryTrip,dayIndex:0,vaultSession:session});
    await client.mutation(anyApi.trips.addItem,{tripId:browserSummaryTrip,dayId:browserSummaryDay,kind:'activity',title:'Synthetic item',priceGbp:12,vaultSession:session});
    await client.mutation(anyApi.tripExtras.saveStay,{tripId:browserSummaryTrip,name:'Synthetic stay',priceGbp:20,checkIn:'2030-01-01',checkOut:'2030-01-03',vaultSession:session});
    await client.mutation(anyApi.tripExtras.addFlight,{tripId:browserSummaryTrip,segments:[],priceGbp:7,vaultSession:session});
    const browserLegsTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic legs trip',vaultSession:session});
    const browserLegA=await client.mutation(anyApi.tripExtras.addLeg,{tripId:browserLegsTrip,operationId:crypto.randomUUID(),city:'Leg A',lat:1,lng:2,vaultSession:session});
    const browserLegB=await client.mutation(anyApi.tripExtras.addLeg,{tripId:browserLegsTrip,operationId:crypto.randomUUID(),city:'Leg B',lat:3,lng:4,vaultSession:session});
    const browserItineraryTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic itinerary trip',vaultSession:session});
    const browserItineraryDay=await client.mutation(anyApi.trips.addDay,{tripId:browserItineraryTrip,dayIndex:0,vaultSession:session});
    const browserItineraryIds=[];
    for(const [title,tag] of [['Visible A','restaurants'],['Hidden nature','nature'],['Visible B','restaurants']]) browserItineraryIds.push(await client.mutation(anyApi.trips.addItem,{tripId:browserItineraryTrip,dayId:browserItineraryDay,title,kind:'place',tags:[tag],vaultSession:session}));
    const browserBudgetTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic budget trip',budgetGbp:100,vaultSession:session});
    const browserChecklistTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic checklist trip',vaultSession:session});
    const browserNotesTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic notes trip',vaultSession:session});
    const browserExportTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic browser export',vaultSession:session});
    const browserExportDay=await client.mutation(anyApi.trips.addDay,{tripId:browserExportTrip,dayIndex:0,date:'2036-03-01',vaultSession:session});
    await client.mutation(anyApi.trips.addItem,{tripId:browserExportTrip,dayId:browserExportDay,kind:'place',title:'Synthetic exported event',startTime:'12:00',vaultSession:session});
    const activeHunts=[];
    for(let i=0;i<9;i++) activeHunts.push(await client.mutation(anyApi.hunts.add,{query:`Synthetic capacity ${i}`,vaultSession:session}));
    const paused=[];
    for(let i=0;i<2;i++) {
      const id=await client.mutation(anyApi.hunts.add,{query:`Synthetic paused ${i}`,vaultSession:session});
      await client.mutation(anyApi.hunts.update,{id,active:false,vaultSession:session});
      paused.push(id);
    }
    for(let i=0;i<5;i++) {
      const outcomes=await Promise.allSettled([
        client.mutation(anyApi.hunts.update,{id:paused[0],active:true,vaultSession:session}),
        rival.mutation(anyApi.hunts.update,{id:paused[1],active:true,vaultSession:session}),
      ]);
      assert.equal(outcomes.filter(r=>r.status==='fulfilled').length,1);
      let all=await client.query(anyApi.hunts.list,{vaultSession:session});
      assert.equal(all.filter(h=>h.active).length,10);
      await client.mutation(anyApi.hunts.update,{id:outcomes[0].status==='fulfilled'?paused[0]:paused[1],active:false,vaultSession:session});
      const addOrResume=await Promise.allSettled([
        client.mutation(anyApi.hunts.update,{id:paused[0],active:true,vaultSession:session}),
        rival.mutation(anyApi.hunts.add,{query:'Synthetic add race',vaultSession:session}),
      ]);
      assert.equal(addOrResume.filter(r=>r.status==='fulfilled').length,1);
      all=await client.query(anyApi.hunts.list,{vaultSession:session});
      assert.equal(all.filter(h=>h.active).length,10);
      if(addOrResume[0].status==='fulfilled') await client.mutation(anyApi.hunts.update,{id:paused[0],active:false,vaultSession:session});
      else await client.mutation(anyApi.hunts.remove,{id:addOrResume[1].value,vaultSession:session});
    }
    for(const id of [...activeHunts,...paused]) await client.mutation(anyApi.hunts.remove,{id,vaultSession:session});
    console.log('Ten concurrent hunt-capacity races passed without provider calls.');
    const admin=new ConvexHttpClient(url), rivalAdmin=new ConvexHttpClient(url);
    admin.setAdminAuth(key);rivalAdmin.setAdminAuth(key);
    const revisionAsset=(await client.mutation(anyApi.wealth.setCashValue,{valueGBP:10,expectedTarget:null,vaultSession:session})).id;
    await client.mutation(anyApi.wealth.setCashValue,{valueGBP:11,expectedTarget:{id:revisionAsset,revision:0},vaultSession:session});
    await assert.rejects(admin.mutation(anyApi.wealth._setAssetValue,{id:revisionAsset,valueGBP:99,pricedAt:1,expectedRevision:0}),/changed/);
    const revisionRace=await Promise.allSettled([
      admin.mutation(anyApi.wealth._setAssetValue,{id:revisionAsset,valueGBP:12,pricedAt:2,expectedRevision:1}),
      rivalAdmin.mutation(anyApi.wealth._setAssetValue,{id:revisionAsset,valueGBP:13,pricedAt:2,expectedRevision:1}),
    ]);
    assert.equal(revisionRace.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(revisionRace.filter(result=>result.status==='rejected').length,1);
    const revisionRow=(await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.cash.assets.find(row=>row._id===revisionAsset);
    assert.equal(revisionRow.revision,2);assert.ok([12,13].includes(revisionRow.lastValueGBP));
    await assert.rejects(admin.mutation(anyApi.wealth._removeAssetForRefresh,{id:revisionAsset,expectedRevision:1}),/changed/);
    assert.ok((await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.cash.assets.some(row=>row._id===revisionAsset));
    await admin.mutation(anyApi.wealth._removeAssetForRefresh,{id:revisionAsset,expectedRevision:2});
    console.log('Disposable backend rejected a stale refresh and stale cleanup, and serialized simultaneous same-revision refreshes.');
    for(let i=0;i<10;i++) {
      const id=await client.mutation(anyApi.hunts.add,{query:'Synthetic run claim',vaultSession:session});
      const tokens=['fixture-a-'+i,'fixture-b-'+i];
      const claims=await Promise.all([
        admin.mutation(anyApi.hunts._claimRun,{id,token:tokens[0],scheduled:false}),
        rivalAdmin.mutation(anyApi.hunts._claimRun,{id,token:tokens[1],scheduled:true}),
      ]);
      assert.equal(claims.filter(Boolean).length,1);
      const winner=claims[0]?0:1;
      await assert.rejects(admin.mutation(anyApi.hunts._recordRun,{id,token:tokens[1-winner],result:'Stale',found:false}));
      await admin.mutation(anyApi.hunts._recordRun,{id,token:tokens[winner],result:'Synthetic',found:false});
      assert.equal(await admin.mutation(anyApi.hunts._claimRun,{id,token:'stale-schedule-'+i,scheduled:true}),null);
      await client.mutation(anyApi.hunts.remove,{id,vaultSession:session});
    }
    console.log('Ten concurrent manual/scheduled hunt claims passed without provider calls.');
    for(let i=0;i<5;i++) {
      const id=await client.mutation(anyApi.hunts.add,{query:'Synthetic request replay',vaultSession:session});
      const other=await client.mutation(anyApi.hunts.add,{query:'Synthetic other hunt',vaultSession:session});
      const requestId='fixture-request-race-'+String(i).padStart(4,'0'),tokens=['replay-a-'+i,'replay-b-'+i];
      const claims=await Promise.all([
        admin.mutation(anyApi.hunts._claimRun,{id,token:tokens[0],scheduled:false,requestId,expectedRevision:0}),
        rivalAdmin.mutation(anyApi.hunts._claimRun,{id,token:tokens[1],scheduled:false,requestId,expectedRevision:0}),
      ]);
      assert.equal(claims.filter(x=>x?.hunt).length,1);
      assert.equal(claims.filter(x=>x?.replay?.state==='running').length,1);
      const winner=claims[0]?.hunt?0:1;
      await admin.mutation(anyApi.hunts._recordRun,{id,token:tokens[winner],result:'Synthetic result',found:false});
      assert.deepEqual(await admin.mutation(anyApi.hunts._claimRun,{id,token:'stale-version-'+i,scheduled:false,requestId:'fixture-stale-version-'+String(i).padStart(4,'0'),expectedRevision:0}),{stale:true});
      assert.deepEqual(await client.action(anyApi.hunts.runNow,{id,requestId,expectedRevision:0,vaultSession:session}),{found:false,summary:'Synthetic result'});
      await assert.rejects(client.action(anyApi.hunts.runNow,{id:other,requestId,expectedRevision:0,vaultSession:session}));
      await assert.rejects(client.action(anyApi.hunts.runNow,{id,requestId,expectedRevision:0}));
      await client.mutation(anyApi.hunts.remove,{id,vaultSession:session});
      await client.mutation(anyApi.hunts.remove,{id:other,vaultSession:session});
    }
    console.log('Five durable request replay races passed without provider calls.');
    for(let i=0;i<5;i++) {
      const id=await client.mutation(anyApi.hunts.add,{query:'Synthetic blocked recovery',vaultSession:session});
      const token='fixture-block-'+i;
      await admin.mutation(anyApi.hunts._claimRun,{id,token,scheduled:false});
      await admin.mutation(anyApi.hunts._markRunBlocked,{id,token});
      const results=await Promise.allSettled([
        client.mutation(anyApi.hunts.clearBlocked,{id,expectedToken:token,vaultSession:session}),
        rival.mutation(anyApi.hunts.clearBlocked,{id,expectedToken:token,vaultSession:session}),
      ]);
      assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
      assert.equal(results.filter(r=>r.status==='rejected').length,1);
      const row=(await client.query(anyApi.hunts.list,{vaultSession:session})).find(h=>h._id===id);
      assert.equal(row.active,false);assert.equal(row.runClaim,undefined);
      await client.mutation(anyApi.hunts.remove,{id,vaultSession:session});
    }
    console.log('Five blocked-hunt recovery races passed; hunts remained paused.');
    const nextEnv={PATH:process.env.PATH,HOME:tmp,NODE_ENV:'development',NEXT_TELEMETRY_DISABLED:'1',NEXT_PUBLIC_CONVEX_URL:url,PROJECT_HUB_VAULT_SESSION_SECRET:sessionSecret,NEXT_FONT_GOOGLE_MOCKED_RESPONSES:fontFixture};
    next=spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port',String(web)],{cwd:app,env:nextEnv,stdio:'ignore',detached:true});
    await until(async()=>{if(next.exitCode!==null)throw Error('Next exited');try{return(await fetch(origin+'/api/vault/session')).ok}catch{return false}},'local Next',900);
    chrome=spawn(process.env.HUB_TEST_CHROME || '/usr/bin/google-chrome',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-proxy-server',`--remote-debugging-port=${debug}`,`--user-data-dir=${tmp}/chrome`,'about:blank'],{stdio:'ignore',detached:true});
    await until(async()=>{try{return(await fetch(`http://127.0.0.1:${debug}/json/version`)).ok}catch{return false}},'Chrome');
    first=await tab(debug);await first.send('Page.navigate',{url:origin+'/'});
    await until(()=>first.eval(`(document.body?.innerText.match(/Vault sign-in required/g)||[]).length>=5`),'anonymous widgets locked',500);
    assert.equal(await first.eval(`document.body.innerText.includes('Synthetic product idea')||document.body.innerText.includes('Synthetic channel idea')`),false);
    assert.equal(await first.eval(`document.body.innerText.includes('12,345')||document.body.innerText.includes('$4.50')`),false);
    assert.equal(await first.eval(`document.body.innerText.includes('£0.00')`),false);
    assert.equal(await first.eval(`document.querySelector('input[placeholder="Subscription name"]').disabled`),true);
    await first.send('Network.setCookie',{name:'project-hub-vault-session',value:session,domain:'127.0.0.1',path:'/api/vault',httpOnly:true,expires});
    await first.send('Page.reload');
    await until(()=>first.eval(`document.body.innerText.includes('No expenses yet')&&[...document.querySelectorAll('button')].some(e=>e.textContent.trim()==='Add event')`),'signed-in first tab',500);
    second=await tab(debug);await second.send('Page.navigate',{url:origin+'/'});
    await until(()=>second.eval(`document.body.innerText.includes('No expenses yet')`),'signed-in second tab',500);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic protected todo')`)&&await second.eval(`document.body.innerText.includes('Synthetic protected todo')`),'real todo provider in both tabs',300);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic product idea')&&document.body.innerText.includes('Synthetic channel idea')`)&&await second.eval(`document.body.innerText.includes('Synthetic product idea')&&document.body.innerText.includes('Synthetic channel idea')`),'idea widgets in both tabs',300);
    await until(async()=>await first.eval(`document.body.innerText.includes('12,345')&&document.body.innerText.includes('$4.50')`)&&await second.eval(`document.body.innerText.includes('12,345')&&document.body.innerText.includes('$4.50')`),'music income in both tabs',300);
    console.log('Both synthetic idea widgets verified in two tabs.');
    console.log('Fixture authenticated in both tabs.');
    await until(async()=>await first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic widget trip')`)&&await second.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic widget trip')`),'protected Travel widget in two tabs',300);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Nature').click()`);
    await until(async()=>{const trip=(await client.query(anyApi.trips.getFull,{tripId:browserWidgetTrip,vaultSession:session})).trip;return trip.metadataRevision===3&&trip.categories?.join() === 'nature'},'category update confirmed',300);
    await until(()=>second.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Restaurants')?.getAttribute('aria-pressed')==='false'`),'category update reaches other tab',300);
    await second.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Restaurants').click()`);
    await until(async()=>{const trip=(await client.query(anyApi.trips.getFull,{tripId:browserWidgetTrip,vaultSession:session})).trip;return trip.metadataRevision===4&&trip.categories?.join() === 'nature,restaurants'},'second category update confirmed',300);
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Restaurants')?.getAttribute('aria-pressed')==='true'`),'second category reaches first tab',300);
    console.log('Actual parent Travel widget synchronized revision-guarded category edits in two tabs; unrelated child views were stubbed.');

    await until(async()=>await first.eval(`document.querySelector('#fixture-summary')?.innerText.includes('£59')`)&&await second.eval(`document.querySelector('#fixture-summary')?.innerText.includes('£59')`),'summary totals in both tabs',300);
    const extraFlight=await client.mutation(anyApi.tripExtras.addFlight,{tripId:browserSummaryTrip,segments:[],priceGbp:9,vaultSession:session});
    await until(async()=>await first.eval(`document.querySelector('#fixture-summary')?.innerText.includes('£68')`)&&await second.eval(`document.querySelector('#fixture-summary')?.innerText.includes('£68')`),'summary updates in both tabs',300);
    await client.mutation(anyApi.tripExtras.removeFlight,{flightId:extraFlight,vaultSession:session});
    await until(()=>first.eval(`document.querySelector('#fixture-summary')?.innerText.includes('£59')`),'summary returns after removal',300);
    console.log('Actual trip summary combined itinerary, stay and flight costs and updated in two tabs.');

    await until(async()=>await first.eval(`!!document.querySelector('#fixture-legs button[aria-label="Car to Leg B"]:not(:disabled)')`)&&await second.eval(`!!document.querySelector('#fixture-legs button[aria-label="Car to Leg B"]:not(:disabled)')`),'protected leg editors ready in two tabs',300);
    await first.eval(`document.querySelector('#fixture-legs button[aria-label="Car to Leg B"]').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-legs').innerText.includes('Route unavailable')`),'no-key route result shown',300);
    await until(async()=>{const legs=await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session});return legs[1]?.transportMode==='car'&&legs[1]?.revision===1},'protected mode saved',300);
    await until(()=>second.eval(`document.querySelector('#fixture-legs button[aria-label="Car to Leg B"]')?.getAttribute('aria-pressed')==='true'`),'mode reaches other tab',300);
    await second.eval(`document.querySelector('#fixture-legs button[aria-label="move down"]:not(:disabled)').click()`);
    await until(async()=>{const legs=await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session});return legs[0]?._id===browserLegB&&legs[1]?._id===browserLegA},'protected reorder saved',300);
    await until(()=>first.eval(`!!document.querySelector('#fixture-legs button[aria-label="Car to Leg A"]')`),'reorder reaches other tab',300);
    console.log('Actual leg editor saved a mode with no provider key and synchronized a guarded reorder across tabs.');

    await client.mutation(anyApi.tripIntegrityFixture.seedEnrichment,{tripId:browserItineraryTrip,phase:'prepared'});
    await until(async()=>await first.eval(`document.querySelector('#fixture-itinerary')?.innerText.includes('Clear preparation')`)&&await second.eval(`document.querySelector('#fixture-itinerary')?.innerText.includes('Clear preparation')`),'prepared enrichment appears in both tabs',300);
    await first.eval(`[...document.querySelectorAll('#fixture-itinerary button')].find(x=>x.textContent.includes('Clear preparation')).click()`);
    await until(async()=>(await client.query(anyApi.trips.getPlaceEnrichmentState,{tripId:browserItineraryTrip,vaultSession:session}))===null,'prepared claim cleared',300);
    await until(()=>second.eval(`!document.querySelector('#fixture-itinerary')?.innerText.includes('Clear preparation')`),'recovery reaches other tab',300);
    const startedRun=await client.mutation(anyApi.tripIntegrityFixture.seedEnrichment,{tripId:browserItineraryTrip,phase:'provider_started'});
    await until(async()=>await first.eval(`document.querySelector('#fixture-itinerary')?.innerText.includes('outcome may be uncertain')`)&&await second.eval(`document.querySelector('#fixture-itinerary')?.innerText.includes('outcome may be uncertain')`),'uncertain run visible in both tabs',300);
    assert.equal(await first.eval(`document.querySelector('#fixture-itinerary').innerText.includes('Clear preparation')`),false);
    await client.mutation(anyApi.tripIntegrityFixture.removeEnrichment,{id:startedRun});
    console.log('Actual enrichment control cleared a prepared claim across tabs and retained a provider-started claim for review.');

    const browserHunt=await client.mutation(anyApi.hunts.add,{query:'Synthetic browser hunt',vaultSession:session});
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic browser hunt')`)&&await second.eval(`document.body.innerText.includes('Synthetic browser hunt')`),'hunt displayed in both tabs',300);
    await first.eval(`document.querySelector('button[aria-label="Check now"]').click()`);
    await until(()=>first.eval(`document.body.innerText.includes('Blocked before any provider request')`),'blocked request visible',300);
    await until(()=>second.eval(`document.body.innerText.includes('Blocked before any provider request')`),'blocked request visible in other tab',300);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.body.innerText.includes('Blocked before any provider request')`),'blocked request survives reload',500);
    assert.equal(await first.eval(`document.querySelector('button[aria-label="Check now"]').disabled`),true);
    await until(()=>second.eval(`[...document.querySelectorAll('button')].some(x=>x.textContent.includes('Clear blocked state and pause'))`),'blocked claim visible in second tab',300);
    await second.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Clear blocked state and pause')).click()`);
    await until(async()=>{const row=(await client.query(anyApi.hunts.list,{vaultSession:session})).find(h=>h._id===browserHunt);return row&&!row.active&&!row.runClaim},'blocked recovery pauses hunt',300);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Dismiss status')).click()`);
    await until(()=>second.eval(`!document.body.innerText.includes('Blocked before any provider request')`),'dismissal reaches other tab',300);
    await client.mutation(anyApi.hunts.remove,{id:browserHunt,vaultSession:session});
    console.log('Actual hunt widget preserved a blocked request across tabs and reload; recovery paused it without provider calls.');
    let intercepted=false,count=0;
    first.on('Fetch.requestPaused',async event=>{await first.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:502,responseHeaders:[{name:'content-type',value:'application/json'}],body:Buffer.from(JSON.stringify({error:'The operation could not be confirmed. Check its current state before trying again.'})).toString('base64')});intercepted=true;count++;});
    const intercept=async stage=>{intercepted=false;count=0;await first.send('Fetch.enable',{patterns:[{urlPattern:'*/api/vault/hub/call',requestStage:stage}]});};
    const endIntercept=async label=>{await until(()=>intercepted,label);await first.send('Fetch.disable');};
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].some(x=>x.textContent.includes('Saved plans for this trip'))`),'existing planner requests visible',300);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].find(x=>x.textContent.includes('Saved plans for this trip')).click()`);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review request').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic proposed stop')&&document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic original stop')`),'current and proposed itinerary visible',300);
    await first.eval(`document.querySelector('#fixture-travel-widget input[type=checkbox]').click()`);
    await client.mutation(anyApi.trips.updateItem,{itemId:browserReviewItem,patch:{title:'Synthetic newer owner edit'},vaultSession:session});
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic newer owner edit')&&!document.querySelector('#fixture-travel-widget input[type=checkbox]')?.checked`),'newer edit resets confirmation',300);
    await first.eval(`document.querySelector('#fixture-travel-widget input[type=checkbox]').click()`);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Apply reviewed itinerary').click()`);
    await endIntercept('lost reviewed planner response injected');
    await until(async()=>((await client.query(anyApi.trips.listPlannerDrafts,{tripId:browserWidgetTrip,vaultSession:session})).find(d=>d._id===browserExistingDraft)?.state)==='applied','reviewed plan committed',300);
    assert.deepEqual((await client.query(anyApi.trips.getFull,{tripId:browserWidgetTrip,vaultSession:session})).items.map(item=>item.title),['Synthetic proposed stop']);
    await first.send('Page.reload');
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].some(x=>x.textContent.includes('Saved plans for this trip'))`),'reviewed planner after reload',500);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].find(x=>x.textContent.includes('Saved plans for this trip')).click()`);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review request').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('This request was applied.')`),'reviewed apply confirmed after reload',300);
    console.log('Actual existing-trip review reset on a newer edit and recovered a lost apply response after reload.');
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review previous itinerary').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic newer owner edit')&&document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic proposed stop')&&!!document.querySelector('#fixture-travel-widget input[type=checkbox]')`),'restore comparison visible',300);
    await first.eval(`document.querySelector('#fixture-travel-widget input[type=checkbox]').click()`);
    const currentItem=(await client.query(anyApi.trips.getFull,{tripId:browserWidgetTrip,vaultSession:session})).items[0];
    await client.mutation(anyApi.trips.updateItem,{itemId:currentItem._id,patch:{title:'Synthetic later generated edit'},vaultSession:session});
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].some(x=>x.textContent.trim()==='Review previous itinerary')`),'changed trip closes prior restore review',300);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review previous itinerary').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic later generated edit')&&!!document.querySelector('#fixture-travel-widget input[type=checkbox]')&&!document.querySelector('#fixture-travel-widget input[type=checkbox]').checked`),'newer trip edit resets restore confirmation',300);
    await first.eval(`document.querySelector('#fixture-travel-widget input[type=checkbox]').click()`);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Restore previous itinerary').click()`);
    await endIntercept('lost planner restore response injected');
    await until(async()=>!!(await client.query(anyApi.trips.getPlannerRestoreReview,{draftId:browserExistingDraft,vaultSession:session}))?.restoreOperationId,'planner restore committed',300);
    assert.deepEqual((await client.query(anyApi.trips.getFull,{tripId:browserWidgetTrip,vaultSession:session})).items.map(item=>item.title),['Synthetic newer owner edit']);
    await first.send('Page.reload');
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].some(x=>x.textContent.includes('Saved plans for this trip'))`),'restoration review after reload',500);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget details summary')].find(x=>x.textContent.includes('Saved plans for this trip')).click()`);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review request').click()`);
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].some(x=>x.textContent.trim()==='Review previous itinerary')`),'previous itinerary control ready',300);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget button')].find(x=>x.textContent.trim()==='Review previous itinerary').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('The previous itinerary was restored.')`),'restore confirmation after reload',300);
    console.log('Actual previous-itinerary restore reset on a newer edit and recovered a lost response after reload.');
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Saved planner requests')`),'saved planner request visible',300);
    await first.eval(`document.querySelector('#fixture-travel-widget details summary').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic saved stop')`),'saved planner itinerary visible',300);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget li')].find(x=>x.innerText.includes('Synthetic saved plan')).querySelector('button').click()`);
    await endIntercept('lost planner recovery response injected');
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget')?.innerText.includes('Saving could not be confirmed')`),'planner uncertainty shown',300);
    let recoveredDraft=(await client.query(anyApi.trips.listNewPlannerDrafts,{vaultSession:session})).find(d=>d._id===browserPlannerDraft);
    assert.equal(recoveredDraft.state,'applied');
    assert.equal((await client.query(anyApi.trips.list,{vaultSession:session})).filter(t=>t.active)[0]._id,browserWidgetTrip);
    await first.send('Page.reload');
    await until(()=>first.eval(`!!document.querySelector('#fixture-travel-widget details summary')`),'planner recovery after reload',500);
    await first.eval(`document.querySelector('#fixture-travel-widget details summary').click()`);
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-travel-widget li')].find(x=>x.innerText.includes('Synthetic saved plan'))?.innerText.includes('Open saved trip')`),'saved planner trip available after reload',300);
    await first.eval(`[...document.querySelectorAll('#fixture-travel-widget li')].find(x=>x.innerText.includes('Synthetic saved plan')).querySelector('button').click()`);
    await until(()=>first.eval(`document.querySelector('#fixture-travel-widget a[aria-label="open expanded trip planner"]')?.getAttribute('href')===${JSON.stringify('/travel/'+recoveredDraft.tripId)}`),'saved planner trip opened',300);
    recoveredDraft=(await client.query(anyApi.trips.listNewPlannerDrafts,{vaultSession:session})).find(d=>d._id===browserPlannerDraft);
    assert.equal((await client.query(anyApi.trips.list,{vaultSession:session})).filter(t=>t.title==='Synthetic saved plan').length,1);
    console.log('Actual planner recovery preserved the active trip and recovered a lost response after reload without another planner call.');
    const setInput=async(selector,value)=>first.eval(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const typeActive=async value=>{await first.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});await first.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,nativeVirtualKeyCode:65,modifiers:2});await first.send('Input.insertText',{text:value});};
    await setInput('#fixture-legs input[placeholder="Add destination (city)…"]','Synthetic editor retry');
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-legs button')].find(x=>x.textContent.trim()==='Add').click()`);
    await endIntercept('editor add committed response replaced');
    await until(()=>first.eval(`document.querySelector('#fixture-legs').innerText.includes('Pending stop: Synthetic editor retry')`),'editor retains uncertain add',300);
    assert.equal((await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session})).filter(l=>l.city==='Synthetic editor retry').length,1);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.querySelector('#fixture-legs').innerText.includes('Pending stop: Synthetic editor retry')`),'editor add survives reload',500);
    await until(()=>first.eval(`!![...document.querySelectorAll('#fixture-legs button')].find(x=>x.textContent.includes('Retry the same stop')&&!x.disabled)`),'editor retry enabled',300);
    await first.eval(`[...document.querySelectorAll('#fixture-legs button')].find(x=>x.textContent.includes('Retry the same stop')).click()`);
    try { await until(()=>first.eval(`!document.querySelector('#fixture-legs').innerText.includes('Pending stop: Synthetic editor retry')`),'editor retry confirmed',300); }
    catch (error) { console.error('Editor retry fixture state:', await first.eval(`document.querySelector('#fixture-legs')?.innerText`), 'saved synthetic legs:', (await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session})).map(l=>({city:l.city,revision:l.revision}))); throw error; }
    let addedLegs=await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session});
    assert.equal(addedLegs.filter(l=>l.city==='Synthetic editor retry').length,1);
    await client.mutation(anyApi.tripExtras.removeLeg,{legId:addedLegs.find(l=>l.city==='Synthetic editor retry')._id,expectedRevision:0,vaultSession:session});
    await until(()=>first.eval(`!![...document.querySelectorAll('#fixture-journey-add button')].find(x=>x.textContent.includes('add stop')&&!x.disabled)`),'journey add ready',300);
    await first.eval(`[...document.querySelectorAll('#fixture-journey-add button')].find(x=>x.textContent.includes('add stop')).click()`);
    await setInput('#fixture-journey-add input[placeholder="city…"]','Synthetic journey retry');
    await until(()=>first.eval(`!![...document.querySelectorAll('#fixture-journey-add li button')].find(x=>x.innerText.includes('Synthetic journey retry'))`),'synthetic journey result visible',300);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-journey-add li button')].find(x=>x.innerText.includes('Synthetic journey retry')).click()`);
    await endIntercept('journey add committed response replaced');
    await until(()=>first.eval(`document.querySelector('#fixture-journey-add').innerText.includes('Pending stop: Synthetic journey retry')`),'journey retains uncertain add',300);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.querySelector('#fixture-journey-add')?.innerText.includes('Pending stop: Synthetic journey retry')`),'journey add survives reload',500);
    await until(()=>first.eval(`!![...document.querySelectorAll('#fixture-journey-add button')].find(x=>x.textContent.includes('Retry the same stop')&&!x.disabled)`),'journey retry enabled',300);
    await first.eval(`[...document.querySelectorAll('#fixture-journey-add button')].find(x=>x.textContent.includes('Retry the same stop')).click()`);
    await until(()=>first.eval(`!document.querySelector('#fixture-journey-add').innerText.includes('Pending stop: Synthetic journey retry')`),'journey retry confirmed',300);
    addedLegs=await client.query(anyApi.tripExtras.listLegs,{tripId:browserLegsTrip,vaultSession:session});
    assert.equal(addedLegs.filter(l=>l.city==='Synthetic journey retry').length,1);
    await client.mutation(anyApi.tripExtras.removeLeg,{legId:addedLegs.find(l=>l.city==='Synthetic journey retry')._id,expectedRevision:0,vaultSession:session});
    console.log('Both actual add-stop controls recovered a committed response loss after reload without duplicate stops.');

    await until(async()=>await first.eval(`!!document.querySelector('#fixture-flight input:not(:disabled)')`)&&await second.eval(`!!document.querySelector('#fixture-flight input:not(:disabled)')`),'flight lookup authenticated in two tabs',300);
    await setInput('#fixture-flight input','BA432');
    await until(()=>first.eval(`!document.querySelector('#fixture-flight button').disabled`),'flight lookup button ready',300);
    await first.eval(`document.querySelector('#fixture-flight button').click()`);
    try { await until(()=>first.eval(`document.querySelector('#fixture-flight').innerText.includes('Flight status disabled')`),'flight lookup without provider key',300); }
    catch (error) { console.error('Flight fixture state:', await first.eval(`document.querySelector('#fixture-flight').innerText`)); throw error; }
    assert.equal(await first.eval(`document.querySelector('#fixture-flight input').value`),'BA432');
    console.log('Actual flight lookup used the authenticated route with no provider key or external call.');
    await until(async()=>await first.eval(`document.querySelectorAll('#fixture-itinerary button[aria-label="drag to reorder"]:not(:disabled)').length===2`)&&await second.eval(`document.querySelectorAll('#fixture-itinerary button[aria-label="drag to reorder"]:not(:disabled)').length===2`),'filtered itinerary controls ready',300);
    await first.send('Page.bringToFront');
    await first.eval(`document.querySelector('#fixture-itinerary').scrollIntoView({block:'center'})`);
    const dragBoxes=await first.eval(`Array.from(document.querySelectorAll('#fixture-itinerary button[aria-label="drag to reorder"]')).map(e=>{const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})`);
    await intercept('Response');
    await first.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBoxes[1].x,y:dragBoxes[1].y});
    await first.send('Input.dispatchMouseEvent',{type:'mousePressed',x:dragBoxes[1].x,y:dragBoxes[1].y,button:'left',buttons:1,clickCount:1});
    await first.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBoxes[1].x,y:dragBoxes[1].y-10,button:'left',buttons:1});
    await delay(200);
    for (const fraction of [0.35,0.65,1]) {
      await first.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:dragBoxes[1].x+(dragBoxes[0].x-dragBoxes[1].x)*fraction,y:dragBoxes[1].y+(dragBoxes[0].y-dragBoxes[1].y)*fraction,button:'left',buttons:1});
      await delay(100);
    }
    await first.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragBoxes[0].x,y:dragBoxes[0].y,button:'left',buttons:0,clickCount:1});
    await endIntercept('lost itinerary reorder response injected');
    await until(()=>first.eval(`document.querySelector('#fixture-itinerary').innerText.includes('could not be confirmed')`),'itinerary reorder uncertainty shown',300);
    const moved=(await client.query(anyApi.trips.getFull,{tripId:browserItineraryTrip,vaultSession:session})).items.map(item=>item._id);
    assert.deepEqual(moved,[browserItineraryIds[2],browserItineraryIds[1],browserItineraryIds[0]]);
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-itinerary button')].some(button=>button.textContent.includes('Retry the same reorder')&&!button.disabled)`),'itinerary retry enabled',300);
    // dnd-kit removes its click suppressor on a timer after pointer release.
    await delay(1200);
    await first.eval(`[...document.querySelectorAll('#fixture-itinerary button')].find(button=>button.textContent.includes('Retry the same reorder')).click()`);
    await until(()=>second.eval(`Array.from(document.querySelectorAll('#fixture-itinerary li')).map(e=>e.innerText).join('|').includes('Visible B')&&document.querySelector('#fixture-itinerary li')?.innerText.includes('Visible B')`),'filtered itinerary reaches second tab',300);
    assert.deepEqual((await client.query(anyApi.trips.getFull,{tripId:browserItineraryTrip,vaultSession:session})).items.map(item=>item._id),moved);
    try { await until(()=>first.eval(`!document.querySelector('#fixture-itinerary').innerText.includes('could not be confirmed')&&!document.querySelector('#fixture-itinerary').innerText.includes('Updating itinerary')&&document.querySelectorAll('#fixture-itinerary button[aria-label="drag to reorder"]:not(:disabled)').length===2`),'itinerary retry settled',300); }
    catch (error) { console.error('Synthetic itinerary retry diagnostic:', JSON.stringify({ first:await first.eval(`({text:document.querySelector('#fixture-itinerary')?.innerText,buttons:[...document.querySelectorAll('#fixture-itinerary button')].map(b=>({label:b.getAttribute('aria-label'),disabled:b.disabled,text:b.innerText}))})`), saved:(await client.query(anyApi.trips.getFull,{tripId:browserItineraryTrip,vaultSession:session})).items.map(item=>item.title) })); throw error; }
    console.log('Actual filtered itinerary drag preserved hidden items and safely retried a lost response.');
    await until(async()=>await first.eval(`!!document.querySelector('#fixture-budget input[aria-label="budget amount"]:not(:disabled)')`)&&await second.eval(`!!document.querySelector('#fixture-budget input[aria-label="budget amount"]:not(:disabled)')`),'budget controls authenticated',300);
    const budgetDrag=async value=>first.eval(`(()=>{const e=document.querySelector('#fixture-budget input[aria-label="budget amount"]');e.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    const budgetRelease=async()=>first.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]').dispatchEvent(new PointerEvent('pointerup',{bubbles:true}))`);
    await budgetDrag('300');
    await rival.mutation(anyApi.trips.update,{tripId:browserBudgetTrip,patch:{budgetGbp:200},expectedBudgetRevision:0,vaultSession:session});
    await until(()=>second.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]')?.value==='200'`),'remote budget in second tab',300);
    assert.equal(await first.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]').value`),'300');
    await budgetRelease();
    await until(()=>first.eval(`document.querySelector('#fixture-budget').innerText.includes('Budget changed elsewhere')`),'stale budget conflict',300);
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-budget button')].some(b=>b.textContent.includes('Apply my draft')&&!b.disabled)`),'budget rebase ready',300);
    await first.eval(`[...document.querySelectorAll('#fixture-budget button')].find(b=>b.textContent.includes('Apply my draft')).click()`);
    try { await until(()=>second.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]')?.value==='300'`),'rebased budget reaches second tab',300); } catch (error) { console.error('Synthetic budget diagnostic:', JSON.stringify({ first:await first.eval(`({text:document.querySelector('#fixture-budget')?.innerText,value:document.querySelector('#fixture-budget input')?.value})`), second:await second.eval(`({text:document.querySelector('#fixture-budget')?.innerText,value:document.querySelector('#fixture-budget input')?.value})`), saved:await client.query(anyApi.trips.getBudget,{tripId:browserBudgetTrip,vaultSession:session}) })); throw error; }
    await until(()=>first.eval(`!!document.querySelector('#fixture-budget input[aria-label="budget amount"]:not(:disabled)')`),'budget refreshed after conflict',300);
    await budgetDrag('400'); await intercept('Response'); await budgetRelease(); await endIntercept('lost budget response injected');
    await until(()=>first.eval(`document.querySelector('#fixture-budget').innerText.includes('could not be confirmed')`),'budget response loss shown',300);
    assert.equal((await client.query(anyApi.trips.getBudget,{tripId:browserBudgetTrip,vaultSession:session})).budgetGbp,400);
    const budgetJournalKey='project-hub:trip-budget:v1:'+browserBudgetTrip;
    const savedBudgetRequest=await first.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(budgetJournalKey)})).pending`);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]')?.value==='400'&&document.querySelector('#fixture-budget').innerText.includes('could not be confirmed')`),'budget recovery after reload',500);
    assert.deepEqual(await first.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(budgetJournalKey)})).pending`),savedBudgetRequest);
    await first.eval(`[...document.querySelectorAll('#fixture-budget button')].find(b=>b.textContent.includes('Retry the same change')).click()`);
    await until(()=>first.eval(`!!document.querySelector('#fixture-budget input[aria-label="budget amount"]:not(:disabled)')`),'budget replay confirmed',300);
    const savedBudget=await client.query(anyApi.trips.getBudget,{tripId:browserBudgetTrip,vaultSession:session});
    assert.deepEqual(savedBudget,{budgetGbp:400,revision:3});
    await first.eval(`document.querySelector('#fixture-budget input[aria-label="budget amount"]').scrollIntoView({block:'center'})`);
    const sliderBox=await first.eval(`(()=>{const r=document.querySelector('#fixture-budget input[aria-label="budget amount"]').getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height}})()`);
    const sliderX=value=>sliderBox.left+10+(sliderBox.width-20)*(value-50)/(6000-50);
    const sliderY=sliderBox.top+sliderBox.height/2;
    await first.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:sliderX(400),y:sliderY});
    await first.send('Input.dispatchMouseEvent',{type:'mousePressed',x:sliderX(400),y:sliderY,button:'left',buttons:1,clickCount:1});
    await first.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:sliderX(800),y:sliderY+40,button:'left',buttons:1});
    await first.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:sliderX(800),y:sliderY+40,button:'left',buttons:0,clickCount:1});
    await until(async()=>{const v=await client.query(anyApi.trips.getBudget,{tripId:browserBudgetTrip,vaultSession:session});return v.revision===4&&v.budgetGbp!==400},'budget mouse release outside slider',300);
    console.log('Actual budget control preserved a stale drag and recovered a committed response loss after reload in two tabs.');
    const lostHunt=await client.mutation(anyApi.hunts.add,{query:'Synthetic lost hunt response',vaultSession:session});
    await until(()=>first.eval(`document.body.innerText.includes('Synthetic lost hunt response')`),'lost-response hunt visible',300);
    await intercept('Response');
    await first.eval(`document.querySelector('button[aria-label="Check now"]').click()`);
    await endIntercept('lost hunt response injected');
    assert.equal(count,1);
    await until(()=>first.eval(`document.body.innerText.includes('Blocked before any provider request')`),'committed blocked status recovered',300);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.body.innerText.includes('Blocked before any provider request')`),'lost response status survives reload',500);
    assert.equal(await first.eval(`document.querySelector('button[aria-label="Check now"]').disabled`),true);
    assert.equal((await client.query(anyApi.hunts.list,{vaultSession:session})).find(h=>h._id===lostHunt).runClaim.state,'blocked');
    await until(()=>first.eval(`[...document.querySelectorAll('button')].some(x=>x.textContent.includes('Clear blocked state and pause'))`),'lost response blocked claim visible',300);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Clear blocked state and pause')).click()`);
    await until(async()=>{const row=(await client.query(anyApi.hunts.list,{vaultSession:session})).find(h=>h._id===lostHunt);return row&&!row.active&&!row.runClaim},'lost response blocked recovery',300);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Dismiss status')).click()`);
    await client.mutation(anyApi.hunts.remove,{id:lostHunt,vaultSession:session});
    console.log('Committed blocked request with a replaced response recovered across reload without retry.');
    const wealthId=await client.mutation(anyApi.wealth.upsertAsset,{category:'stocks',label:'Synthetic stocks',lastValueGBP:42.37,vaultSession:session});
    await until(async()=>await first.eval(`!!document.querySelector('button[aria-label="Edit Synthetic stocks value"]')`)&&await second.eval(`!!document.querySelector('button[aria-label="Edit Synthetic stocks value"]')`),'wealth asset in both tabs',300);
    await first.eval(`document.querySelector('button[aria-label="Edit Synthetic stocks value"]').click()`);
    await until(()=>first.eval(`!!document.querySelector('button[aria-label="Save value"]')`),'wealth editor open',300);
    await rival.mutation(anyApi.wealth.setManualAssetValue,{id:wealthId,expectedRevision:0,label:'Synthetic stocks',category:'stocks',valueGBP:100,vaultSession:session});
    await until(()=>second.eval(`document.body.innerText.includes('£100.00')`),'newer wealth value in second tab',300);
    await first.eval(`document.querySelector('button[aria-label="Save value"]').click()`);
    await until(()=>first.eval(`document.body.innerText.includes('The change could not be confirmed. Review the current asset')`),'wealth conflict shown',300);
    assert.equal(await first.eval(`document.querySelector('button[aria-label="Save value"]').parentElement.querySelector('input').value`),'42.37');
    assert.equal((await client.query(anyApi.wealth.getWealth,{vaultSession:session})).byCategory.stocks.assets.find(row=>row._id===wealthId).lastValueGBP,100);
    await client.mutation(anyApi.wealth.removeAsset,{id:wealthId,expectedRevision:1,vaultSession:session});
    await until(()=>first.eval(`!document.querySelector('button[aria-label="Save value"]')`),'wealth fixture removed',300);
    await first.eval(`document.querySelector('button[aria-label="Edit assets"]').click()`);
    await until(()=>first.eval(`!!document.querySelector('input[placeholder="Label (e.g. AAPL, House)"]')`),'wealth form open',300);
    await setInput('input[placeholder="Label (e.g. AAPL, House)"]','Synthetic lost asset');
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Save asset').click()`);
    await endIntercept('lost asset response injected');
    await until(()=>first.eval(`document.body.innerText.includes('Creation could not be confirmed')`),'uncertain asset creation shown',300);
    assert.equal(count,1);
    assert.equal(await first.eval(`document.querySelector('input[placeholder="Label (e.g. AAPL, House)"]').value`),'Synthetic lost asset');
    assert.equal(await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Save asset').disabled`),true);
    const lostWealth=await client.query(anyApi.wealth.getWealth,{vaultSession:session});
    const lostAsset=Object.values(lostWealth.byCategory).flatMap(group=>group.assets).find(row=>row.label==='Synthetic lost asset');
    assert.ok(lostAsset);await client.mutation(anyApi.wealth.removeAsset,{id:lostAsset._id,expectedRevision:lostAsset.revision,vaultSession:session});
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Close').click()`);
    console.log('Actual Wealth widget preserved a stale draft and an uncertain committed asset creation without retry.');
    await until(()=>first.eval(`[...document.querySelectorAll('#fixture-calendar-export button')].some(x=>x.textContent.includes('Save → Calendar')&&!x.disabled)`),'calendar export control ready',300);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-calendar-export button')].find(x=>x.textContent.includes('Save → Calendar')).click()`);
    await endIntercept('lost calendar export response injected');
    await until(()=>first.eval(`document.body.innerText.includes('Export could not be confirmed')`),'uncertain export shown',300);
    assert.equal(count,1);
    let exported=(await client.query(anyApi.events.list,{vaultSession:session})).filter(event=>event.title==='Synthetic exported event');
    assert.equal(exported.length,1);
    await first.eval(`[...document.querySelectorAll('#fixture-calendar-export button')].find(x=>x.textContent.includes('Save → Calendar')).click()`);
    await until(()=>first.eval(`document.body.innerText.includes('1 already exported')`),'export replay reports existing event',300);
    exported=(await client.query(anyApi.events.list,{vaultSession:session})).filter(event=>event.title==='Synthetic exported event');
    assert.equal(exported.length,1);
    await client.mutation(anyApi.events.remove,{id:exported[0]._id,expectedRevision:0,vaultSession:session});
    await client.mutation(anyApi.trips.remove,{tripId:browserExportTrip,vaultSession:session});
    console.log('Actual export control recovered a committed response loss without a duplicate event.');
    await until(async()=>await first.eval(`!!document.querySelector('textarea[placeholder^="Reservations"]')`)&&await second.eval(`!!document.querySelector('textarea[placeholder^="Reservations"]')`),'trip notes in both tabs',300);
    const setTripNotes=async value=>first.eval(`(()=>{const e=document.querySelector('textarea[placeholder^="Reservations"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await intercept('Response');await setTripNotes('First synthetic note');await endIntercept('lost notes response injected');
    await until(()=>first.eval(`document.body.innerText.includes('Notes could not be confirmed')`),'notes uncertainty shown',300);
    assert.equal((await client.query(anyApi.trips.getFull,{tripId:browserNotesTrip,vaultSession:session})).trip.notes,'First synthetic note');
    await setTripNotes('Later synthetic draft');await delay(1000);assert.equal(count,1);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Retry previous save')).click()`);
    await until(()=>second.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Later synthetic draft'`),'later notes reach second tab',300);
    let notesTrip=(await client.query(anyApi.trips.getFull,{tripId:browserNotesTrip,vaultSession:session})).trip;
    assert.equal(notesTrip.notesRevision,2);assert.equal(notesTrip.notes,'Later synthetic draft');
    await setTripNotes('My conflicting note');
    await rival.mutation(anyApi.trips.update,{tripId:browserNotesTrip,patch:{notes:'Remote synthetic note'},expectedNotesRevision:2,vaultSession:session});
    await until(()=>second.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Remote synthetic note'`),'remote notes reach second tab',300);
    await until(()=>first.eval(`document.body.innerText.includes('Notes could not be confirmed')`),'notes conflict shown',300);
    assert.equal(await first.eval(`document.querySelector('textarea[placeholder^="Reservations"]').value`),'My conflicting note');
    notesTrip=(await client.query(anyApi.trips.getFull,{tripId:browserNotesTrip,vaultSession:session})).trip;
    assert.equal(notesTrip.notes,'Remote synthetic note');assert.equal(notesTrip.notesRevision,3);
    await client.mutation(anyApi.trips.remove,{tripId:browserNotesTrip,vaultSession:session});
    console.log('Actual trip notes preserved a later draft through response loss and a two-tab conflict.');
    await until(async()=>await first.eval(`!!document.querySelector('#fixture-checklist input')`)&&await second.eval(`!!document.querySelector('#fixture-checklist input')`),'trip checklist in both tabs',300);
    const checkInput='#fixture-checklist input';
    await setInput(checkInput,'Synthetic checklist task');
    await until(()=>first.eval(`!document.querySelector('#fixture-checklist button:last-child').disabled`),'checklist add ready',300);
    await intercept('Response');
    await first.eval(`[...document.querySelectorAll('#fixture-checklist button')].find(x=>x.textContent.trim()==='Add').click()`);
    await endIntercept('lost checklist response injected');
    await until(()=>first.eval(`document.querySelector('#fixture-checklist')?.innerText.includes('could not be confirmed')`),'checklist uncertain response',300);
    assert.equal((await client.query(anyApi.tripExtras.getTodosState,{tripId:browserChecklistTrip,vaultSession:session})).todos.length,1);
    await setInput(checkInput,'Later checklist draft');
    const journalKey='project-hub:trip-todos:v1:'+browserChecklistTrip;
    const savedOperation=await first.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(journalKey)})).pending.operationId`);
    await first.send('Page.reload');
    await until(()=>first.eval(`document.querySelector('#fixture-checklist input')?.value==='Later checklist draft'&&document.querySelector('#fixture-checklist')?.innerText.includes('could not be confirmed')`),'checklist recovery after reload',500);
    assert.equal(await first.eval(`JSON.parse(sessionStorage.getItem(${JSON.stringify(journalKey)})).pending.operationId`),savedOperation);
    await first.eval(`[...document.querySelectorAll('#fixture-checklist button')].find(x=>x.textContent.includes('Retry the same change')).click()`);
    await until(()=>second.eval(`document.querySelector('#fixture-checklist')?.innerText.includes('Synthetic checklist task')`),'checklist item reaches second tab',300);
    await until(()=>first.eval(`!document.querySelector('#fixture-checklist button:last-child').disabled`),'checklist snapshot refreshed',300);
    assert.equal(await first.eval(`document.querySelector('#fixture-checklist input').value`),'Later checklist draft');
    assert.equal((await client.query(anyApi.tripExtras.getTodosState,{tripId:browserChecklistTrip,vaultSession:session})).todos.length,1);
    await first.eval(`document.querySelector('#fixture-checklist button[aria-label="mark done"]').click()`);
    await until(()=>second.eval(`!!document.querySelector('#fixture-checklist button[aria-label="mark not done"]')`),'checklist toggle reaches second tab',300);
    await until(()=>first.eval(`!!document.querySelector('#fixture-checklist button[aria-label="delete todo"]:not(:disabled)')`),'checklist delete ready',300);
    await first.eval(`document.querySelector('#fixture-checklist button[aria-label="delete todo"]').click()`);
    await until(()=>second.eval(`!document.querySelector('#fixture-checklist')?.innerText.includes('Synthetic checklist task')`),'checklist deletion reaches second tab',300);
    const checklist=await client.query(anyApi.tripExtras.getTodosState,{tripId:browserChecklistTrip,vaultSession:session});
    assert.equal(checklist.revision,3);assert.equal(checklist.todos.length,0);
    await client.mutation(anyApi.trips.remove,{tripId:browserChecklistTrip,vaultSession:session});
    console.log('Actual trip checklist recovered a committed response loss after reload and synced toggle/delete in two tabs.');
    await setInput('input[placeholder="Search..."]','Synthetic protected');
    await until(()=>first.eval(`document.body.innerText.includes('Synthetic protected project')&&document.body.innerText.includes('Synthetic protected todo')`),'private search results',300);
    await first.eval(`document.querySelector('input[placeholder="Search..."]').blur()`);
    const conflictId=await client.mutation(anyApi.expenses.add,{name:'Conflict fixture',amountGBP:5,vaultSession:session});
    await until(async()=>await first.eval(`document.body.innerText.includes('Conflict fixture')`)&&await second.eval(`document.body.innerText.includes('Conflict fixture')`),'conflict fixture in both tabs',300);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Conflict fixture').click()`);
    await until(()=>first.eval(`document.activeElement===document.querySelector('li input[type="text"]')`),'conflict draft focused');
    await typeActive('My conflict draft');
    await rival.mutation(anyApi.expenses.update,{id:conflictId,expectedRevision:0,name:'Newer remote value',vaultSession:session});
    await until(()=>second.eval(`document.body.innerText.includes('Newer remote value')`),'remote edit in second tab',300);
    assert.equal(await first.eval(`document.querySelector('li input[type="text"]').value`),'My conflict draft');
    await first.eval(`document.querySelector('li input[type="text"]').blur()`);
    await until(()=>first.eval(`document.body.innerText.includes('My conflict draft')&&document.body.innerText.includes('This expense changed elsewhere')`),'stale draft preserved after rejected save',300);
    const conflictRow=(await client.query(anyApi.expenses.list,{vaultSession:session})).find(x=>x._id===conflictId);
    assert.equal(conflictRow.name,'Newer remote value');assert.equal(conflictRow.revision,1);
    await client.mutation(anyApi.expenses.remove,{id:conflictId,expectedRevision:1,vaultSession:session});
    await until(()=>first.eval(`!document.body.innerText.includes('My conflict draft')`),'conflict fixture removed',300);
    console.log('Two-tab expense conflict preserved the draft and the newer record.');
    await setInput('input[placeholder="Subscription name"]','Synthetic subscription');await setInput('input[placeholder="0.00"]','12.50');
    await intercept('Request');await first.eval(`document.querySelector('button[aria-label="Add expense"]').click()`);await endIntercept('uncertain expense add');
    await until(()=>first.eval(`document.querySelector('input[placeholder="Subscription name"]').value==='Synthetic subscription'&&document.querySelector('input[placeholder="0.00"]').value==='12.50'&&document.body.innerText.includes('expense change could not be confirmed')`),'expense draft preserved');
    assert.equal((await client.query(anyApi.expenses.list,{vaultSession:session})).length,0);
    await first.eval(`document.querySelector('button[aria-label="Add expense"]').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic subscription')`)&&await second.eval(`document.body.innerText.includes('Synthetic subscription')`),'expense create in both tabs',300);
    console.log('Expense creation and uncertain draft verified.');
    await setInput('input[placeholder="Subscription name"]','Synthetic software');await setInput('input[placeholder="0.00"]','7.25');
    await intercept('Response');await first.eval(`document.querySelector('button[aria-label="Add expense"]').click()`);await endIntercept('lost expense response after commit');
    await until(async()=>await first.eval(`document.querySelector('input[placeholder="Subscription name"]').value==='Synthetic software'&&document.body.innerText.includes('expense change could not be confirmed')`)&&await second.eval(`document.body.innerText.includes('Synthetic software')`),'committed expense and uncertain draft',300);
    assert.equal(count,1);assert.equal((await client.query(anyApi.expenses.list,{vaultSession:session})).filter(x=>x.name==='Synthetic software').length,1);
    await setInput('input[placeholder="Subscription name"]','');await setInput('input[placeholder="0.00"]','');
    await first.eval(`(()=>{const li=[...document.querySelectorAll('li')].find(x=>x.innerText.includes('Synthetic subscription'));[...li.querySelectorAll('button')].find(x=>x.textContent.trim()==='Synthetic subscription').click()})()`);
    await until(()=>first.eval(`!!document.querySelector('li input[type="text"]')`),'compact expense edit input');
    await until(()=>first.eval(`document.activeElement===document.querySelector('li input[type="text"]')`),'compact expense edit focused');
    await typeActive('Expense draft');
    await intercept('Request');await first.eval(`document.querySelector('li input[type="text"]').blur()`);await endIntercept('uncertain compact edit');
    await until(async()=>await first.eval(`document.body.innerText.includes('Expense draft')&&document.body.innerText.includes('expense change could not be confirmed')`)&&await second.eval(`document.body.innerText.includes('Synthetic subscription')`),'compact expense edit retained');
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Expense draft').click()`);
    await until(()=>first.eval(`!!document.querySelector('li input[type="text"]')`),'retained compact input');
    await until(()=>first.eval(`document.activeElement===document.querySelector('li input[type="text"]')`),'retained compact input focused');
    await typeActive('Updated subscription');
    await first.eval(`document.querySelector('li input[type="text"]').blur()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Updated subscription')`)&&await second.eval(`document.body.innerText.includes('Updated subscription')`),'compact edit reaches both tabs',300);
    await first.eval(`document.querySelector('button[aria-label="Expand expenses"]').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"]')`),'expanded expenses');
    await first.eval(`(()=>{const li=[...document.querySelector('[role="dialog"]').querySelectorAll('li')].find(x=>x.innerText.includes('Updated subscription'));[...li.querySelectorAll('button')].find(x=>x.textContent.trim()==='12.5').click()})()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"] li input[type="number"]')`),'expanded amount input');
    await until(()=>first.eval(`document.activeElement===document.querySelector('[role="dialog"] li input[type="number"]')`),'expanded amount focused');
    await typeActive('15.25');
    await intercept('Request');await first.eval(`document.querySelector('[role="dialog"] li input[type="number"]').blur()`);await endIntercept('uncertain expanded edit');
    await until(()=>first.eval(`document.querySelector('[role="dialog"]').innerText.includes('15.25')&&document.querySelector('[role="dialog"]').innerText.includes('expense change could not be confirmed')`),'expanded expense edit retained');
    await first.eval(`[...document.querySelector('[role="dialog"]').querySelectorAll('button')].find(x=>x.textContent.trim()==='15.25').click()`);
    await until(()=>first.eval(`!!document.querySelector('[role="dialog"] li input[type="number"]')`),'retained expanded input');
    await until(()=>first.eval(`document.activeElement===document.querySelector('[role="dialog"] li input[type="number"]')`),'retained expanded input focused');
    await typeActive('15.26');
    await first.eval(`document.querySelector('[role="dialog"] li input[type="number"]').blur()`);
    await until(()=>second.eval(`[...document.querySelectorAll('li')].some(x=>x.innerText.includes('Updated subscription')&&x.innerText.includes('15.26'))`),'expanded edit reaches second tab',300);
    console.log('Expense edits verified in both views.');
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    await intercept('Request');
    await first.eval(`([...document.querySelectorAll('li')].find(x=>x.innerText.includes('Updated subscription'))).querySelector('button[aria-label="Delete expense"]').click()`);
    await endIntercept('uncertain compact expense delete');
    await until(async()=>await first.eval(`document.body.innerText.includes('expense change could not be confirmed')&&document.body.innerText.includes('Updated subscription')`)&&await second.eval(`document.body.innerText.includes('Updated subscription')`),'compact delete uncertainty shown');
    await first.eval(`([...document.querySelectorAll('li')].find(x=>x.innerText.includes('Updated subscription'))).querySelector('button[aria-label="Delete expense"]').click()`);
    await until(()=>second.eval(`!document.body.innerText.includes('Updated subscription')`),'compact expense delete reaches second tab',300);
    await first.eval(`document.querySelector('button[aria-label="Expand expenses"]').click()`);
    await until(()=>first.eval(`!![...document.querySelector('[role="dialog"]').querySelectorAll('li')].find(x=>x.innerText.includes('Synthetic software'))`),'expanded delete item');
    await intercept('Request');
    await first.eval(`([...document.querySelector('[role="dialog"]').querySelectorAll('li')].find(x=>x.innerText.includes('Synthetic software'))).querySelector('button[aria-label="Delete expense"]').click()`);
    await endIntercept('uncertain expanded expense delete');
    await until(async()=>await first.eval(`document.querySelector('[role="dialog"]').innerText.includes('expense change could not be confirmed')&&document.querySelector('[role="dialog"]').innerText.includes('Synthetic software')`)&&await second.eval(`document.body.innerText.includes('Synthetic software')`),'expanded delete uncertainty shown');
    await first.eval(`([...document.querySelector('[role="dialog"]').querySelectorAll('li')].find(x=>x.innerText.includes('Synthetic software'))).querySelector('button[aria-label="Delete expense"]').click()`);
    await until(()=>second.eval(`!document.body.innerText.includes('Synthetic software')`),'expanded expense delete reaches second tab',300);
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    console.log('Expense deletes verified in both views.');
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='Add event').click()`);
    await until(()=>first.eval(`!!document.querySelector('input[placeholder="Event title"]')`),'event form');
    await setInput('input[placeholder="Event title"]','Synthetic meeting');
    await first.eval(`(()=>{const d=new Date(Date.now()+86400000),p=n=>String(n).padStart(2,'0'),v=d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T12:00',e=document.querySelector('input[type="datetime-local"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await intercept('Request');await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);await endIntercept('uncertain event create');
    await until(()=>first.eval(`document.querySelector('input[placeholder="Event title"]').value==='Synthetic meeting'&&document.querySelector('[role="dialog"]').innerText.includes('calendar change could not be confirmed')`),'event draft preserved');
    assert.equal((await client.query(anyApi.events.list,{vaultSession:session})).length,0);
    await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);
    await until(()=>second.eval(`document.body.innerText.includes('Synthetic meeting')`),'event create reaches second tab',300);
    console.log('Calendar creation and uncertain draft verified.');
    await until(()=>first.eval(`document.querySelector('[role="dialog"]')?.innerText.includes('Add event')`),'month view after save');
    await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Add event').click()`);
    await until(()=>first.eval(`!!document.querySelector('input[placeholder="Event title"]')`),'second event form');
    await setInput('input[placeholder="Event title"]','Synthetic delayed event');
    await first.eval(`(()=>{const d=new Date(Date.now()+86400000),p=n=>String(n).padStart(2,'0'),v=d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T14:00',e=document.querySelector('input[type="datetime-local"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,v);e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await intercept('Response');await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);await endIntercept('lost event response after commit');
    await until(async()=>await first.eval(`document.querySelector('input[placeholder="Event title"]').value==='Synthetic delayed event'&&document.querySelector('[role="dialog"]').innerText.includes('calendar change could not be confirmed')`)&&await second.eval(`document.body.innerText.includes('Synthetic delayed event')`),'committed event and uncertain form',300);
    assert.equal(count,1);assert.equal((await client.query(anyApi.events.list,{vaultSession:session})).filter(x=>x.title==='Synthetic delayed event').length,1);
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Synthetic meeting')).click()`);
    await until(()=>first.eval(`document.querySelector('input[placeholder="Event title"]')?.value==='Synthetic meeting'`),'event edit form');
    const meeting=(await client.query(anyApi.events.list,{vaultSession:session})).find(x=>x.title==='Synthetic meeting');
    await setInput('input[placeholder="Event title"]','My calendar draft');
    await rival.mutation(anyApi.events.update,{id:meeting._id,expectedRevision:0,title:'Newer calendar value',vaultSession:session});
    await until(()=>second.eval(`document.body.innerText.includes('Newer calendar value')`),'remote calendar edit in second tab',300);
    await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);
    await until(()=>first.eval(`document.querySelector('input[placeholder="Event title"]')?.value==='My calendar draft'&&document.querySelector('[role="dialog"]').innerText.includes('This event changed elsewhere')`),'stale calendar draft retained',300);
    const currentMeeting=(await client.query(anyApi.events.list,{vaultSession:session})).find(x=>x._id===meeting._id);
    assert.equal(currentMeeting.title,'Newer calendar value');assert.equal(currentMeeting.revision,1);
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    await client.mutation(anyApi.events.update,{id:meeting._id,expectedRevision:1,title:'Synthetic meeting',vaultSession:session});
    await until(()=>first.eval(`document.body.innerText.includes('Synthetic meeting')`),'calendar fixture restored',300);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Synthetic meeting')).click()`);
    await until(()=>first.eval(`document.querySelector('input[placeholder="Event title"]')?.value==='Synthetic meeting'`),'calendar edit reopened');
    console.log('Two-tab calendar conflict preserved the draft and the newer record.');
    await setInput('input[placeholder="Event title"]','Updated meeting');
    await intercept('Request');await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);await endIntercept('uncertain event edit');
    await until(()=>first.eval(`document.querySelector('input[placeholder="Event title"]').value==='Updated meeting'&&document.querySelector('[role="dialog"]').innerText.includes('calendar change could not be confirmed')`),'event edit retained');
    await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Save').click()`);
    await until(()=>second.eval(`document.body.innerText.includes('Updated meeting')`),'event edit reaches second tab',300);
    await first.eval(`document.querySelector('[role="dialog"] button[aria-label="close"]').click()`);
    await first.eval(`[...document.querySelectorAll('button')].find(x=>x.textContent.includes('Updated meeting')).click()`);
    await until(()=>first.eval(`!![...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Delete')`),'event delete control');
    await intercept('Request');await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Delete').click()`);await endIntercept('uncertain event delete');
    await until(()=>first.eval(`document.querySelector('[role="dialog"]').innerText.includes('calendar change could not be confirmed')`),'event delete uncertainty shown');
    await first.eval(`[...document.querySelectorAll('[role="dialog"] button')].find(x=>x.textContent.trim()==='Delete').click()`);
    await until(()=>second.eval(`!document.body.innerText.includes('Updated meeting')`),'event delete reaches second tab',300);
    const logoutNotesTrip=await client.mutation(anyApi.trips.create,{title:'Synthetic notes trip',vaultSession:session});
    await client.mutation(anyApi.trips.update,{tripId:logoutNotesTrip,patch:{notes:'Private saved note'},expectedNotesRevision:0,vaultSession:session});
    await until(async()=>await first.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Private saved note'`)&&await second.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Private saved note'`),'saved trip notes visible in both tabs',300);
    await client.mutation(anyApi.wealth.upsertAsset,{category:'stocks',label:'Synthetic private wealth',lastValueGBP:123456.78,vaultSession:session});
    await until(async()=>await first.eval(`!!document.querySelector('button[aria-label="Edit Synthetic private wealth value"]')`)&&await second.eval(`!!document.querySelector('button[aria-label="Edit Synthetic private wealth value"]')`),'wealth data visible in both tabs',300);
    await first.eval(`document.getElementById('fixture-logout').click()`);
    await until(async()=>await first.eval(`(document.body.innerText.match(/Vault sign-in required/g)||[]).length>=5&&!document.body.innerText.includes('Synthetic product idea')&&!document.body.innerText.includes('Synthetic channel idea')&&!document.body.innerText.includes('12,345')&&!document.body.innerText.includes('Synthetic protected todo')&&!document.querySelector('button[aria-label="Edit Synthetic private wealth value"]')&&!document.querySelector('textarea[placeholder^="Reservations"]')&&!document.querySelector('#fixture-flight input')&&!document.querySelector('#fixture-budget input')&&!document.querySelector('#fixture-itinerary li')&&!document.querySelector('#fixture-summary')?.innerText.includes('£59')&&!document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic widget trip')&&!document.querySelector('#fixture-travel-widget')?.textContent.includes('Synthetic saved plan')&&!document.querySelector('#fixture-travel-widget')?.textContent.includes('Synthetic proposed stop')`)&&await second.eval(`(document.body.innerText.match(/Vault sign-in required/g)||[]).length>=5&&!document.body.innerText.includes('Synthetic product idea')&&!document.body.innerText.includes('Synthetic channel idea')&&!document.body.innerText.includes('12,345')&&!document.body.innerText.includes('Synthetic protected todo')&&!document.querySelector('button[aria-label="Edit Synthetic private wealth value"]')&&!document.querySelector('textarea[placeholder^="Reservations"]')&&!document.querySelector('#fixture-flight input')&&!document.querySelector('#fixture-budget input')&&!document.querySelector('#fixture-itinerary li')&&!document.querySelector('#fixture-summary')?.innerText.includes('£59')&&!document.querySelector('#fixture-travel-widget')?.innerText.includes('Synthetic widget trip')&&!document.querySelector('#fixture-travel-widget')?.textContent.includes('Synthetic saved plan')&&!document.querySelector('#fixture-travel-widget')?.textContent.includes('Synthetic proposed stop')`),'both tabs lock',30);
    await first.eval(`document.querySelector('input[placeholder="Search..."]').focus()`);
    await until(()=>first.eval(`!document.body.innerText.includes('Synthetic protected project')&&!document.body.innerText.includes('Synthetic protected todo')&&document.body.innerText.includes('Upcoming events unavailable')`),'search and command clear on logout',300);
    await first.send('Network.setCookie',{name:'project-hub-vault-session',value:session,domain:'127.0.0.1',path:'/api/vault',httpOnly:true,expires});
    await first.eval(`document.getElementById('fixture-login').click()`);
    await until(async()=>await first.eval(`document.body.innerText.includes('Synthetic protected todo')`)&&await second.eval(`document.body.innerText.includes('Synthetic protected todo')`),'both todo providers reload on login',100);
    await until(async()=>await first.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Private saved note'`)&&await second.eval(`document.querySelector('textarea[placeholder^="Reservations"]')?.value==='Private saved note'`),'trip notes reload after sign-in',300);
    await first.eval(`document.getElementById('fixture-logout').click()`);
    await until(async()=>await first.eval(`!document.body.innerText.includes('Synthetic protected todo')`)&&await second.eval(`!document.body.innerText.includes('Synthetic protected todo')`),'both todo providers clear on second logout',30);
    console.log('PASS isolated Chrome + actual calendar and expenses widgets, Next routes and disposable Convex: locked state, create/edit/delete, uncertain drafts and committed-response-loss behavior, two-tab updates and sign-out. Synthetic records only.');
  }finally{
    first?.close();second?.close();
    for(const proc of [chrome,next])if(proc&&proc.exitCode===null){try{process.kill(-proc.pid,'SIGTERM')}catch{}await Promise.race([new Promise(r=>proc.once('exit',r)),delay(3000)]);}
    if(server&&server.exitCode===null){server.kill('SIGTERM');await new Promise(r=>server.once('exit',r));}
    fs.rmSync(tmp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
