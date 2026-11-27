"""Platform persistent data root, shared by all project services and releases."""
import os
from pathlib import Path

def data_directory(override=None, fallback=None, environ=None):
    env = os.environ if environ is None else environ
    value = override or env.get('LEAD_DATA_DIR')
    if not value:
        value = Path(env['FD_SHARED_DIR']) / 'data' if env.get('FD_SHARED_DIR') else fallback or Path.cwd() / 'data'
    return str(Path(value).resolve())
