import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs';
import os from 'node:os';import path from 'node:path';
import {dataDirectory} from '../storage.mjs';
import {createOperations} from '../operations.mjs';
test('platform storage survives release changes even when each release contains a local data directory',async t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'release-data-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const shared=path.join(root,'shared');const first=path.join(root,'release1');const second=path.join(root,'release2');
 mkdirSync(path.join(first,'data'),{recursive:true});mkdirSync(path.join(second,'data'),{recursive:true});
 const a=dataDirectory({shared,cwd:first,override:''});const b=dataDirectory({shared,cwd:second,override:''});assert.equal(a,b);
 const q=createOperations({directory:()=>a});q.enqueue('same',{v:1});await q.run('same',async()=>({message_id:7,chat_id:42}));
 const next=createOperations({directory:()=>b});let sends=0;await next.run('same',async()=>{sends++;return {message_id:8}});assert.equal(sends,0);assert.equal(next.read('same').receipt.message_id,7);
 assert.equal(dataDirectory({override:root,shared,cwd:first}),root);assert.equal(dataDirectory({shared:'',override:'',cwd:first}),path.join(first,'data'));
});
