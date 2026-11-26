import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createReconciler } from '../source.mjs';
import { createClient } from '../client.mjs';

test('activation excludes history, restart recovers new source records and corrupt source degrades health', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-source-'));
  try {
    const file = path.join(directory, 'leads.jsonl');
    const client = createClient({ directory, url: '', secret: '', now: () => 2000 });
    const payloadFor = lead => ({ lead_id: lead.id });
    const old = { id: 'old', createdAt: new Date(1000).toISOString() };
    fs.writeFileSync(file, JSON.stringify(old) + '\n');
    let reconcile = createReconciler({ directory, client, payloadFor, now: () => 2000 });
    reconcile();
    assert.equal(client.stats().pending, 0);
    const fresh = { id: 'fresh', createdAt: new Date(3000).toISOString() };
    fs.appendFileSync(file, JSON.stringify(fresh) + '\n');
    reconcile = createReconciler({ directory, client, payloadFor, now: () => 4000 });
    reconcile(); reconcile();
    assert.equal(client.stats().pending, 1);
    fs.appendFileSync(file, '{');
    reconcile();
    assert.equal(client.stats().source_ok, false);
    fs.writeFileSync(file, [old, fresh].map(JSON.stringify).join('\n') + '\n');
    reconcile();
    assert.equal(client.stats().source_ok, true);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
