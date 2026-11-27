"""Vendor pinned modules; adapters and credentials stay in the host project."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--python-dir', type=Path)
p.add_argument('--node-dir', type=Path)
p.add_argument('--conversion-python-dir', type=Path, action='append', default=[])
p.add_argument('--receiver-python-dir', type=Path, action='append', default=[])
p.add_argument('--operations-node-dir', type=Path, action='append', default=[])
p.add_argument('--conversion-node-dir', type=Path, action='append', default=[])
a = p.parse_args()
if bool(a.python_dir) != bool(a.node_dir): p.error('--python-dir and --node-dir must be paired')
if not (a.python_dir or a.conversion_python_dir or a.conversion_node_dir or a.receiver_python_dir or a.operations_node_dir): p.error('choose at least one destination')
source = Path(__file__).resolve().parent
version = (source / 'VERSION').read_text().strip()

def install(pairs, directories, manifest_name):
    manifest = {'version': version, 'files': {}}
    for name, target in pairs:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, target)
        manifest['files'][target.name] = hashlib.sha256(target.read_bytes()).hexdigest()
    for directory in directories:
        (directory / manifest_name).write_text(json.dumps(manifest, indent=2) + '\n')

if a.python_dir:
    install([(name,a.python_dir/target) for name,target in [('delivery.py','lead_delivery.py'),('manage.py','manage_delivery.py'),('conversions.py','metrika_conversions.py'),('storage.py','lead_storage.py')]]
            + [(name,a.node_dir/name) for name in ['client.mjs','source.mjs','storage.mjs','storage.d.mts']],
            [a.python_dir,a.node_dir], 'delivery-version.json')
for directory in a.conversion_python_dir:
    install([('conversions.py',directory/'metrika_conversions.py'),('storage.py',directory/'lead_storage.py')], [directory], 'conversion-version.json')
for directory in a.conversion_node_dir:
    install([(name,directory/name) for name in ['conversions.mjs','conversions.d.mts']], [directory], 'conversion-version.json')

for directory in a.receiver_python_dir:
    install([(name,directory/target) for name,target in [('delivery.py','lead_delivery.py'),('manage.py','manage_delivery.py'),('storage.py','lead_storage.py')]], [directory], 'receiver-version.json')
for directory in a.operations_node_dir:
    install([(name,directory/name) for name in ['operations.mjs','operations.d.mts','manage-operations.mjs','storage.mjs','storage.d.mts']], [directory], 'operations-version.json')
