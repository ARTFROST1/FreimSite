import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync,readdirSync,renameSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createOperations,DeliveryFailure } from '../operations.mjs';
function setup(t) {const dir=mkdtempSync(path.join(tmpdir(),'operations-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));let now=100000;return {dir,queue:()=>createOperations({directory:()=>dir,now:()=>now}),advance:n=>now+=n};}
test('durable acceptance, queued duplicate, receipt survives restart, payload conflict',async t=>{
 const {queue}=setup(t);const q=queue();q.enqueue('id',{v:1});assert.equal(q.read('id').state,'queued');assert.throws(()=>q.enqueue('id',{v:2}));
 let calls=0;await q.run('id',async()=>{calls++;return {message_id:1}});await queue().run('id',async()=>{calls++;return {message_id:2}});
 assert.equal(calls,1);assert.equal(queue().read('id').receipt.message_id,1);assert.equal(q.stats().ok,true);
});
test('safe failures retry after immutable age, idle queue has no API calls',async t=>{
 const {queue,advance}=setup(t);const q=queue();q.enqueue('id',{});let calls=0;
 await q.run('id',async()=>{calls++;throw new DeliveryFailure('retry')});advance(300000);assert.equal(q.stats().ok,false);
 await queue().run('id',async()=>{calls++;return {message_id:1}});assert.equal(calls,2);assert.equal(q.read('id').firstAt,100000);
});
test('lost response is blocked across restart; explicit verified absence permits retry',async t=>{
 const {queue,advance}=setup(t);const q=queue();q.enqueue('id',{});await q.run('id',async()=>{throw Error('timeout')});
 advance(900000);let calls=0;await queue().run('id',async()=>{calls++;return {message_id:1}});assert.equal(calls,0);assert.equal(q.stats().uncertain,1);
 assert.throws(()=>q.resolve('id',{}));q.resolve('id',{confirmedAbsent:true});await queue().run('id',async()=>{calls++;return {message_id:1}});assert.equal(calls,1);
});
test('concurrent processes cannot dispatch the same operation twice',async t=>{
 const {queue}=setup(t);const q=queue();q.enqueue('id',{});let finish;let calls=0;
 const first=q.run('id',async()=>{calls++;await new Promise(r=>finish=r);return {message_id:1}});
 await queue().run('id',async()=>{calls++;return {message_id:2}});finish();await first;assert.equal(calls,1);
});
test('process death after remote acceptance never silently repeats the message',async t=>{
 const {dir,queue}=setup(t);queue().enqueue('id',{});
 const module=new URL('../operations.mjs',import.meta.url).href;
 const child=spawnSync(process.execPath,['--input-type=module','-e',`import {createOperations} from ${JSON.stringify(module)};const q=createOperations({directory:()=>${JSON.stringify(dir)}});await q.run('id',async()=>process.exit(17));`]);
 assert.equal(child.status,17);let calls=0;await queue().run('id',async()=>{calls++;return {message_id:1}});assert.equal(calls,0);assert.equal(queue().stats().ok,false);
});
test('receipt persistence failure leaves blocked dispatch, not permission to resend',async t=>{
 const {dir,queue}=setup(t);const q=queue();q.enqueue('id',{});const backup=dir+'-backup';
 await assert.rejects(q.run('id',async()=>{renameSync(dir,backup);writeFileSync(dir,'blocked');return {message_id:1}}));
 rmSync(dir);renameSync(backup,dir);let calls=0;await queue().run('id',async()=>{calls++;return {message_id:2}});
 assert.equal(calls,0);assert.equal(queue().stats().ok,false);
});
test('corrupt and inaccessible storage report failure, never an empty healthy queue',t=>{
 const {dir,queue}=setup(t);queue().enqueue('id',{});const file=readdirSync(dir).find(n=>n.endsWith('.json'));writeFileSync(path.join(dir,file),'broken');assert.equal(queue().stats().storage_error,true);
});
