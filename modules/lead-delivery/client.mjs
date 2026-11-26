/** Persistent site -> receiver handoff, protocol v1. Secrets never enter jobs. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const VERSION = '1.0.0';
const singleton = Symbol.for('lead-delivery.client.v1');
export function getClient(config) {
  return globalThis[singleton] ??= createClient(config);
}
export function createClient({ directory, url, secret, fetcher = fetch, now = Date.now }) {
  const pending = path.join(directory, 'handoff-v1', 'pending');
  const accepted = path.join(directory, 'handoff-v1', 'accepted');
  let running = false;
  let timer = null;
  let storageError = false;
  let sourceError = false;
  let lastTick = null;
  function atomic(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    const fd = fs.openSync(temp, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    const dir = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  }
  function filename(id) { return crypto.createHash('sha256').update(id).digest('hex') + '.json'; }
  function fingerprint(payload) { return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'); }
  function enqueue(payload) {
    if (!payload.lead_id || typeof payload.lead_id !== 'string') throw new Error('Missing delivery id');
    const name = filename(payload.lead_id);
    const file = path.join(pending, name);
    if (fs.existsSync(path.join(accepted, name))) {
      const receipt = JSON.parse(fs.readFileSync(path.join(accepted, name), 'utf8'));
      if (receipt.fingerprint !== fingerprint(payload)) throw new Error('Delivery id conflict');
      return { state: 'accepted' };
    }
    if (fs.existsSync(file)) {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (JSON.stringify(old.payload) !== JSON.stringify(payload)) throw new Error('Delivery id conflict');
      return { state: 'queued' };
    }
    atomic(file, { version: VERSION, payload, first_at: now(), attempts: 0, next_at: now() });
    return { state: 'queued' };
  }
  async function tick() {
    if (running) return;
    running = true;
    try {
      fs.mkdirSync(pending, { recursive: true, mode: 0o700 });
      for (const name of fs.readdirSync(pending).filter(n => n.endsWith('.json'))) {
        const file = path.join(pending, name);
        const job = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (job.next_at > now()) continue;
        let ok = false;
        try {
          const response = await fetcher(url, { method: 'POST', headers: {
            'Content-Type': 'application/json', 'X-Bot-Secret': secret,
          }, body: JSON.stringify(job.payload), signal: AbortSignal.timeout(5000) });
          const body = await response.json();
          ok = response.ok && body.ok === true && body.durable === true;
        } catch { /* durable pending record remains */ }
        if (ok) {
          atomic(path.join(accepted, name), { accepted_at: now(), lead_id: job.payload.lead_id, fingerprint: fingerprint(job.payload) });
          fs.unlinkSync(file);
        } else {
          job.attempts += 1;
          job.next_at = now() + Math.min(300000, 10000 * 2 ** Math.min(job.attempts, 5));
          atomic(file, job);
        }
      }
      storageError = false;
      lastTick = now();
    } catch (error) {
      storageError = true;
      console.error('[delivery] handoff_storage_error', error?.code || error?.name);
    } finally { running = false; }
  }
  function stats() {
    try {
      let files;
      try { files = fs.readdirSync(pending).filter(n => n.endsWith('.json')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; files = []; }
      const first = files.map(n => JSON.parse(fs.readFileSync(path.join(pending, n), 'utf8')).first_at);
      const age = first.length ? Math.max(0, (now() - Math.min(...first)) / 1000) : 0;
      return { version: VERSION, ok: !storageError && !sourceError && age < 300 && lastTick !== null && now() - lastTick < 120000,
        pending: files.length, oldest_pending_seconds: age, storage_ok: !storageError, source_ok: !sourceError };
    } catch { return { version: VERSION, ok: false, storage_ok: false }; }
  }
  return { enqueue, tick, stats, setSourceError(value) { sourceError = Boolean(value); }, start() {
    if (timer) return timer;
    void tick(); timer = setInterval(() => void tick(), 10000); timer.unref(); return timer;
  } };
}
