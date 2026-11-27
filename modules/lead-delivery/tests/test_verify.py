import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location('verify', SOURCE / 'verify.py')
v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v)


class VerifyTests(unittest.TestCase):
    def test_installed_bundle_then_vendor_and_manifest_tampering(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dest = root / 'adapter'
            subprocess.run([sys.executable, str(SOURCE / 'install.py'), '--conversion-python-dir', str(dest)], check=True)
            profile = root / 'lead-system.profile.json'
            profile.write_text(json.dumps({'schema_version': 1, 'read_only_description':True, 'contract_url':v.CONTRACT_URL, 'integration_profile': 'legacy-messenger',
                'vendors': [{'kind': 'python-conversions', 'directory': 'adapter'}],
                'known_gaps': ['notification-adapter-not-migrated']}))
            self.assertTrue(v.verify(profile)['vendor_matches'])
            self.assertEqual(len(v.verify(profile)['known_gaps']), 1)
            (dest / 'metrika_conversions.py').write_text('modified')
            self.assertFalse(v.verify(profile)['vendor_matches'])
            manifest = json.loads((dest / 'conversion-version.json').read_text())
            manifest['version'] = '0.0.0'
            (dest / 'conversion-version.json').write_text(json.dumps(manifest))
            self.assertTrue(any('version' in e for e in v.verify(profile)['errors']))

    def test_profile_cannot_read_another_project(self):
        with tempfile.TemporaryDirectory() as tmp:
            profile = Path(tmp) / 'lead-system.profile.json'
            profile.write_text(json.dumps({'schema_version': 1,'read_only_description':True,'contract_url':v.CONTRACT_URL,'integration_profile':'legacy-messenger',
                'vendors': [{'kind': 'python-conversions', 'directory': '../outside'}]}))
            with self.assertRaises(ValueError): v.verify(profile)
