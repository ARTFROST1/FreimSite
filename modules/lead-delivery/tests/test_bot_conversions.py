"""Execute actual bot adapter functions, with isolated storage and no messenger SDK."""
import ast
import __future__
import importlib.util
import os
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest

MODULE = Path(__file__).parents[1] / 'conversions.py'
spec = importlib.util.spec_from_file_location('conversions', MODULE)
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
ROOT = Path(os.getenv('CONVERSION_BOT_ROOT') or Path(__file__).resolve().parents[3])


class BotConversionTests(unittest.IsolatedAsyncioTestCase):
    async def test_both_messengers_persist_qualification_without_oauth_or_mp(self):
        with tempfile.TemporaryDirectory() as directory:
            for provider in ('telegram', 'max'):
                source = ast.parse((ROOT / 'bots' / provider / 'bot.py').read_text())
                names = {'get_conversions', '_extract_field', 'send_stage_conversion', 'send_metrika_goal'}
                body = [node for node in source.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
                namespace = dict(Path=Path, ConversionQueue=m.ConversionQueue, DATA_DIR=directory,
                    METRIKA_COUNTER_ID='1', METRIKA_OAUTH_TOKEN='', BOT_TOKEN='test', MAX_TOKEN='test',
                    _conversion_service=None, STAGE_GOALS={'done':'lead_reached'}, re=re,
                    _lead_by_card=lambda *args:'same-lead')
                exec(compile(ast.Module(body=body,type_ignores=[]), '<bot-adapter>', 'exec',
                             flags=__future__.annotations.compiler_flag), namespace)
                if provider == 'telegram':
                    cb = SimpleNamespace(message=SimpleNamespace(chat=SimpleNamespace(id=-1),message_id=42,
                        text='• client_id: 12345678',html_text='• client_id: 12345678'))
                    await namespace['send_stage_conversion'](cb,'done')
                else:
                    await namespace['send_metrika_goal']('lead_reached','12345678','lead:same-lead',offline=True)
            # Cross-messenger qualification of the same lead is one durable event.
            with namespace['get_conversions']().db() as db:
                rows = db.execute('SELECT * FROM offline_events').fetchall()
                self.assertEqual(len(rows),1)
                self.assertEqual(rows[0]['state'],'queued')
                self.assertEqual(rows[0]['goal'],'lead_reached')
