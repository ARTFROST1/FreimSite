import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlineCsv, uploadOffline, createOAuthObserver } from '../conversions.mjs';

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


test('OAuth observer uses real results and never expires while idle', () => {
  let clock=100000;
  const observer=createOAuthObserver({now:()=>clock});
  assert.equal(observer.stats().status,'not_checked'); assert.equal(observer.stats().ok,true);
  observer.record(403); assert.equal(observer.stats().ok,false);
  observer.record(200); clock+=86400000; assert.equal(observer.stats().ok,true);
});

test('provider processing poll is GET-only and validates the saved upload id',async()=>{
 const {offlineUploadStatus}=await import('../conversions.mjs');
 const calls=[];
 const status=await offlineUploadStatus({counter:1,token:'test',uploadId:'7',fetcher:async(url,options)=>{calls.push([String(url),options]);return Response.json({uploading:{id:7,status:'PROCESSED'}})}});
 assert.equal(status,'PROCESSED');assert.equal(calls.length,1);assert.ok(calls[0][0].endsWith('/uploading/7'));assert.equal(calls[0][1].body,undefined);
 await assert.rejects(offlineUploadStatus({counter:1,token:'test',uploadId:'7',fetcher:async()=>Response.json({uploading:{id:8,status:'PROCESSED'}})}));
});
test('lost receipt lookup adopts only one matching file, never blindly uploads',async()=>{
 const {findOfflineUpload}=await import('../conversions.mjs');let rows=[{id:7,comment:'stable',line_quantity:1}];
 const options={counter:1,token:'test',comment:'stable',fetcher:async()=>Response.json({uploadings:rows})};
 assert.deepEqual(await findOfflineUpload(options),{uploadId:'7'});rows=[];assert.equal(await findOfflineUpload(options),null);
 rows=[{id:7,comment:'stable',line_quantity:1},{id:8,comment:'stable',line_quantity:1}];assert.equal(await findOfflineUpload(options),null);
});
test('OAuth rejection is retryable after configuration repair and observable immediately',async()=>{
 const observer=createOAuthObserver();
 await assert.rejects(uploadOffline({counter:1,token:'test',csv:'csv',onResponse:code=>observer.record(code),fetcher:async()=>new Response('',{status:403})}),e=>e.kind==='retry');
 assert.equal(observer.stats().status,'invalid');
});
test('connection refusal before upload can retry; a lost response remains uncertain',async()=>{
 const options={counter:1,token:'test',csv:'csv',fetcher:async()=>{throw new Error('connect',{cause:{code:'ECONNREFUSED'}})}};
 await assert.rejects(uploadOffline(options),e=>e.kind==='retry');
 await assert.rejects(uploadOffline({...options,fetcher:async()=>{throw new Error('timeout')}}),e=>e.kind==='uncertain');
});
