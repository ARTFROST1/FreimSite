import asyncio
import importlib.util
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('delivery', Path(__file__).parents[1] / 'delivery.py')
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


class DeliveryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.clock = 1000
        self.q = d.Queue(self.tmp.name, lambda: self.clock)

    def tearDown(self):
        self.q.close()
        self.tmp.cleanup()

    async def test_ack_survives_restart_and_delivers_once(self):
        self.q.enqueue('one', {'lead_id': 'one'})
        self.q.close()
        self.q = d.Queue(self.tmp.name, lambda: self.clock)
        calls = []
        async def send(body):
            calls.append(body)
            return {'message_id': 42}
        await self.q.run_one(send)
        self.assertEqual(self.q.enqueue('one', {'lead_id': 'one'}), 'sent')
        self.assertFalse(await self.q.run_one(send))
        self.assertEqual(len(calls), 1)

    async def test_network_retry_preserves_age_and_recovers(self):
        self.q.enqueue('one', {})
        async def unavailable(body): raise d.Retryable(60)
        await self.q.run_one(unavailable)
        self.clock += 301
        self.q.tick()
        self.assertFalse(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['oldest_pending_seconds'], 301)
        async def send(body): return {'message_id': 1}
        await self.q.run_one(send)
        self.assertTrue(self.q.stats()['ok'])

    async def test_unknown_result_is_never_blindly_replayed(self):
        self.q.enqueue('one', {})
        async def timeout(body): raise TimeoutError()
        await self.q.run_one(timeout)
        self.clock += 3600
        self.assertFalse(await self.q.run_one(timeout))
        self.assertEqual(self.q.stats()['uncertain'], 1)

    async def test_crash_during_dispatch_requires_attention(self):
        self.q.enqueue('one', {})
        self.q.claim()
        self.q.close()
        self.q = d.Queue(self.tmp.name, lambda: self.clock)
        self.assertEqual(self.q.stats()['uncertain'], 1)

    async def test_permanent_error_is_visible(self):
        self.q.enqueue('one', {})
        async def denied(body): raise d.Permanent()
        await self.q.run_one(denied)
        self.q.tick()
        self.assertFalse(self.q.stats()['ok'])
        self.assertEqual(self.q.stats()['failed'], 1)

    async def test_conflicting_id_is_rejected(self):
        self.q.enqueue('one', {'x': 1})
        with self.assertRaises(ValueError): self.q.enqueue('one', {'x': 2})

    async def test_second_worker_cannot_reset_active_dispatch(self):
        self.q.enqueue('one', {})
        self.q.claim()
        with self.assertRaises(BlockingIOError): d.Queue(self.tmp.name)

    async def test_manual_resolution_requires_proof_and_preserves_original_age(self):
        self.q.enqueue('one', {})
        async def timeout(body): raise TimeoutError()
        await self.q.run_one(timeout)
        with self.assertRaises(ValueError): self.q.resolve('one', {'message_id': 1})
        self.q.resolve('one', {'message_id': 1, 'chat_id': -1})
        self.assertEqual(self.q.enqueue('one', {}), 'sent')
        self.assertFalse(await self.q.run_one(timeout))

    async def test_equivalent_payload_order_is_idempotent(self):
        self.q.enqueue('one', {'a': 1, 'b': 2})
        self.assertEqual(self.q.enqueue('one', {'b': 2, 'a': 1}), 'queued')

    async def test_stalled_worker_is_not_healthy(self):
        self.q.tick()
        self.assertTrue(self.q.stats()['ok'])
        self.clock += 121
        self.assertFalse(self.q.stats()['ok'])


if __name__ == '__main__': unittest.main()
