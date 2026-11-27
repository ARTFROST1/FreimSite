"""Durable manager qualifications. Offline only; credentials never enter the database."""
import asyncio
import csv
import hashlib
import io
import json
import re
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

VERSION = '1.1.1'


def conversion_csv(event):
    cid = str(event.get('client_id') or '')
    yclid = str(event.get('yclid') or '')
    fields = ['Target', 'DateTime']
    values = [event['goal'], int(event['occurred_at'])]
    if re.fullmatch(r'\d{1,30}', cid):
        fields.insert(0, 'ClientId'); values.insert(0, cid)
    elif re.fullmatch(r'[A-Za-z0-9_-]{1,256}', yclid):
        fields.insert(0, 'Yclid'); values.insert(0, yclid)
    else:
        raise ValueError('missing attribution identifier')
    output = io.StringIO(newline='')
    writer = csv.writer(output, lineterminator='\n')
    writer.writerow(fields); writer.writerow(values)
    return output.getvalue()


class ConversionQueue:
    def __init__(self, directory, counter, token, now=time.time, request=None, required=True):
        self.path = Path(directory) / 'metrika-conversions-v1.sqlite'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            try: self.path.touch(mode=0o600, exist_ok=False)
            except FileExistsError: pass
        self.counter, self.token, self.now = str(counter or ''), token, now
        self.request = request or self._request
        self.running = False
        self.last_tick = None
        self.required = required
        self.auth = {'status':'not_checked','checked_at':None,'http':None}
        with self.db() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS offline_events (
                id TEXT PRIMARY KEY, counter TEXT, goal TEXT, client_id TEXT, yclid TEXT,
                occurred_at INTEGER, first_at REAL, state TEXT, upload_id TEXT,
                next_at REAL, attempts INTEGER DEFAULT 0, error TEXT, accepted_at REAL)''')
            if 'accepted_at' not in {r[1] for r in db.execute('PRAGMA table_info(offline_events)')}:
                db.execute('ALTER TABLE offline_events ADD COLUMN accepted_at REAL')

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=FULL')
        try:
            with db: yield db
        finally: db.close()

    def enqueue(self, source_key, goal, client_id='', yclid='', occurred_at=None):
        if not source_key or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}', goal):
            raise ValueError('invalid conversion identity')
        key = hashlib.sha256(json.dumps([self.counter, source_key, goal]).encode()).hexdigest()
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT state FROM offline_events WHERE id=?', (key,)).fetchone()
            if old: return old['state']
            at = int(self.now() if occurred_at is None else occurred_at)
            if at > self.now() or at < 0: raise ValueError('invalid event time')
            event = dict(goal=goal, occurred_at=at, client_id=client_id, yclid=yclid)
            try: conversion_csv(event); state = 'queued'
            except ValueError: state = 'unidentified'
            db.execute('''INSERT INTO offline_events
                (id,counter,goal,client_id,yclid,occurred_at,first_at,state,next_at)
                VALUES(?,?,?,?,?,?,?,?,?)''',
                (key,self.counter,goal,client_id or '',yclid or '',at,self.now(),state,self.now()))
        print(json.dumps({'event':'conversion_saved','id':key,'state':state}), flush=True)
        return state

    async def _request(self, method, suffix, event):
        import aiohttp
        url = f'https://api-metrika.yandex.net/management/v1/counter/{event.get("counter", self.counter)}/offline_conversions/{suffix}'
        kwargs = {'headers': {'Authorization': 'OAuth ' + self.token()}}
        if method == 'POST':
            form = aiohttp.FormData()
            form.add_field('file', conversion_csv(event), filename='conversion.csv', content_type='text/csv')
            kwargs.update(data=form, params={'comment': 'conversion_' + event['id']})
        try:
            async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as session:
                async with session.request(method, url, **kwargs) as response:
                    try: body = await response.json()
                    except Exception: body = {}
                    return response.status, body
        except aiohttp.ClientConnectorError:
            return 0, {}  # No connection established: safe to retry.
        except Exception:
            return -1, {}  # An upload may have reached the provider.

    def _update(self, key, state, upload_id=None, error=None, delay=60):
        with self.db() as db:
            db.execute('UPDATE offline_events SET state=?,upload_id=COALESCE(?,upload_id),error=?,next_at=?,accepted_at=COALESCE(accepted_at,?) WHERE id=?',
                       (state,upload_id,error,self.now()+delay,self.now() if state=='accepted' else None,key))
        print(json.dumps({'event':'conversion_state','id':key,'state':state,'error':error}), flush=True)

    async def tick(self):
        if self.running: return
        self.running = True
        try:
            with self.db() as db:
                # Another process may still be alive; only expired dispatch leases recover.
                db.execute("UPDATE offline_events SET state='uncertain',error='interrupted_upload' WHERE state='uploading' AND next_at<=?", (self.now(),))
            if not self.counter or not self.token():
                self.auth = {'status':'missing','checked_at':self.now(),'http':None}
                self.last_tick = self.now()
                return
            for _ in range(5):
                with self.db() as db:
                    db.execute('BEGIN IMMEDIATE')
                    row = db.execute("SELECT * FROM offline_events WHERE state IN ('queued','accepted','uncertain') AND next_at<=? ORDER BY first_at LIMIT 1", (self.now(),)).fetchone()
                    if not row: break
                    event = dict(row)
                    state = event['state']
                    db.execute('UPDATE offline_events SET state=?,next_at=?,attempts=attempts+? WHERE id=?',
                               ('uploading' if state == 'queued' else state,self.now()+60,int(state=='queued'),event['id']))
                if state == 'queued':
                    code, body = await self.request('POST', 'upload', event)
                    self._observe_auth(code)
                    upload = body.get('uploading') or {}
                    if code == 200 and upload.get('id') and upload.get('line_quantity') == 1:
                        self._update(event['id'], 'accepted', str(upload['id']))
                    elif code in (0,429):
                        self._update(event['id'], 'queued', error='retryable_transport', delay=300)
                    elif code in (401,403):
                        self._update(event['id'], 'queued', error='oauth_rejected', delay=300)
                    elif 400 <= code < 500:
                        self._update(event['id'], 'failed', error='upload_rejected')
                    else:
                        self._update(event['id'], 'uncertain', error='upload_outcome_unknown')
                elif state == 'accepted':
                    code, body = await self.request('GET', 'uploading/' + event['upload_id'], event)
                    self._observe_auth(code)
                    status = (body.get('uploading') or {}).get('status')
                    if code == 200 and status == 'PROCESSED':
                        self._update(event['id'], 'processed')
                    elif code == 200 and status == 'LINKAGE_FAILURE':
                        self._update(event['id'], 'failed', error='linkage_failure')
                    elif code in (401,403):
                        self._update(event['id'], 'accepted', error='oauth_rejected')
                    elif code == 200:
                        self._update(event['id'], 'accepted')
                    # GET failures are safe to retry and preserve the upload receipt.
                else:
                    code, body = await self.request('GET', 'uploadings?limit=1000', event)
                    self._observe_auth(code)
                    matches = [u for u in body.get('uploadings', []) if u.get('comment') == 'conversion_' + event['id']]
                    if code == 200 and len(matches) == 1 and matches[0].get('line_quantity') == 1:
                        self._update(event['id'], 'accepted', str(matches[0]['id']))
                    # Never re-POST a timed-out upload, even if not yet visible in list.
            self.last_tick = self.now()
        finally: self.running = False

    def _observe_auth(self, code):
        # This is the result of a real job operation, never an idle token probe.
        self.auth = {'status':'valid' if 200 <= code < 300 else 'invalid' if code in (401,403) else 'unavailable',
                     'checked_at':self.now(),'http':code}

    def stats(self):
        try:
            with self.db() as db:
                counts = {r['state']:r['n'] for r in db.execute('SELECT state,count(*) n FROM offline_events GROUP BY state')}
                rows = [dict(r) for r in db.execute("SELECT state,first_at,accepted_at,error FROM offline_events WHERE state NOT IN ('processed')")]
            pending = counts.get('queued',0) + counts.get('uploading',0)
            attention = any(r['state'] in ('uncertain','failed','unidentified') or r['error'] == 'oauth_rejected'
                            or self.now()-(r['accepted_at'] or r['first_at'] if r['state']=='accepted' else r['first_at']) >= (14400 if r['state']=='accepted' else 300) for r in rows)
            configured = bool(self.counter and self.token())
            auth_age = None if self.auth['checked_at'] is None else self.now()-self.auth['checked_at']
            auth_failed = bool(rows) and self.auth['status']=='invalid'
            return {'version':VERSION,'ok':not attention and not auth_failed and (not rows or configured)
                    and (not rows or self.last_tick is not None and self.now()-self.last_tick<120),
                    'configured':configured,'states':counts,'pending':pending,
                    'errors':{code:sum(r['error']==code for r in rows) for code in {r['error'] for r in rows if r['error']}},
                    'oauth':{'mode':'on_demand','status':self.auth['status'],'checked_age_seconds':auth_age,'http':self.auth['http']}}
        except Exception: return {'version':VERSION,'ok':False,'storage_ok':False}

    async def worker(self):
        while True:
            try: await self.tick()
            except asyncio.CancelledError: raise
            except Exception:
                print(json.dumps({'event':'conversion_worker_error'}), flush=True)
            await asyncio.sleep(10)
