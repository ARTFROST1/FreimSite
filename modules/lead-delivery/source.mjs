/** Recover the gap between saving a lead and enqueueing its delivery. */
import fs from 'node:fs';
import path from 'node:path';

export function createReconciler({ directory, client, payloadFor, now = Date.now }) {
  const marker = path.join(directory, 'handoff-v1', 'activated-at');
  fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
  try {
    const fd = fs.openSync(marker, 'wx', 0o600);
    try { fs.writeFileSync(fd, new Date(now()).toISOString()); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    const dir = fs.openSync(path.dirname(marker), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const cutoff = Date.parse(fs.readFileSync(marker, 'utf8'));
  if (!Number.isFinite(cutoff)) throw new Error('Invalid delivery activation marker');
  return function reconcile() {
    try {
      const file = path.join(directory, 'leads.jsonl');
      let content;
      try { content = fs.readFileSync(file, 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; content = ''; }
      {
        for (const line of content.split('\n').filter(Boolean)) {
          const lead = JSON.parse(line);
          const created = Date.parse(lead.createdAt);
          if (!Number.isFinite(created)) throw new Error('Invalid source timestamp');
          if (created >= cutoff) client.enqueue(payloadFor(lead));
        }
      }
      client.setSourceError(false);
    } catch (error) {
      client.setSourceError(true);
      console.error('[delivery] reconciliation_failed', error?.code || error?.name);
    }
  };
}
