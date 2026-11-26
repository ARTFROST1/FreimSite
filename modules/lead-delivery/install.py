"""Copy a pinned delivery module into an existing project's adapter directories."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--python-dir', required=True, type=Path)
p.add_argument('--node-dir', required=True, type=Path)
a = p.parse_args()
source = Path(__file__).resolve().parent
manifest = {'version': (source / 'VERSION').read_text().strip(), 'files': {}}
for name, target in [('delivery.py', a.python_dir / 'lead_delivery.py'), ('manage.py', a.python_dir / 'manage_delivery.py'), ('client.mjs', a.node_dir / 'client.mjs'), ('source.mjs', a.node_dir / 'source.mjs')]:
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / name, target)
    manifest['files'][target.name] = hashlib.sha256(target.read_bytes()).hexdigest()
for directory in [a.python_dir, a.node_dir]:
    (directory / 'delivery-version.json').write_text(json.dumps(manifest, indent=2) + '\n')
