#!/usr/bin/python3
"""Ubuntu host baseline for Astinus. Run without arguments for a read-only audit."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

CONFIG = Path('/etc/sysctl.d/90-astinus-host-hardening.conf')
STATE = Path('/var/lib/astinus-hardening')
JOURNAL = STATE / 'rollback.json'
MINIMUM = {
    'kernel.dmesg_restrict': 1,
    'kernel.kptr_restrict': 1,
    'fs.protected_hardlinks': 1,
    'fs.protected_symlinks': 1,
    'fs.protected_fifos': 2,
    'fs.protected_regular': 2,
}


def node(key):
    return Path('/proc/sys') / key.replace('.', '/')


def values():
    return {key: int(node(key).read_text()) for key in MINIMUM if node(key).exists()}


def content(settings):
    return '# Managed by Astinus host hardening\n' + ''.join(
        f'{key} = {value}\n' for key, value in settings.items())


def atomic_write(path, data, mode):
    fd, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            stream.write(data)
            stream.flush()
            os.fchmod(stream.fileno(), mode)
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def audit():
    current = values()
    for key, minimum in MINIMUM.items():
        value = current.get(key)
        print(f'{key}: {value} -> {max(value, minimum)}' if value is not None
              else f'{key}: unavailable on this kernel')
    for unit in ('astinus.service', 'astinus-deploy.timer', 'tailscaled.service',
                 'apt-daily-upgrade.timer'):
        result = subprocess.run(['/usr/bin/systemctl', 'is-active', unit],
                                capture_output=True, text=True)
        print(f'{unit}: {result.stdout.strip() or "unknown"}')
    print('Listening TCP/UDP sockets (review addresses and ports):', flush=True)
    subprocess.run(['/usr/bin/ss', '-lntu'], check=False)


def rollback(tx):
    # Preflight all values before undoing any. Preserve later administrator edits.
    if CONFIG.is_symlink() or (CONFIG.exists() and CONFIG.read_text() != tx['config']):
        raise RuntimeError(f'{CONFIG} changed independently; review before rollback')
    for key, old in tx['old'].items():
        if int(node(key).read_text()) not in (old, tx['new'][key]):
            raise RuntimeError(f'{key} changed independently; review before rollback')
    for key, old in tx['old'].items():
        if int(node(key).read_text()) != old:
            node(key).write_text(str(old))
    CONFIG.unlink(missing_ok=True)
    JOURNAL.unlink()
    print('Restored original runtime settings and removed managed configuration.')


def change(action):
    if os.geteuid() != 0:
        raise RuntimeError('Apply and rollback require sudo.')
    STATE.mkdir(mode=0o700, exist_ok=True)
    info = STATE.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
        raise RuntimeError(f'Expected a private root-owned directory at {STATE}')
    with (STATE / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if JOURNAL.exists():
            tx = json.loads(JOURNAL.read_text())
            if action == 'rollback':
                rollback(tx)
                return
            if (not CONFIG.is_symlink() and CONFIG.is_file() and CONFIG.read_text() == tx['config']
                    and all(int(node(k).read_text()) == v for k, v in tx['new'].items())):
                print('Baseline already applied.')
                return
            raise RuntimeError('Incomplete application or configuration drift. Review and use rollback.')
        if action == 'rollback':
            print('No saved changes.')
            return
        if CONFIG.exists() or CONFIG.is_symlink():
            raise RuntimeError(f'Refusing to replace unmanaged file: {CONFIG}')
        old = values()
        if not old:
            raise RuntimeError('No supported kernel controls found.')
        new = {key: max(value, MINIMUM[key]) for key, value in old.items()}
        tx = {'old': old, 'new': new, 'config': content(new)}
        atomic_write(JOURNAL, json.dumps(tx), 0o600)
        try:
            for key, value in new.items():
                if value != old[key]:
                    node(key).write_text(str(value))
                if int(node(key).read_text()) != value:
                    raise RuntimeError(f'Kernel did not accept {key}')
            atomic_write(CONFIG, tx['config'], 0o644)
        except Exception:
            rollback(tx)
            raise
        print(f'Applied {len(new)} controls. Rollback state: {JOURNAL}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', nargs='?', choices=['audit', 'apply', 'rollback'], default='audit')
    args = parser.parse_args()
    try:
        if 'ID=ubuntu' not in Path('/etc/os-release').read_text().splitlines():
            raise RuntimeError('This script targets Ubuntu hosts.')
        if args.action == 'audit':
            audit()
        else:
            change(args.action)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f'{error}\n')
