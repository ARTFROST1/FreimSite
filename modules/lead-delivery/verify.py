"""Read-only verification of a consumer's pinned modules against canonical source."""
import argparse
import hashlib
import json
import re
from pathlib import Path

SOURCE = Path(__file__).resolve().parent
CONTRACT_URL = 'https://github.com/ARTFROST1/FreimSite/blob/main/modules/lead-delivery/README.md'


def verify(profile_path):
    profile_path = Path(profile_path).resolve()
    root = profile_path.parent
    profile = json.loads(profile_path.read_text())
    if profile.get('schema_version') != 1:
        raise ValueError('unsupported profile schema')
    if profile.get('contract_url') != CONTRACT_URL:
        raise ValueError('profile must point to canonical contract')
    if profile.get('read_only_description') is not True:
        raise ValueError('profile must be marked descriptive, not runtime configuration')
    if profile.get('integration_profile') not in ('python-receiver','node-native','legacy-messenger','messenger-receiver'):
        raise ValueError('unsupported integration profile')
    version = (SOURCE / 'VERSION').read_text().strip()
    errors = []
    checked = []
    for name in ('delivery.py','conversions.py','client.mjs','conversions.mjs','operations.mjs'):
        match = re.search(r"\bVERSION\s*=\s*['\"]([^'\"]+)['\"]", (SOURCE/name).read_text())
        if not match or match.group(1) != version:
            errors.append(name + ': runtime version differs from VERSION')

    def local(value):
        p = (root / value).resolve()
        if not p.is_relative_to(root):
            raise ValueError('profile path escapes project')
        return p

    def bundle(directories, manifest_name, pairs):
        expected = {target.name: hashlib.sha256((SOURCE / name).read_bytes()).hexdigest()
                    for name, target in pairs}
        for directory in directories:
            manifest_path = directory / manifest_name
            try:
                manifest = json.loads(manifest_path.read_text())
                if manifest.get('version') != version:
                    errors.append(str(manifest_path.relative_to(root)) + ': version differs from canonical')
                if manifest.get('files') != expected:
                    errors.append(str(manifest_path.relative_to(root)) + ': manifest differs from canonical')
            except (OSError, ValueError):
                errors.append(str(manifest_path.relative_to(root)) + ': missing or unreadable manifest')
        for name, target in pairs:
            relative = str(target.relative_to(root))
            if not target.is_file() or target.read_bytes() != (SOURCE / name).read_bytes():
                errors.append(relative + ': vendor drift or missing file')
            else:
                checked.append(relative)

    vendors = profile.get('vendors')
    if not isinstance(vendors, list) or not vendors:
        raise ValueError('profile must declare vendor bundles')
    for vendor in vendors:
        kind = vendor['kind']
        if kind == 'python-receiver':
            py, node = local(vendor['python_dir']), local(vendor['node_dir'])
            pairs = [(name, py / target) for name, target in
                     [('delivery.py', 'lead_delivery.py'), ('manage.py', 'manage_delivery.py'),
                      ('conversions.py', 'metrika_conversions.py'), ('storage.py','lead_storage.py')]]
            pairs += [(name, node / name) for name in ['client.mjs', 'source.mjs','storage.mjs','storage.d.mts']]
            bundle([py, node], 'delivery-version.json', pairs)
        elif kind == 'python-conversions':
            directory = local(vendor['directory'])
            bundle([directory], 'conversion-version.json', [('conversions.py', directory / 'metrika_conversions.py'),('storage.py',directory/'lead_storage.py')])
        elif kind == 'python-notifications':
            directory=local(vendor['directory'])
            bundle([directory],'receiver-version.json',[(name,directory/target) for name,target in [('delivery.py','lead_delivery.py'),('manage.py','manage_delivery.py'),('storage.py','lead_storage.py')]])
        elif kind == 'node-operations':
            directory=local(vendor['directory'])
            bundle([directory],'operations-version.json',[(name,directory/name) for name in ['operations.mjs','operations.d.mts','manage-operations.mjs','storage.mjs','storage.d.mts']])
        elif kind == 'node-conversions':
            directory = local(vendor['directory'])
            bundle([directory], 'conversion-version.json', [(name, directory / name) for name in
                   ['conversions.mjs', 'conversions.d.mts']])
        else:
            raise ValueError('unsupported vendor bundle')
    paths = profile.get('adapter_files', []) + profile.get('health_source', [])
    if profile.get('local_notes'): paths.append(profile['local_notes'])
    for name in paths:
        if not local(name).is_file(): errors.append(name + ': declared adapter is missing')
    return {'vendor_matches': not errors, 'canonical_version': version,
            'profile': profile.get('integration_profile'), 'checked_files': checked,
            'known_gaps': profile.get('known_gaps', []), 'errors': errors}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', required=True)
    args = parser.parse_args()
    try:
        result = verify(args.profile)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({'vendor_matches': False, 'error': str(error)}))
        raise SystemExit(2)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    raise SystemExit(0 if result['vendor_matches'] else 1)
