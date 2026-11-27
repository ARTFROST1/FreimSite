/** Durable single-message operations. An ambiguous dispatch is never replayed blindly. */
import { mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
export const VERSION = '1.2.1';
export class DeliveryFailure extends Error {
  constructor(kind, code = kind) { super(code); this.kind = kind; }
}
export function durableWrite(file, value) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  let fd;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeFileSync(fd, value); fsyncSync(fd); closeSync(fd); fd = undefined;
    renameSync(temp, file);
    const dir = openSync(path.dirname(file), 'r');
    try { fsyncSync(dir); } finally { closeSync(dir); }
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])])) : value;
export const fingerprint = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
export function createOperations({ directory, now = () => Date.now() }) {
  const active = new Set();
  const filename = key => path.join(directory(), `${fingerprint(String(key))}.json`);
  const save = r => durableWrite(filename(r.key), JSON.stringify(r));
  function read(key) {
    try {
      const r = JSON.parse(readFileSync(filename(key), 'utf8'));
      if (r.key !== key || !['queued','sending','sent','failed','uncertain'].includes(r.state)
          || !Number.isFinite(r.firstAt) || !Number.isFinite(r.nextAt) || !Number.isSafeInteger(r.attempts) || r.attempts<0
          || (r.state==='sent' && (!r.receipt || typeof r.receipt!=='object')) || r.fingerprint !== fingerprint(r.payload)) throw new Error('Invalid operation record');
      return r;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  function records() {
    let names;
    try { names = readdirSync(directory()); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    return names.filter(n => n.endsWith('.json')).map(n => {
      const r = JSON.parse(readFileSync(path.join(directory(), n), 'utf8'));
      if (filename(r.key) !== path.join(directory(), n)) throw new Error('Invalid operation filename');
      return read(r.key);
    });
  }
  function enqueue(key, payload) {
    if (typeof key !== 'string' || !key || key.length > 500) throw new Error('Invalid operation key');
    mkdirSync(directory(), { recursive: true, mode: 0o700 });
    // Exclusive publication: two processes must not overwrite an existing operation.
    const lock = `${filename(key)}.enqueue`;
    let fd;
    try { fd = openSync(lock, 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') { const old = read(key); if (old && old.fingerprint === fingerprint(payload)) return old; throw new Error('Operation publication locked'); } throw e; }
    try {
      const old = read(key);
      if (old) { if (old.fingerprint !== fingerprint(payload)) throw new Error('Operation key reused'); return old; }
      const r = { key, payload, fingerprint: fingerprint(payload), state:'queued', firstAt:now(), nextAt:now(), attempts:0 };
      save(r); console.info(JSON.stringify({event:'operation_accepted',id:fingerprint(key)})); return r;
    } finally { closeSync(fd); unlinkSync(lock); }
  }
  async function run(key, send) {
    let r = read(key);
    if (!r || r.state !== 'queued' || r.nextAt > now() || active.has(key)) return r;
    const claim = `${filename(key)}.claim`;
    let fd;
    try { fd = openSync(claim, 'wx', 0o600); fsyncSync(fd); closeSync(fd); fd=undefined; }
    catch (e) { if (fd !== undefined) closeSync(fd); if (e.code === 'EEXIST') return r; throw e; }
    active.add(key);
    try {
      // Re-read under claim: another worker may have completed since the initial read.
      r = read(key);
      if (r.state !== 'queued' || r.nextAt > now()) { unlinkSync(claim); return r; }
      r.state='sending'; r.attempts++; save(r);
      try {
        const receipt = await send(r.payload);
        if (!receipt || typeof receipt !== 'object' || !Object.keys(receipt).length) throw new DeliveryFailure('uncertain','missing_receipt');
        r.state='sent'; r.receipt=receipt; r.error=undefined;
      } catch (e) {
        r.state = e instanceof DeliveryFailure && e.kind === 'retry' ? 'queued'
          : e instanceof DeliveryFailure && e.kind === 'failed' ? 'failed' : 'uncertain';
        r.error = e instanceof DeliveryFailure ? e.message : 'dispatch_outcome_unknown';
        r.nextAt=now()+Math.min(900000,30000*2**Math.min(r.attempts,5));
      }
      save(r); // Receipt/state durable BEFORE releasing the claim.
      console.info(JSON.stringify({event:'operation_result',id:fingerprint(key),state:r.state,error:r.error}));
      unlinkSync(claim);
      return r;
    } finally { active.delete(key); }
  }
  function heartbeat() {durableWrite(path.join(directory(),'.worker'),String(now()));}
  function stats() {
    try {
      const list = records(); const states = {};
      for (const r of list) states[r.state]=(states[r.state]||0)+1;
      // A leftover claim is a crash/storage failure, not permission to send again.
      const blocked = list.filter(r => r.state === 'sending' && !active.has(r.key));
      let claims;
      try { claims=readdirSync(directory()).filter(n=>n.endsWith('.claim')||n.endsWith('.enqueue')); } catch(e) { if(e.code!=='ENOENT') throw e; claims=[]; }
      const orphanClaims = claims.filter(n=>!list.some(r => `${path.basename(filename(r.key))}.claim`===n && (active.has(r.key)||r.state==='sent')));
      const pending=list.filter(r=>['queued','sending'].includes(r.state));
      const age=pending.length ? Math.max(0,(now()-Math.min(...pending.map(r=>r.firstAt)))/1000) : 0;
      let lastTick=null;
      try {lastTick=Number(readFileSync(path.join(directory(),'.worker'),'utf8'));if(!Number.isFinite(lastTick)) throw Error('Invalid worker tick');}
      catch(e) {if(e.code!=='ENOENT') throw e;}
      const workerAge=lastTick===null?null:Math.max(0,(now()-lastTick)/1000);
      const workerStale=pending.length>0 && (workerAge===null?age>=120:workerAge>=120);
      return {last_tick_age_seconds:workerAge,version:VERSION,ok:!workerStale&&!states.failed&&!states.uncertain&&!blocked.length&&!orphanClaims.length&&age<300,
        states,pending:pending.length,uncertain:(states.uncertain||0)+blocked.length,failed:states.failed||0,
        blocked_claims:orphanClaims.length,oldest_pending_seconds:age};
    } catch { return {version:VERSION,ok:false,storage_error:true,states:{},pending:0,uncertain:0,failed:0,blocked_claims:0,oldest_pending_seconds:0}; }
  }
  function resolve(key, { receipt, confirmedAbsent = false }) {
    const r=read(key);
    if (!r || active.has(key) || !['uncertain','failed','sending','queued'].includes(r.state)) throw new Error('Operation not awaiting resolution');
    if (!receipt && !confirmedAbsent) throw new Error('Verified receipt or verified absence required');
    r.state=receipt?'sent':'queued'; r.receipt=receipt; r.error=undefined; r.nextAt=now(); save(r);
    for (const suffix of ['.claim','.enqueue']) { try { unlinkSync(`${filename(key)}${suffix}`); } catch(e) { if(e.code!=='ENOENT') throw e; } }
    return r;
  }
  return {enqueue,run,read,records,stats,resolve,heartbeat};
}
