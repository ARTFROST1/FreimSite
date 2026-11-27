"""Run the real HTTP adapter and restart recovery with isolated SQLite and fake web API."""
import ast
import __future__
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

ROOT=Path(__file__).parents[3]
spec=importlib.util.spec_from_file_location('delivery',Path(__file__).parents[1]/'delivery.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class Web:
    @staticmethod
    def json_response(payload,status=200):return SimpleNamespace(payload=payload,status=status)
class Request:
    headers={'X-Bot-Secret':'secret'}
    app={'bot':object()}
    def __init__(self,data):self.data=data
    async def json(self):return self.data
class TemplateDeliveryTests(unittest.IsolatedAsyncioTestCase):
    def load(self,channel,directory):
        tree=ast.parse((ROOT/'bots'/channel/'bot.py').read_text())
        names={'get_delivery','delivery_key','handle_notify'}
        body=[n for n in tree.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name in names]
        cards=[]
        namespace=dict(Queue=m.Queue,Path=Path,DATA_DIR=directory,_delivery_service=None,hashlib=hashlib,json=json,web=Web,
            BOT_TOKEN='test',MAX_TOKEN='test',API=object(),NOTIFY_SECRET='secret',GROUP_CHAT_ID='42',MAX_CHAT_ID='42',STATS={'received':0},
            _remember_card=lambda *a:cards.append(a),_remember_lead_card=lambda *a:cards.append(a))
        exec(compile(ast.Module(body=body,type_ignores=[]),'<notify-adapter>','exec',flags=__future__.annotations.compiler_flag),namespace)
        return namespace,cards
    async def test_both_receivers_ack_only_after_commit_and_deduplicate_across_restart(self):
        for channel in ('telegram','max'):
            with self.subTest(channel=channel),tempfile.TemporaryDirectory() as directory:
                ns,cards=self.load(channel,directory);request=Request({'lead_id':'lead','stage':'completed'})
                response=await ns['handle_notify'](request)
                self.assertEqual(response.status,200);self.assertTrue(response.payload['durable'])
                q=ns['get_delivery']();key=ns['delivery_key'](request.data)
                self.assertEqual(q.enqueue(key,request.data),'queued')
                async def send(payload):return {'chat_id':42,'message_id':7}
                await q.run_one(send);q.close()
                ns,cards=self.load(channel,directory)
                response=await ns['handle_notify'](request)
                self.assertEqual(response.payload['state'],'sent');self.assertEqual(len(cards),1)
                ns['get_delivery']().close()
    async def test_invalid_payload_and_wrong_secret_are_rejected(self):
        for channel in ('telegram','max'):
            with tempfile.TemporaryDirectory() as directory:
                ns,_=self.load(channel,directory)
                self.assertEqual((await ns['handle_notify'](Request({}))).status,400)
                r=Request({'lead_id':'lead'});r.headers={}
                self.assertEqual((await ns['handle_notify'](r)).status,403)
    async def test_storage_failure_does_not_return_a_successful_ack(self):
        for channel in ('telegram','max'):
            with tempfile.TemporaryDirectory() as directory:
                blocked=Path(directory)/'blocked';blocked.write_text('file')
                ns,_=self.load(channel,str(blocked))
                response=await ns['handle_notify'](Request({'lead_id':'lead'}))
                self.assertEqual(response.status,503);self.assertFalse(response.payload['ok'])
