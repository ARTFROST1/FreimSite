import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '../client.mjs';

test('persist before network, restart, require durable ACK, no duplicate handoff', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-test-'));
  try {
    let online = false, durable = false, calls = 0, clock = 1000;
    const config = { directory, url: 'http://receiver.invalid', secret: 'test', now: () => clock,
      fetcher: async () => { calls++; if (!online) throw Error('offline'); return { ok: true, json: async () => ({ ok: true, durable }) }; } };
    let c = createClient(config);
    c.enqueue({ lead_id: 'one' });
    assert.equal(calls, 0);
    await c.tick();
    c = createClient(config); clock += 301000;
    assert.equal(c.stats().pending, 1);
    online = true; await c.tick();
    assert.equal(c.stats().pending, 1); // legacy ok is not durable acceptance
    durable = true; clock += 301000; await c.tick();
    assert.equal(c.stats().pending, 0);
    const count = calls;
    c.enqueue({ lead_id: 'one' }); await c.tick();
    assert.equal(calls, count);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('unwritable storage fails acceptance instead of pretending success', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-test-')), 'file');
  fs.writeFileSync(file, 'not a directory');
  try {
    const c = createClient({ directory: file, url: '', secret: '' });
    assert.throws(() => c.enqueue({ lead_id: 'one' }));
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});


test('accepted delivery id cannot silently change body', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-test-'));
  try {
    const c = createClient({ directory, url: '', secret: '', fetcher: async () => ({
      ok: true, json: async () => ({ ok: true, durable: true }),
    }) });
    c.enqueue({ lead_id: 'immutable', value: 1 });
    await c.tick();
    assert.throws(() => c.enqueue({ lead_id: 'immutable', value: 2 }), /conflict/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
