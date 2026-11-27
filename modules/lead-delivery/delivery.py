"""Durable delivery protocol v1. No messenger or business-specific configuration."""
import asyncio
import json
import os
import sqlite3
import time
import fcntl
from contextlib import contextmanager
from pathlib import Path

VERSION = '1.2.0'


class Retryable(Exception):
    def __init__(self, delay=60):
        self.delay = max(1, delay)


class Permanent(Exception):
    pass


class Queue:
    def __init__(self, directory, now=time.time):
        self.now = now
        self.path = Path(directory) / 'delivery-v1.sqlite'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = (self.path.parent / 'delivery-v1.lock').open('a')
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except Exception:
            self.lock.close()
            raise
        try:
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        except FileExistsError:
            pass
        try:
            with self.db() as db:
                db.execute('''CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, payload TEXT NOT NULL, state TEXT NOT NULL,
                    first_at REAL NOT NULL, next_at REAL NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
                    receipt TEXT, error TEXT, updated_at REAL NOT NULL)''')
                db.execute('CREATE TABLE IF NOT EXISTS worker (id INTEGER PRIMARY KEY, tick REAL)')
                # A prior worker died between dispatch and durable acknowledgement.
                db.execute("UPDATE jobs SET state='uncertain',error='interrupted_dispatch' WHERE state='sending'")
        except Exception:
            self.lock.close()
            raise

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=FULL')
        try:
            with db:
                yield db
        finally:
            db.close()

    def close(self):
        self.lock.close()

    def enqueue(self, key, payload):
        if not isinstance(key, str) or not key or len(key) > 200:
            raise ValueError('invalid delivery id')
        body = json.dumps(payload, ensure_ascii=False, sort_keys=True)
        with self.db() as db:
            old = db.execute('SELECT state,payload FROM jobs WHERE id=?', (key,)).fetchone()
            if old:
                if old['payload'] != body:
                    raise ValueError('delivery id reused with different payload')
                return old['state']
            t = self.now()
            db.execute('INSERT INTO jobs(id,payload,state,first_at,next_at,updated_at) VALUES(?,?,?,?,?,?)',
                       (key, body, 'queued', t, t, t))
        print(json.dumps({'event': 'delivery_accepted', 'id': key}), flush=True)
        return 'queued'

    def claim(self):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute("SELECT * FROM jobs WHERE state='queued' AND next_at<=? ORDER BY first_at LIMIT 1", (self.now(),)).fetchone()
            if row:
                db.execute("UPDATE jobs SET state='sending',attempts=attempts+1,updated_at=? WHERE id=?", (self.now(), row['id']))
                return dict(row)
        return None

    async def run_one(self, send):
        row = self.claim()
        if not row:
            return False
        state, receipt, error, delay = 'sent', None, None, 0
        try:
            receipt = json.dumps(await send(json.loads(row['payload'])))
            if not receipt or receipt == 'null':
                raise RuntimeError('missing receipt')
        except Retryable as exc:
            state, error = 'queued', 'transport_unavailable'
            delay = max(exc.delay, min(900, 30 * 2 ** min(row['attempts'], 5)))
        except Permanent:
            state, error = 'failed', 'provider_rejected'
        except asyncio.CancelledError:
            # Leave sending for recovery as uncertain; never blindly duplicate.
            raise
        except Exception:
            state, error = 'uncertain', 'dispatch_outcome_unknown'
        with self.db() as db:
            db.execute('UPDATE jobs SET state=?,receipt=?,error=?,next_at=?,updated_at=? WHERE id=?',
                       (state, receipt, error, self.now() + delay, self.now(), row['id']))
        print(json.dumps({'event': 'delivery_result', 'id': row['id'], 'state': state, 'error': error}), flush=True)
        return True

    def tick(self):
        with self.db() as db:
            db.execute('INSERT OR REPLACE INTO worker(id,tick) VALUES(1,?)', (self.now(),))

    def resolve(self, key, receipt=None):
        """Operator verified receipt, or verified absence before retrying. Worker stopped."""
        if receipt is not None and not (receipt.get('message_id') and receipt.get('chat_id')):
            raise ValueError('chat_id and message_id required')
        with self.db() as db:
            row = db.execute('SELECT state FROM jobs WHERE id=?', (key,)).fetchone()
            if not row or row['state'] not in ('failed', 'uncertain'):
                raise ValueError('job is not awaiting manual resolution')
            db.execute('UPDATE jobs SET state=?,receipt=?,error=NULL,next_at=?,updated_at=? WHERE id=?',
                       ('sent' if receipt else 'queued', json.dumps(receipt) if receipt else None,
                        self.now(), self.now(), key))
        print(json.dumps({'event': 'delivery_resolved', 'id': key, 'state': 'sent' if receipt else 'queued'}), flush=True)

    def stats(self):
        with self.db() as db:
            counts = {r['state']: r['n'] for r in db.execute('SELECT state,count(*) n FROM jobs GROUP BY state')}
            first = db.execute("SELECT min(first_at) FROM jobs WHERE state IN ('queued','sending')").fetchone()[0]
            tick = db.execute('SELECT tick FROM worker WHERE id=1').fetchone()
        age = max(0, self.now() - first) if first is not None else 0
        tick_age = max(0, self.now() - tick[0]) if tick else None
        return {'version': VERSION, 'ok': not counts.get('failed', 0) and not counts.get('uncertain', 0)
                and age < 300 and tick_age is not None and tick_age < 120,
                'states': counts, 'pending': counts.get('queued', 0) + counts.get('sending', 0),
                'oldest_pending_seconds': round(age), 'last_tick_age_seconds': tick_age,
                'uncertain': counts.get('uncertain', 0), 'failed': counts.get('failed', 0)}

    async def worker(self, send, heartbeat=None):
        while True:
            try:
                for _ in range(3):
                    if not await self.run_one(send):
                        break
                    self.tick()
                self.tick()
                if heartbeat:
                    await heartbeat()
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                # A storage failure must not produce a successful heartbeat.
                print(json.dumps({'event': 'delivery_worker_error', 'type': type(exc).__name__}), flush=True)
            await asyncio.sleep(10)
