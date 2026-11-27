import importlib.util
from pathlib import Path
import unittest
s=importlib.util.spec_from_file_location('storage',Path(__file__).parents[1]/'storage.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class StorageTests(unittest.TestCase):
    def test_platform_root_wins_over_local_release_and_fallback(self):
        self.assertEqual(m.data_directory(fallback='/release/data',environ={'FD_SHARED_DIR':'/persistent'}),'/persistent/data')
        self.assertEqual(m.data_directory('/override',environ={'FD_SHARED_DIR':'/persistent'}),'/override')
        self.assertEqual(m.data_directory(fallback='/local/data',environ={}),'/local/data')
