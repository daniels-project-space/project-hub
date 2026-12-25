/* eslint-disable @typescript-eslint/no-require-imports -- Disposable Node integration fixture. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const { ConvexHttpClient } = require('convex/browser');
const { anyApi } = require('convex/server');
const { jsonToConvex } = require('convex/values');

const root = path.resolve(__dirname, '../..');
const backend = process.env.CONVEX_LOCAL_BACKEND || '/opt/youtube-automation/bin/convex-local-backend';
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('data and wealth-action entry paths require a scoped credential on an isolated backend', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-notes-auth-'));
  const name = `hub-notes-${crypto.randomBytes(8).toString('hex')}`;
  const secret = crypto.randomBytes(32).toString('hex');
  const rootToken = crypto.randomBytes(32).toString('hex');
  const sessionSecret = crypto.randomBytes(32).toString('hex');
  let server;
  const run = (command, args, env) => {
    const result = spawnSync(command, args, { cwd: dir, env, encoding: 'utf8', timeout: 90000 });
    if (result.status !== 0) throw new Error('Disposable backend setup failed');
    return result.stdout.trim();
  };
  try {
    fs.mkdirSync(path.join(dir, 'convex', 'lib'), { recursive: true });
    for (const file of ['notes.ts', 'todos.ts', 'widgets.ts', 'events.ts', 'expenses.ts', 'settings.ts', 'projects.ts', 'jarvisContext.ts', 'wealth.ts', 'wealthActions.ts', 'alerts.ts', 'hunts.ts', 'huntActions.ts', 'ideas.ts', 'travelActions.ts', 'renderActions.ts', 'travelCache.ts', 'trips.ts', 'tripExtras.ts', 'secrets.ts', 'vaultAuth.ts', 'schema.ts']) fs.copyFileSync(path.join(root, 'convex', file), path.join(dir, 'convex', file));
    // This adapter exists only in the disposable, network-isolated backend.
    fs.writeFileSync(path.join(dir, 'convex/plannerFixture.ts'), `
      import { action, mutation, query } from './_generated/server';
      import { api, internal } from './_generated/api';
      import { v } from 'convex/values';
      export const seed = mutation({ args: {}, handler: async (ctx) => {
        await ctx.db.insert('secrets', { service: 'anthropic', keyName: 'ANTHROPIC_API_KEY', value: 'synthetic-only', scopes: [], aliases: [], sourceFiles: [] });
      }});
      export const jobs = query({ args: { tripId: v.id('trips') }, handler: async (ctx, { tripId }) => {
        const jobs = await ctx.db.system.query('_scheduled_functions').collect();
        return jobs.filter(job => JSON.stringify(job.args).includes(tripId)).map(job => job.name);
      }});
      export const snapshot = query({ args: { draftId: v.id('plannerDrafts') }, handler: async (ctx, { draftId }) => (await ctx.db.get(draftId))?.reviewedSnapshot });
      export const make = action({ args: { tripId: v.id('trips') }, handler: async (ctx, { tripId }) => {
        const { draftId } = await ctx.runMutation(internal.trips.beginPlannerDraft, { tripId, operationId: crypto.randomUUID(), requestFingerprint: 'f'.repeat(64) });
        await ctx.runMutation(internal.trips.savePlannerDraft, { draftId, days: [{ dayIndex: 0, items: [{ kind: 'place', title: 'Generated' }] }] });
        return draftId;
      }});
      export const makeNew = action({ args: {}, handler: async (ctx) => {
        const { draftId } = await ctx.runMutation(internal.trips.beginPlannerDraft, { operationId: crypto.randomUUID(), requestFingerprint: 'f'.repeat(64) });
        await ctx.runMutation(internal.trips.savePlannerDraft, { draftId, newTrip: { title: 'New race fixture' }, days: [{ dayIndex: 0, items: [{ kind: 'place', title: 'Generated' }] }] });
        return draftId;
      }});
      export const renameItem = mutation({ args: { itemId: v.id('tripItems') }, handler: async (ctx, { itemId }) => {
        await ctx.db.patch(itemId, { title: 'After upload' });
      }});
      export const uploadReplay = action({ args: { tripId: v.id('trips'), itemId: v.id('tripItems') }, handler: async (ctx, { tripId, itemId }) => {
        const uploadedImageId = await ctx.storage.store(new Blob(['synthetic image']));
        const image = await ctx.storage.getUrl(uploadedImageId);
        if (!image) throw new Error('Missing fixture upload');
        const args = { tripId, itemId, uploadedImageId, expected: { title: 'Upload fixture', kind: 'place', destCity: '' }, patch: { image } };
        const results = await Promise.all([ctx.runMutation(internal.trips._applyPlaceEnrichment, args), ctx.runMutation(internal.trips._applyPlaceEnrichment, args)]);
        await ctx.runMutation(api.plannerFixture.renameItem, { itemId });
        const replay = await ctx.runMutation(internal.trips._applyPlaceEnrichment, args);
        const rejectedId = await ctx.storage.store(new Blob(['synthetic rejected image']));
        const rejectedImage = await ctx.storage.getUrl(rejectedId);
        const rejectedArgs = { ...args, uploadedImageId: rejectedId, patch: { image: rejectedImage! } };
        const rejected = await Promise.all([ctx.runMutation(internal.trips._applyPlaceEnrichment, rejectedArgs), ctx.runMutation(internal.trips._applyPlaceEnrichment, rejectedArgs)]);
        return { results, replay, stillStored: !!(await ctx.storage.getUrl(uploadedImageId)), rejected, rejectedStored: !!(await ctx.storage.getUrl(rejectedId)) };
      }});
      export const claimPlace = action({ args: { tripId: v.id('trips'), token: v.string() }, handler: async (ctx, args) => {
        return await ctx.runMutation(internal.trips._claimPlaceEnrichment, args);
      }});
      export const startPlace = action({ args: { tripId: v.id('trips'), token: v.string() }, handler: async (ctx, args) => {
        return await ctx.runMutation(internal.trips._startPlaceEnrichmentProvider, args);
      }});
      export const releasePlace = action({ args: { tripId: v.id('trips'), token: v.string() }, handler: async (ctx, args) => {
        return await ctx.runMutation(internal.trips._releasePlaceEnrichment, args);
      }});
      export const applyPlace = action({ args: { tripId: v.id('trips'), itemId: v.id('tripItems') }, handler: async (ctx, { tripId, itemId }) => {
        return await ctx.runMutation(internal.trips._applyPlaceEnrichment, { tripId, itemId, expected: { title: 'Fixture', kind: 'place', destCity: '' }, patch: { link: 'https://provider.example/place' } });
      }});
    `);
    fs.copyFileSync(path.join(root, 'convex/lib/hubDataAuth.ts'), path.join(dir, 'convex/lib/hubDataAuth.ts'));
    fs.copyFileSync(path.join(root, 'convex/lib/tripIntegrity.ts'), path.join(dir, 'convex/lib/tripIntegrity.ts'));
    fs.copyFileSync(path.join(root, 'convex/lib/plannerShapes.ts'), path.join(dir, 'convex/lib/plannerShapes.ts'));
    fs.cpSync(path.join(root, 'convex/_generated'), path.join(dir, 'convex/_generated'), { recursive: true });
    fs.copyFileSync(path.join(root, 'package.json'), path.join(dir, 'package.json'));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
    const port = await freePort(); let site = await freePort(); while (site === port) site = await freePort();
    const url = `http://127.0.0.1:${port}`;
    server = spawn(backend, ['--interface', '127.0.0.1', '--port', String(port), '--site-proxy-port', String(site), '--instance-name', name, '--instance-secret', secret, '--disable-beacon', path.join(dir, 'db.sqlite')], { cwd: dir, stdio: 'ignore' });
    for (let i=0; i<100; i++) {
      if (server.exitCode !== null) throw new Error('Disposable backend exited');
      try { await fetch(url + '/version'); break; } catch { if (i===99) throw new Error('Disposable backend did not start'); await new Promise(resolve => setTimeout(resolve,200)); }
    }
    const key = run(backend, ['keygen','admin-key','--instance-name',name,'--instance-secret',secret], process.env);
    const env = { PATH: process.env.PATH, HOME: dir, CONVEX_SELF_HOSTED_URL:url, CONVEX_SELF_HOSTED_ADMIN_KEY:key, CI:'1' };
    const cli = path.join(root, 'node_modules/.bin/convex');
    run(cli, ['dev','--once','--typecheck','disable','--codegen','disable'], env);
    run(cli, ['env','set','VAULT_ROOT_TOKEN',rootToken], env);
    run(cli, ['env','set','VAULT_ACCESS_TOKEN',rootToken], env);
    run(cli, ['env','set','PROJECT_HUB_VAULT_SESSION_SECRET',sessionSecret], env);
    const client = new ConvexHttpClient(url);
    const id = await client.mutation(anyApi.notes.add, { text:'Synthetic note', vaultToken:rootToken });
    await assert.rejects(client.query(anyApi.notes.list, {}), /Vault authentication required/);
    for (const [fn,args] of [[anyApi.notes.add,{text:'Injected'}],[anyApi.notes.update,{id,text:'Changed'}],[anyApi.notes.remove,{id}],[anyApi.notes.reorder,{ids:[id]}]]) {
      await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    }
    const payload = Buffer.from(JSON.stringify({expiresAt:Date.now()+60000})).toString('base64url');
    const signature = crypto.createHmac('sha256',sessionSecret).update(payload).digest('base64url');
    const vaultSession = `${payload}.${signature}`;
    assert.equal((await client.query(anyApi.notes.list,{vaultSession}))[0].text,'Synthetic note');
    await client.mutation(anyApi.notes.update,{id,text:'Updated',vaultSession});
    await client.mutation(anyApi.notes.reorder,{ids:[id],vaultSession});
    assert.equal((await client.query(anyApi.notes.list,{vaultSession}))[0].text,'Updated');
    await client.mutation(anyApi.notes.remove,{id,vaultSession});
    assert.deepEqual(await client.query(anyApi.notes.list,{vaultSession}),[]);
    const widget = await client.mutation(anyApi.widgets.upsert,{type:'notes',position:0,enabled:true,config:{},vaultSession});
    await assert.rejects(client.query(anyApi.widgets.list, {}), /Vault authentication required/);
    for (const [fn,args] of [
      [anyApi.widgets.upsert,{type:'x',position:1,enabled:true,config:{}}],
      [anyApi.widgets.upsert,{id:widget,type:'x',position:1,enabled:false,config:{}}],
      [anyApi.widgets.remove,{id:widget}], [anyApi.widgets.reorder,{ids:[widget]}],
      [anyApi.widgets.setEnabled,{id:widget,enabled:false}], [anyApi.widgets.setSize,{id:widget,w:4,h:2}],
      [anyApi.widgets.seed,{}], [anyApi.widgets.reconcile,{types:['x']}], [anyApi.widgets.seedMissing,{}],
    ]) await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    assert.equal((await client.query(anyApi.widgets.list,{vaultSession}))[0].type,'notes');
    await client.mutation(anyApi.widgets.setEnabled,{id:widget,enabled:false,vaultSession});
    assert.equal((await client.query(anyApi.widgets.list,{vaultSession}))[0].enabled,false);
    await client.mutation(anyApi.widgets.remove,{id:widget,vaultSession});
    assert.deepEqual(await client.query(anyApi.widgets.list,{vaultSession}),[]);
    const event = await client.mutation(anyApi.events.create,{title:'Synthetic event',start:1,vaultSession});
    await assert.rejects(client.query(anyApi.events.list, {}), /Vault authentication required/);
    for (const [fn,args] of [[anyApi.events.create,{title:'Injected',start:2}],[anyApi.events.add,{title:'Injected',start:2}],[anyApi.events.update,{id:event,expectedRevision:0,title:'Changed'}],[anyApi.events.remove,{id:event,expectedRevision:0}]]) {
      await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    }
    assert.equal((await client.query(anyApi.events.list,{vaultSession}))[0].title,'Synthetic event');
    await client.mutation(anyApi.events.update,{id:event,expectedRevision:0,title:'Updated',vaultSession});
    await client.mutation(anyApi.events.remove,{id:event,expectedRevision:1,vaultSession});
    const expense = await client.mutation(anyApi.expenses.add,{name:'Synthetic expense',amountGBP:1,vaultSession});
    await assert.rejects(client.query(anyApi.expenses.list, {}), /Vault authentication required/);
    for (const [fn,args] of [[anyApi.expenses.add,{name:'Injected',amountGBP:2}],[anyApi.expenses.create,{name:'Injected',amountGBP:2}],[anyApi.expenses.update,{id:expense,expectedRevision:0,amountGBP:3}],[anyApi.expenses.remove,{id:expense,expectedRevision:0}],[anyApi.expenses.seedFromV1,{items:[{name:'Injected',amount:3}]}]]) {
      await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    }
    assert.equal((await client.query(anyApi.expenses.list,{vaultSession}))[0].amountGBP,1);
    await client.mutation(anyApi.expenses.update,{id:expense,expectedRevision:0,amountGBP:2,vaultSession});
    await client.mutation(anyApi.expenses.remove,{id:expense,expectedRevision:1,vaultSession});
    await client.mutation(anyApi.settings.set,{key:'fixture',value:'original',vaultSession});
    await assert.rejects(client.query(anyApi.settings.all, {}), /Vault authentication required/);
    await assert.rejects(client.mutation(anyApi.settings.set,{key:'fixture',value:'changed'}), /Vault authentication required/);
    assert.deepEqual(await client.query(anyApi.settings.all,{vaultSession}),{fixture:'original'});
    await client.mutation(anyApi.settings.set,{key:'fixture',value:'updated',vaultSession});
    assert.deepEqual(await client.query(anyApi.settings.all,{vaultSession}),{fixture:'updated'});
    for (const fn of [anyApi.wealthActions.refreshCrypto, anyApi.wealthActions.refreshPrices, anyApi.wealthActions.refreshAll, anyApi.wealthActions.pollRentalRevenue, anyApi.wealthActions.pollMusicIncome, anyApi.wealthActions.persistFx]) {
      await assert.rejects(client.action(fn, {}), /Vault authentication required/);
    }
    assert.equal((await client.action(anyApi.wealthActions.refreshCrypto, {vaultSession})).updated,0);
    for (const fn of [anyApi.wealth.getFxRate, anyApi.wealth.getWealth, anyApi.wealth.getLivePrices, anyApi.wealth.getMarginPositions, anyApi.wealth.getRentalRevenue, anyApi.wealth.getAiIncome, anyApi.wealth.getHistory, anyApi.wealth.getSavingsCheckin]) {
      await assert.rejects(client.query(fn, {}), /Vault authentication required/);
    }
    assert.equal((await client.query(anyApi.wealth.getWealth, {vaultSession})).totalGBP,0);
    const asset = await client.mutation(anyApi.wealth.upsertAsset, {category:'property',label:'Fixture',lastValueGBP:42,vaultSession});
    const margin = await client.mutation(anyApi.wealth.addMarginPosition, {market:'cross',symbol:'TEST',side:'long',vaultSession});
    for (const [fn,args] of [
      [anyApi.wealth.addMarginPosition,{market:'cross',symbol:'TEST',side:'long'}],
      [anyApi.wealth.updateMarginPosition,{id:margin,size:2}], [anyApi.wealth.removeMarginPosition,{id:margin}],
      [anyApi.wealth.backfillBinanceHistory,{entries:[]}], [anyApi.wealth.upsertAsset,{category:'property',label:'Injected'}],
      [anyApi.wealth.removeAsset,{id:asset}], [anyApi.wealth.setManualAssetValue,{label:'Fixture',valueGBP:1}],
      [anyApi.wealth.seedBinanceSpot,{}], [anyApi.wealth.setCashValue,{valueGBP:1}],
      [anyApi.wealth.importSnapshot,{ts:1,totalGBP:1}], [anyApi.wealth.importSnapshots,{rows:[]}],
      [anyApi.wealth.checkinSavings,{valueGBP:1}],
    ]) await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    assert.equal((await client.query(anyApi.wealth.getWealth, {vaultSession})).totalGBP,42);
    await client.mutation(anyApi.wealth.removeMarginPosition,{id:margin,vaultSession});
    await client.mutation(anyApi.wealth.removeAsset,{id:asset,expectedRevision:0,vaultSession});
    const trip = await client.mutation(anyApi.trips.create,{title:'Fixture',vaultSession});
    for (let i = 0; i < 5; i++) {
      const a = `claim-a-${i}`, b = `claim-b-${i}`;
      const claims = await Promise.all([client.action(anyApi.plannerFixture.claimPlace,{tripId:trip,token:a}), client.action(anyApi.plannerFixture.claimPlace,{tripId:trip,token:b})]);
      assert.equal(claims.filter(claim => claim.claimed).length,1);
      const winner = claims[0].claimed ? a : b;
      assert.equal(await client.action(anyApi.plannerFixture.releasePlace,{tripId:trip,token:'wrong'}),false);
      assert.equal((await client.action(anyApi.plannerFixture.claimPlace,{tripId:trip,token:'third'})).claimed,false);
      assert.equal(await client.action(anyApi.plannerFixture.releasePlace,{tripId:trip,token:winner}),true);
    }
    for (let i = 0; i < 10; i++) {
      const token = `recovery-race-${i}`;
      assert.equal((await client.action(anyApi.plannerFixture.claimPlace,{tripId:trip,token})).claimed,true);
      const state = await client.query(anyApi.trips.getPlaceEnrichmentState,{tripId:trip,vaultSession});
      await assert.rejects(client.query(anyApi.trips.getPlaceEnrichmentState,{tripId:trip}), /Vault authentication required/);
      await assert.rejects(client.mutation(anyApi.trips.clearPreparedPlaceEnrichment,{tripId:trip,expectedRunId:state.runId}), /Vault authentication required/);
      const [started, cleared] = await Promise.all([
        client.action(anyApi.plannerFixture.startPlace,{tripId:trip,token}),
        client.mutation(anyApi.trips.clearPreparedPlaceEnrichment,{tripId:trip,expectedRunId:state.runId,vaultSession}),
      ]);
      assert.notEqual(started,cleared);
      if (started) {
        assert.equal(await client.mutation(anyApi.trips.clearPreparedPlaceEnrichment,{tripId:trip,expectedRunId:state.runId,vaultSession}),false);
        assert.equal(await client.action(anyApi.plannerFixture.releasePlace,{tripId:trip,token}),true);
      } else {
        assert.equal(await client.action(anyApi.plannerFixture.startPlace,{tripId:trip,token}),false);
      }
    }
    for (let i = 0; i < 5; i++) {
      const raceTrip = await client.mutation(anyApi.trips.create,{title:`Leg race ${i}`,vaultSession});
      const from = await client.mutation(anyApi.tripExtras.addLeg,{tripId:raceTrip,operationId:crypto.randomUUID(),city:'A',lat:1,lng:2,vaultSession});
      const to = await client.mutation(anyApi.tripExtras.addLeg,{tripId:raceTrip,operationId:crypto.randomUUID(),city:'B',lat:3,lng:4,vaultSession});
      await client.mutation(anyApi.tripExtras.updateLeg,{legId:to,expectedRevision:0,patch:{transportMode:'car'},vaultSession});
      const attempts = await Promise.allSettled([
        client.mutation(anyApi.tripExtras.updateLeg,{legId:to,expectedRevision:1,patch:{transportMode:'train'},vaultSession}),
        client.mutation(anyApi.tripExtras.applyLegRoute,{tripId:raceTrip,previousLegId:from,legId:to,expectedPreviousRevision:0,expectedRevision:1,mode:'car',route:{duration:'old',distance:'5 km',polyline:'fixture'},vaultSession}),
      ]);
      assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1);
      const leg = (await client.query(anyApi.tripExtras.listLegs,{tripId:raceTrip,vaultSession}))[1];
      if (attempts[0].status === 'fulfilled') { assert.equal(leg.transportMode,'train'); assert.equal(leg.routeDurationText,undefined); }
      else { assert.equal(leg.transportMode,'car'); assert.equal(leg.routeDurationText,'old'); }
      await client.mutation(anyApi.trips.remove,{tripId:raceTrip,vaultSession});
    }
    for (let i = 0; i < 5; i++) {
      const op = crypto.randomUUID();
      const args = {tripId:trip,city:`Replay ${i}`,operationId:op,vaultSession};
      const [a,b] = await Promise.all([client.mutation(anyApi.tripExtras.addLeg,args),client.mutation(anyApi.tripExtras.addLeg,args)]);
      assert.equal(a,b);
      assert.equal((await client.query(anyApi.tripExtras.listLegs,{tripId:trip,vaultSession})).filter(leg=>leg._id===a).length,1);
      await assert.rejects(client.mutation(anyApi.tripExtras.addLeg,{...args,city:'Changed'}),/identity already used/);
      await client.mutation(anyApi.tripExtras.removeLeg,{legId:a,expectedRevision:0,vaultSession});
      assert.equal(await client.mutation(anyApi.tripExtras.addLeg,args),a);
    }
    for (let i = 0; i < 10; i++) {
      const args = {tripId:trip,city:`Cancel race ${i}`,operationId:crypto.randomUUID(),vaultSession};
      const [add, cancel] = await Promise.allSettled([client.mutation(anyApi.tripExtras.addLeg,args),client.mutation(anyApi.tripExtras.cancelLegAdd,args)]);
      assert.equal(cancel.status,'fulfilled');
      if (cancel.value.status === 'added') {
        assert.equal(add.status,'fulfilled'); assert.equal(cancel.value.legId,add.value);
        assert.equal((await client.query(anyApi.tripExtras.listLegs,{tripId:trip,vaultSession})).filter(leg=>leg._id===add.value).length,1);
        await client.mutation(anyApi.tripExtras.removeLeg,{legId:add.value,expectedRevision:0,vaultSession});
      } else {
        assert.equal(cancel.value.status,'cancelled'); assert.equal(add.status,'rejected');
        await assert.rejects(client.mutation(anyApi.tripExtras.addLeg,args),/cancelled/);
      }
      await assert.rejects(client.mutation(anyApi.tripExtras.cancelLegAdd,{tripId:trip,city:'Unauthenticated',operationId:crypto.randomUUID()}),/Vault authentication required/);
    }
    for (let i = 0; i < 10; i++) {
      const metadataTrip = await client.mutation(anyApi.trips.create,{title:`Metadata race ${i}`,vaultSession});
      const values = [['nature'],['restaurants']];
      const attempts = await Promise.allSettled(values.map(categories => client.mutation(anyApi.trips.update,{tripId:metadataTrip,patch:{categories},expectedMetadataRevision:0,vaultSession})));
      assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1);
      const winner = attempts.findIndex(result=>result.status==='fulfilled');
      let row=(await client.query(anyApi.trips.getFull,{tripId:metadataTrip,vaultSession})).trip;
      assert.deepEqual(row.categories,values[winner]); assert.equal(row.metadataRevision,1);
      await client.mutation(anyApi.trips.update,{tripId:metadataTrip,patch:{categories:values[winner]},expectedMetadataRevision:0,vaultSession});
      await client.mutation(anyApi.trips.update,{tripId:metadataTrip,patch:{budgetGbp:200},expectedBudgetRevision:0,vaultSession});
      row=(await client.query(anyApi.trips.getFull,{tripId:metadataTrip,vaultSession})).trip;
      assert.equal(row.metadataRevision,1); assert.equal(row.budgetRevision,1);
      await client.mutation(anyApi.trips.remove,{tripId:metadataTrip,vaultSession});
    }
    for (let i = 0; i < 10; i++) {
      const a=await client.mutation(anyApi.trips.create,{title:`Selection A ${i}`,vaultSession});
      const b=await client.mutation(anyApi.trips.create,{title:`Selection B ${i}`,vaultSession});
      const {revision}=await client.query(anyApi.trips.getActiveSelection,{vaultSession});
      const choices=[a,b];
      const attempts=await Promise.allSettled(choices.map(tripId=>client.mutation(anyApi.trips.setActive,{tripId,expectedSelectionRevision:revision,vaultSession})));
      assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1);
      const winner=choices[attempts.findIndex(result=>result.status==='fulfilled')];
      assert.deepEqual((await client.query(anyApi.trips.list,{vaultSession})).filter(row=>row.active).map(row=>row._id),[winner]);
      await client.mutation(anyApi.trips.setActive,{tripId:winner,expectedSelectionRevision:revision,vaultSession});
      await client.mutation(anyApi.trips.remove,{tripId:a,vaultSession});
      await client.mutation(anyApi.trips.remove,{tripId:b,vaultSession});
    }
    const emptyBudget = await client.query(anyApi.trips.getBudget,{tripId:trip,vaultSession});
    assert.equal(emptyBudget.revision,0); assert.equal(emptyBudget.budgetGbp,undefined);
    const dataToken = crypto.randomBytes(32).toString('hex');
    const travelToken = crypto.randomBytes(32).toString('hex');
    const combinedToken = crypto.randomBytes(32).toString('hex');
    for (const [name, token, services] of [
      ['recovery-data', dataToken, ['project-hub-data']],
      ['recovery-travel', travelToken, ['project-hub-travel-actions']],
      ['recovery-both', combinedToken, ['project-hub-data', 'project-hub-travel-actions']],
    ]) await client.mutation(anyApi.vaultAuth.upsertClient, { rootToken, name, token, services, canWrite: true });
    const restrictedDraft = await client.action(anyApi.plannerFixture.makeNew, {});
    for (const vaultToken of [dataToken, travelToken]) {
      await assert.rejects(client.mutation(anyApi.trips.applyPlannerDraft, { draftId: restrictedDraft, vaultToken }), /Vault authentication required/);
      await assert.rejects(client.mutation(anyApi.trips.recoverNewPlannerDraft, { draftId: restrictedDraft, vaultToken }), /Vault authentication required/);
    }
    const recovered = await client.mutation(anyApi.trips.applyPlannerDraft, { draftId: restrictedDraft, vaultToken: combinedToken });
    assert.equal(recovered.applied, true);
    assert.deepEqual(await client.query(anyApi.plannerFixture.jobs, { tripId: recovered.tripId }), ['travelActions.js:enrichTripPlacesInternal']);
    await client.mutation(anyApi.trips.remove, { tripId: recovered.tripId, vaultSession });
    for (let i = 0; i < 10; i++) {
      const draftId = await client.action(anyApi.plannerFixture.makeNew, {});
      if (i === 0) {
        await assert.rejects(client.query(anyApi.trips.listNewPlannerDrafts, {}), /Vault authentication required/);
        assert.equal((await client.query(anyApi.trips.listNewPlannerDrafts, { vaultSession }))[0].state, 'ready');
      }
      const [a, b] = await Promise.all([
        client.mutation(anyApi.trips.applyPlannerDraft, { draftId, vaultSession }),
        client.mutation(anyApi.trips.applyPlannerDraft, { draftId, vaultSession }),
      ]);
      assert.deepEqual(a, b);
      assert.equal(a.applied, true);
      assert.equal((await client.query(anyApi.trips.list, { vaultSession })).length, 2);
      assert.deepEqual((await client.query(anyApi.trips.getFull, { tripId: a.tripId, vaultSession })).items.map(item => item.title), ['Generated']);
      assert.deepEqual(await client.query(anyApi.plannerFixture.jobs, { tripId: a.tripId }), ['travelActions.js:enrichTripPlacesInternal']);
      if (i === 0) assert.equal((await client.query(anyApi.trips.listNewPlannerDrafts, { vaultSession }))[0].tripId, a.tripId);
      await client.mutation(anyApi.trips.remove, { tripId: a.tripId, vaultSession });
    }
    for (let i = 0; i < 10; i++) {
      const draftId = await client.action(anyApi.plannerFixture.makeNew, {});
      const [a,b] = await Promise.all([
        client.mutation(anyApi.trips.recoverNewPlannerDraft, { draftId, vaultSession }),
        client.mutation(i % 2 ? anyApi.trips.applyPlannerDraft : anyApi.trips.recoverNewPlannerDraft, { draftId, vaultSession }),
      ]);
      assert.equal(a.tripId,b.tripId);
      assert.deepEqual((await client.query(anyApi.trips.getFull, { tripId:a.tripId, vaultSession })).items.map(item=>item.title), ['Generated']);
      assert.deepEqual(await client.query(anyApi.plannerFixture.jobs, { tripId:a.tripId }), ['travelActions.js:enrichTripPlacesInternal']);
      await client.mutation(anyApi.trips.remove, { tripId:a.tripId, vaultSession });
    }
    for (let i = 0; i < 5; i++) {
      const raceTrip = await client.mutation(anyApi.trips.create, { title: `Review race ${i}`, vaultSession });
      const dayId = await client.mutation(anyApi.trips.addDay, { tripId:raceTrip, dayIndex:0, vaultSession });
      const itemId = await client.mutation(anyApi.trips.addItem, { tripId:raceTrip, dayId, title:'Original', kind:'place', vaultSession });
      const draftA = await client.action(anyApi.plannerFixture.make, { tripId:raceTrip });
      const draftB = await client.action(anyApi.plannerFixture.make, { tripId:raceTrip });
      const review = await client.query(anyApi.trips.getPlannerReview, { draftId:draftA, vaultSession });
      await client.mutation(anyApi.trips.updateItem, { itemId, patch:{title:'Owner edit'}, vaultSession });
      await assert.rejects(client.mutation(anyApi.trips.applyReviewedPlannerDraft,{draftId:draftA,expectedItineraryVersion:review.itineraryVersion,vaultSession}));
      const version=(await client.query(anyApi.trips.getPlannerReview,{draftId:draftA,vaultSession})).itineraryVersion;
      const results=await Promise.allSettled([draftA,draftB].map(draftId=>client.mutation(anyApi.trips.applyReviewedPlannerDraft,{draftId,expectedItineraryVersion:version,vaultSession})));
      assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
      const winner=[draftA,draftB][results.findIndex(result=>result.status==='fulfilled')];
      assert.equal(jsonToConvex(JSON.parse(await client.query(anyApi.plannerFixture.snapshot,{draftId:winner})).data).items[0].title,'Owner edit');
      assert.deepEqual((await client.query(anyApi.trips.getFull,{tripId:raceTrip,vaultSession})).items.map(item=>item.title),['Generated']);
      assert.deepEqual(await client.query(anyApi.plannerFixture.jobs,{tripId:raceTrip}),['travelActions.js:enrichTripPlacesInternal']);
      await client.mutation(anyApi.trips.remove,{tripId:raceTrip,vaultSession});
    }
    for (let i = 0; i < 5; i++) {
      const raceTrip=await client.mutation(anyApi.trips.create,{title:`Restore race ${i}`,vaultSession});
      const dayId=await client.mutation(anyApi.trips.addDay,{tripId:raceTrip,dayIndex:0,date:'2030-01-01',vaultSession});
      await client.mutation(anyApi.trips.addItem,{tripId:raceTrip,dayId,kind:'place',title:`Restored ${i}`,startTime:'12:00',vaultSession});
      assert.equal((await client.mutation(anyApi.trips.saveToCalendar,{tripId:raceTrip,vaultSession})).inserted,1);
      const draftId=await client.action(anyApi.plannerFixture.make,{tripId:raceTrip});
      const review=await client.query(anyApi.trips.getPlannerReview,{draftId,vaultSession});
      await client.mutation(anyApi.trips.applyReviewedPlannerDraft,{draftId,expectedItineraryVersion:review.itineraryVersion,vaultSession});
      const restoreReview=await client.query(anyApi.trips.getPlannerRestoreReview,{draftId,vaultSession});
      const generated=(await client.query(anyApi.trips.getFull,{tripId:raceTrip,vaultSession})).items[0];
      await client.mutation(anyApi.trips.updateItem,{itemId:generated._id,patch:{title:'Newer generated edit'},vaultSession});
      const operationId=crypto.randomUUID();
      await assert.rejects(client.mutation(anyApi.trips.restoreReviewedPlannerSnapshot,{draftId,expectedItineraryVersion:restoreReview.itineraryVersion,operationId,vaultSession}));
      const version=(await client.query(anyApi.trips.getPlannerRestoreReview,{draftId,vaultSession})).itineraryVersion;
      const args={draftId,expectedItineraryVersion:version,operationId,vaultSession};
      const [a,b]=await Promise.all([client.mutation(anyApi.trips.restoreReviewedPlannerSnapshot,args),client.mutation(anyApi.trips.restoreReviewedPlannerSnapshot,args)]);
      assert.deepEqual(a,b);
      assert.equal((await client.query(anyApi.trips.getFull,{tripId:raceTrip,vaultSession})).items[0].title,`Restored ${i}`);
      const exported=await client.mutation(anyApi.trips.saveToCalendar,{tripId:raceTrip,vaultSession});
      assert.equal(exported.inserted,0); assert.equal(exported.alreadyExported,1);
      await client.mutation(anyApi.trips.remove,{tripId:raceTrip,vaultSession});
    }
    for (let i = 0; i < 10; i++) {
      const raceTrip = await client.mutation(anyApi.trips.create, { title: `Race ${i}`, vaultSession });
      const draftId = await client.action(anyApi.plannerFixture.make, { tripId: raceTrip });
      await assert.rejects(client.mutation(anyApi.trips.applyPlannerDraft, { draftId }), /Vault authentication required/);
      const expectedItineraryVersion = await client.query(anyApi.trips.getItineraryVersion, { tripId: raceTrip, vaultSession });
      const races = await Promise.allSettled([
        client.mutation(anyApi.trips.applyPlannerDraft, { draftId, vaultSession }),
        client.mutation(anyApi.trips.replaceItinerary, { tripId: raceTrip, vaultSession, expectedItineraryVersion, days: [{ dayIndex: 0, items: [{ kind: 'place', title: 'Owner edit' }] }] }),
      ]);
      assert.equal(races[0].status, 'fulfilled');
      const raceResult = await client.query(anyApi.trips.getFull, { tripId: raceTrip, vaultSession });
      const drafts = await client.query(anyApi.trips.listPlannerDrafts, { tripId: raceTrip, vaultSession });
      if (races[1].status === 'fulfilled') { assert.deepEqual(raceResult.items.map(item => item.title), ['Owner edit']); assert.equal(drafts[0].state, 'conflict'); }
      else { assert.deepEqual(raceResult.items.map(item => item.title), ['Generated']); assert.equal(drafts[0].state, 'applied'); }
      assert.deepEqual(await client.query(anyApi.plannerFixture.jobs, { tripId: raceTrip }), drafts[0].state === 'applied' ? ['travelActions.js:enrichTripPlacesInternal'] : []);
      assert.equal(drafts[0].days[0].items[0].title, 'Generated');
    }
    const dayId = await client.mutation(anyApi.trips.addDay,{tripId:trip,dayIndex:0,vaultSession});
    const uploadItem = await client.mutation(anyApi.trips.addItem,{tripId:trip,dayId,kind:'place',title:'Upload fixture',vaultSession});
    const uploadReplay = await client.action(anyApi.plannerFixture.uploadReplay,{tripId:trip,itemId:uploadItem});
    assert.deepEqual(uploadReplay.results,[{applied:true},{applied:true}]);
    assert.deepEqual(uploadReplay.replay,{applied:true});
    assert.equal(uploadReplay.stillStored,true);
    assert.deepEqual(uploadReplay.rejected,[{applied:false},{applied:false}]);
    assert.equal(uploadReplay.rejectedStored,false);
    await client.mutation(anyApi.trips.removeItem,{itemId:uploadItem,vaultSession});
    const itemId = await client.mutation(anyApi.trips.addItem,{tripId:trip,dayId,kind:'place',title:'Fixture',vaultSession});
    await client.mutation(anyApi.trips.updateItem, { itemId, patch: { link: 'https://owner.example/place' }, vaultSession });
    assert.deepEqual(await client.action(anyApi.plannerFixture.applyPlace, { tripId: trip, itemId }), { applied: false });
    assert.equal((await client.query(anyApi.trips.getFull, { tripId: trip, vaultSession })).items[0].link, 'https://owner.example/place');
    await client.mutation(anyApi.trips.updateItem, { itemId, patch: { link: '' }, vaultSession });
    assert.deepEqual(await client.action(anyApi.plannerFixture.applyPlace, { tripId: trip, itemId }), { applied: true });
    await client.mutation(anyApi.trips.updateItem, { itemId, patch: { title: 'Changed', link: '' }, vaultSession });
    assert.deepEqual(await client.action(anyApi.plannerFixture.applyPlace, { tripId: trip, itemId }), { applied: false });
    const todoId = await client.mutation(anyApi.tripExtras.addTodo,{tripId:trip,text:'Fixture',operationId:'fixture-operation-123456',expectedRevision:0,vaultSession});
    const legId = await client.mutation(anyApi.tripExtras.addLeg,{tripId:trip,operationId:crypto.randomUUID(),city:'Fixture',vaultSession});
    const flightId = await client.mutation(anyApi.tripExtras.addFlight,{tripId:trip,segments:[],vaultSession});
    const stayId = await client.mutation(anyApi.tripExtras.saveStay,{tripId:trip,name:'Fixture',vaultSession});
    for (const [fn,args] of [[anyApi.trips.list,{}],[anyApi.trips.getBudget,{tripId:trip}],[anyApi.trips.getItineraryVersion,{tripId:trip}],[anyApi.trips.getFull,{tripId:trip}],[anyApi.tripExtras.listTodos,{tripId:trip}],[anyApi.tripExtras.getTodosState,{tripId:trip}],[anyApi.tripExtras.listLegs,{tripId:trip}],[anyApi.tripExtras.listFlights,{tripId:trip}],[anyApi.tripExtras.listStays,{tripId:trip}],[anyApi.travelCache.getCachedStays,{city:'Fixture',checkIn:'2030-01-01',checkOut:'2030-01-02'}]]) {
      await assert.rejects(client.query(fn,args), /Vault authentication required/);
    }
    for (const [fn,args] of [
      [anyApi.trips.create,{title:'Injected'}], [anyApi.trips.update,{tripId:trip,patch:{}}], [anyApi.trips.remove,{tripId:trip}],
      [anyApi.trips.setActive,{tripId:trip}], [anyApi.trips.addDay,{tripId:trip,dayIndex:1}],
      [anyApi.trips.addItem,{tripId:trip,dayId,kind:'place',title:'Injected'}], [anyApi.trips.updateItem,{itemId,patch:{}}],
      [anyApi.trips.removeItem,{itemId}], [anyApi.trips.reorderItems,{dayId,orderedItemIds:[itemId]}],
      [anyApi.trips.setItemStatus,{itemId,status:'done'}], [anyApi.trips.saveToCalendar,{tripId:trip}], [anyApi.trips.replaceItinerary,{tripId:trip,days:[]}],
      [anyApi.tripExtras.addTodo,{tripId:trip,text:'Injected'}], [anyApi.tripExtras.toggleTodo,{todoId}], [anyApi.tripExtras.removeTodo,{todoId}],
      [anyApi.tripExtras.reorderTodos,{tripId:trip,orderedIds:[todoId]}], [anyApi.tripExtras.addLeg,{tripId:trip,city:'Injected'}],
      [anyApi.tripExtras.updateLeg,{legId,patch:{}}], [anyApi.tripExtras.removeLeg,{legId}], [anyApi.tripExtras.reorderLegs,{tripId:trip,orderedIds:[legId]}],
      [anyApi.tripExtras.addFlight,{tripId:trip,segments:[]}], [anyApi.tripExtras.updateFlight,{flightId,segments:[]}], [anyApi.tripExtras.removeFlight,{flightId}],
      [anyApi.tripExtras.setStayLocked,{stayId,locked:true}], [anyApi.tripExtras.saveStay,{tripId:trip,name:'Injected'}],
      [anyApi.tripExtras.removeStay,{stayId}], [anyApi.tripExtras.setStaySaved,{stayId,saved:true}],
    ]) await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    assert.equal((await client.query(anyApi.trips.getFull,{tripId:trip,vaultSession})).trip.title,'Fixture');
    const date = {checkIn:'2030-01-01',checkOut:'2030-01-02'};
    for (const [fn,args] of [
      [anyApi.travelActions.planTrip,{prompt:'Fixture',operationId:'synthetic-anonymous-operation'}], [anyApi.travelActions.enrichTripPlaces,{tripId:trip}],
      [anyApi.travelActions.routeLeg,{fromLat:0,fromLng:0,toLat:1,toLng:1,mode:'car'}],
      [anyApi.travelActions.ppHotels,{city:'Fixture',...date}], [anyApi.travelActions.apifyHotels,{site:'fixture',city:'Fixture',...date}],
      [anyApi.travelActions.ingestBookingEmail,{tripId:trip,text:'Fixture'}], [anyApi.travelActions.searchStays,{query:'Fixture',...date}],
      [anyApi.travelActions.resolveStayByName,{name:'Fixture',city:'Fixture',...date}],
      [anyApi.travelActions.resolveStayOffers,{propertyToken:'fixture',query:'Fixture',...date}],
      [anyApi.travelActions.resolveStayLink,{propertyToken:'fixture',query:'Fixture',...date}],
      [anyApi.travelActions.groundFares,{from:'A',to:'B',kind:'ground'}],
      [anyApi.travelActions.providerDeals,{city:'Fixture',domain:'example.invalid',provider:'Fixture'}],
      [anyApi.travelActions.searchFlights,{origin:'AAA',destination:'BBB',outboundDate:'2030-01-01'}],
      [anyApi.travelActions.flightStatus,{flightNo:'XX1'}],
      [anyApi.renderActions.providerDealsLive,{providerKey:'fixture',provider:'Fixture',city:'Fixture'}],
    ]) await assert.rejects(client.action(fn,args), /Vault authentication required/);
    await assert.rejects(client.action(anyApi.travelActions.planTrip,{prompt:'Fixture',operationId:'synthetic-unconfigured-operation',vaultSession}), /ANTHROPIC_API_KEY is not configured/);
    await client.mutation(anyApi.plannerFixture.seed, {});
    const operationId = 'synthetic-backend-operation-0001';
    const plannerArgs = { operationId, prompt: 'Synthetic fixture', vaultSession };
    const attempts = await Promise.allSettled([
      client.action(anyApi.travelActions.planTrip, plannerArgs),
      client.action(anyApi.travelActions.planTrip, plannerArgs),
    ]);
    assert.equal(attempts.filter(result => result.status === 'rejected').length, 2);
    assert.ok(attempts.some(result => result.status === 'rejected' && /unresolved/.test(String(result.reason))));
    const pending = (await client.query(anyApi.trips.listNewPlannerDrafts, { vaultSession })).filter(draft => draft.operationId === operationId);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].state, 'pending');
    await assert.rejects(client.query(anyApi.trips.getPlannerDraftByOperation, { operationId }), /Vault authentication required/);
    assert.equal((await client.query(anyApi.trips.getPlannerDraftByOperation, { operationId, vaultSession })).state, 'pending');
    const hunt = await client.mutation(anyApi.hunts.add,{query:'Fixture',vaultSession});
    const alert = await client.mutation(anyApi.alerts.add,{symbol:'TEST',kind:'above',threshold:1,vaultSession});
    for (const fn of [anyApi.hunts.list, anyApi.alerts.list, anyApi.ideas.latest]) await assert.rejects(client.query(fn,{}), /Vault authentication required/);
    for (const [fn,args] of [[anyApi.hunts.add,{query:'Injected'}],[anyApi.hunts.update,{id:hunt,active:false}],[anyApi.hunts.remove,{id:hunt}],[anyApi.alerts.add,{symbol:'TEST',kind:'above',threshold:1}],[anyApi.alerts.update,{id:alert,active:false}],[anyApi.alerts.remove,{id:alert}]]) {
      await assert.rejects(client.mutation(fn,args), /Vault authentication required/);
    }
    await assert.rejects(client.action(anyApi.hunts.runNow,{id:hunt,requestId:"fixture-unauthorized-0001",expectedRevision:0}), /Vault authentication required/);
    await client.mutation(anyApi.hunts.update,{id:hunt,active:false,vaultSession});
    assert.deepEqual(await client.action(anyApi.hunts.runNow,{id:hunt,requestId:"fixture-authorized-00001",expectedRevision:1,vaultSession}),{skipped:true});
    await assert.rejects(client.query(anyApi.projects.list,{}), /Vault authentication required/);
    await assert.rejects(client.query(anyApi.projects.getBySlug,{slug:'fixture'}), /Vault authentication required/);
    await assert.rejects(client.mutation(anyApi.projects.upsert,{slug:'fixture',name:'Fixture',status:'wip'}), /Vault authentication required/);
    await client.mutation(anyApi.projects.upsert,{slug:'fixture',name:'Fixture',status:'wip',vaultSession});
    assert.equal((await client.query(anyApi.projects.getBySlug,{slug:'fixture',vaultSession})).name,'Fixture');
    const wildcardToken = crypto.randomBytes(32).toString('hex');
    await client.mutation(anyApi.vaultAuth.upsertClient,{rootToken,name:'wildcard-fixture',token:wildcardToken,services:['*'],canWrite:true});
    await assert.rejects(client.query(anyApi.todos.list,{vaultToken:wildcardToken}), /Vault authentication required/);
    await assert.rejects(client.query(anyApi.jarvisContext.snapshot,{vaultToken:wildcardToken}), /Vault authentication required/);
    await assert.rejects(client.mutation(anyApi.todos.create,{text:'Injected',vaultToken:wildcardToken}), /Vault authentication required/);
    const todo = await client.mutation(anyApi.todos.create,{text:'Fixture',vaultSession});
    assert.equal((await client.query(anyApi.todos.list,{vaultSession}))[0]._id,todo);
    const jarvisToken = crypto.randomBytes(32).toString('hex');
    await client.mutation(anyApi.vaultAuth.upsertClient,{rootToken,name:'jarvis-fixture',token:jarvisToken,services:['jarvis-context'],canWrite:false});
    assert.equal((await client.query(anyApi.jarvisContext.snapshot,{vaultToken:jarvisToken})).todos[0].text,'Fixture');
  } finally {
    if (server && server.exitCode === null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit',resolve)); }
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
