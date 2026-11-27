import asyncio
import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('conversions', Path(__file__).parents[1] / 'conversions.py')
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)


class ConversionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.clock = 200000; self.calls = []; self.token = 'test'
        self.response = (200, {'uploading': {'id': 42, 'line_quantity': 1}})
        async def request(method, path, event):
            if path=='uploadings?limit=1': return 200, {'uploadings':[]}
            self.calls.append((method, path, dict(event)))
            return self.response
        self.request = request
        self.q = m.ConversionQueue(self.tmp.name, 1, lambda: self.token, lambda: self.clock, request)

    def tearDown(self): self.tmp.cleanup()

    def enqueue(self, cid='12345678', yclid=''):
        return self.q.enqueue('lead:test', 'lead_reached', cid, yclid)

    async def test_late_qualification_is_always_offline_and_poll_is_not_reupload(self):
        self.enqueue(); await self.q.tick()
        self.assertEqual(self.calls[0][:2], ('POST', 'upload'))
        self.assertEqual(self.q.stats()['states'], {'accepted': 1})
        self.clock += 61; self.response = (200, {'uploading': {'status': 'PROCESSED'}})
        await self.q.tick()
        self.assertEqual(self.calls[1][:2], ('GET', 'uploading/42'))
        self.assertEqual(self.q.stats()['states'], {'processed': 1})

    async def test_missing_oauth_preserves_status_and_never_falls_back_to_mp(self):
        self.token = ''; self.enqueue(); await self.q.tick()
        self.assertEqual(self.calls, [])
        self.assertFalse(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['pending'], 1)
        self.token = 'configured'; await self.q.tick()
        self.assertEqual(self.q.stats()['states'], {'accepted': 1})

    async def test_restart_dedup_and_retry_preserve_manager_timestamp(self):
        self.enqueue(); self.response = (429, {}); await self.q.tick()
        self.clock += 24 * 3600
        self.q = m.ConversionQueue(self.tmp.name, 1, lambda: self.token, lambda: self.clock, self.request)
        self.assertEqual(self.enqueue(), 'queued')
        self.response = (200, {'uploading': {'id': 42, 'line_quantity': 1}})
        await self.q.tick()
        self.assertEqual(self.calls[-1][2]['occurred_at'], 200000)
        self.assertEqual(self.enqueue(), 'accepted')

    async def test_unknown_upload_reconciles_receipt_without_duplicate_post(self):
        self.enqueue(); self.response = (-1, {}); await self.q.tick()
        key = self.calls[0][2]['id']; self.clock += 61
        self.response = (200, {'uploadings': [{'id': 42, 'line_quantity': 1, 'comment': 'conversion_' + key}]})
        await self.q.tick()
        self.assertEqual(self.q.stats()['states'], {'accepted': 1})
        self.assertEqual(sum(method == 'POST' for method, _, _ in self.calls), 1)

    async def test_two_workers_cannot_upload_same_event(self):
        self.enqueue()
        async def delayed(method, path, event):
            if path=='uploadings?limit=1': return 200, {'uploadings':[]}
            self.calls.append((method, path, event)); await asyncio.sleep(0.01)
            return self.response
        self.q.request = delayed
        second = m.ConversionQueue(self.tmp.name, 1, lambda: self.token, lambda: self.clock, delayed)
        await asyncio.gather(self.q.tick(), second.tick())
        self.assertEqual(len(self.calls), 1)

    async def test_invalid_oauth_is_visible_and_does_not_discard_event(self):
        self.enqueue(); self.response = (403, {}); await self.q.tick()
        self.assertEqual(self.q.stats()['pending'], 1)
        self.assertFalse(self.q.stats()['ok'])

    async def test_unknown_interrupted_dispatch_is_not_reset_by_other_live_worker(self):
        self.enqueue()
        with self.q.db() as db:
            db.execute("UPDATE offline_events SET state='uploading',next_at=?", (self.clock+60,))
        await self.q.tick(); self.assertEqual(self.calls, [])
        self.clock += 61; self.response = (200, {'uploadings': []}); await self.q.tick()
        self.assertEqual(self.q.stats()['states'], {'uncertain': 1})
        self.assertEqual(self.calls[0][0], 'GET')

    async def test_missing_attribution_is_saved_for_attention(self):
        self.assertEqual(self.enqueue('uuid-fallback'), 'unidentified')
        self.assertFalse(self.q.stats()['ok'])
        await self.q.tick(); self.assertEqual(self.calls, [])

    def test_yclid_fallback_and_no_invented_revenue(self):
        csv = m.conversion_csv(dict(goal='lead_reached', occurred_at=200000, client_id='uuid-fallback', yclid='ad_123'))
        self.assertEqual(csv, 'Yclid,Target,DateTime\nad_123,lead_reached,200000\n')

    async def test_accepted_without_processing_does_not_claim_success(self):
        self.enqueue(); await self.q.tick(); self.clock += 14401
        await self.q.tick()
        self.assertFalse(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['states'], {'accepted': 1})

    async def test_linkage_failure_is_retained_and_not_reuploaded(self):
        self.enqueue(); await self.q.tick(); self.clock += 61
        self.response = (200, {'uploading': {'status': 'LINKAGE_FAILURE'}})
        await self.q.tick(); self.assertEqual(self.q.stats()['states'], {'failed': 1})
        self.clock += 1000; await self.q.tick()
        self.assertEqual(sum(method == 'POST' for method, _, _ in self.calls), 1)

    async def test_idle_queue_does_not_probe_or_expire_authorization(self):
        async def unexpected(*args): raise AssertionError('No network while idle')
        self.q.request=unexpected
        await self.q.tick(); self.clock+=86400; await self.q.tick()
        self.assertTrue(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['oauth']['status'],'not_checked')
        self.token=''; await self.q.tick()
        self.assertTrue(self.q.stats()['ok'])

    async def test_bad_oauth_alerts_on_real_work_then_recovers(self):
        self.enqueue(); self.response=(403,{})
        await self.q.tick()
        self.assertFalse(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['oauth']['status'],'invalid')
        self.clock+=301; self.response=(200,{'uploading':{'id':42,'line_quantity':1}})
        await self.q.tick()
        self.assertTrue(self.q.stats()['ok'])
