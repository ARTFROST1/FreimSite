import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlineCsv, uploadOffline, createOAuthProbe } from '../conversions.mjs';

test('offline CSV retains decision time, supports Yclid and never invents revenue', () => {
  assert.equal(offlineCsv({goal:'lead_reached',occurredAt:200000,clientId:'12345678'}),
    'ClientId,Target,DateTime\n12345678,lead_reached,200000\n');
  assert.equal(offlineCsv({goal:'lead_reached',occurredAt:200000,clientId:'uuid',yclid:'ad_123'}),
    'Yclid,Target,DateTime\nad_123,lead_reached,200000\n');
});
test('upload requires OAuth and a full one-row acknowledgement', async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return {ok:true,status:200,json:async()=>({uploading:{id:42,line_quantity:1}})}; };
  await assert.rejects(uploadOffline({counter:1,token:'',csv:'',fetcher}), /OAuth/);
  assert.equal(calls,0);
  assert.deepEqual(await uploadOffline({counter:1,token:'test',csv:'test',fetcher}),{uploadId:'42'});
  await assert.rejects(uploadOffline({counter:1,token:'test',csv:'test',fetcher:async()=>{throw Error('timeout');}}),
    error=>error.kind==='uncertain');
  await assert.rejects(uploadOffline({counter:1,token:'test',csv:'test',fetcher:async()=>({ok:true,json:async()=>({})})}),
    error=>error.kind==='uncertain');
});


test('OAuth watchdog detects revocation with no conversions, stale checks and recovery', async () => {
  let clock=100000, code=200;
  const probe=createOAuthProbe({counter:1,token:()=> 'test',now:()=>clock,
    fetcher:async()=>Response.json({uploadings:[]},{status:code})});
  await probe.check(); assert.equal(probe.stats().ok,true);
  code=403; clock+=61000; await probe.check();
  assert.equal(probe.stats().status,'invalid'); assert.equal(probe.stats().ok,false);
  code=200; clock+=61000; await probe.check(); assert.equal(probe.stats().ok,true);
  clock+=181000; assert.equal(probe.stats().ok,false);
});
