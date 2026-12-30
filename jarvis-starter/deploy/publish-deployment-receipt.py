#!/usr/bin/env python3
"""Read-only projection of the separately maintained root deployer journal.

Install only after reviewing the root-owned copy. Never execute from a writable
application checkout as root. No release activation, retry or journal mutation.
"""
import json
import os
import re
import stat
import subprocess
from datetime import datetime, timezone
from pathlib import Path

STATE = Path('/var/lib/astinus-deploy')
DATA = '/opt/astinus/shared/data'
MAX_BYTES = 8192
STATUSES = {'installed', 'rolled-back', 'rollback-blocked', 'failed', 'pending'}

# The root process never opens or changes a path in application-owned DATA.
# The fixed unprivileged writer atomically replaces just its diagnostic file.
WRITER = '''
import os, sys, stat, secrets
directory = sys.argv[1]
content = sys.stdin.buffer.read(8193)
if not content or len(content) > 8192:
    raise SystemExit("Invalid receipt size")
fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
tmp = ".deployment-result-" + secrets.token_hex(16) + ".tmp"
try:
    if os.fstat(fd).st_uid != os.getuid():
        raise SystemExit("Unexpected deployment data directory owner")
    dst = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
    try:
        with os.fdopen(dst, "wb") as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, "deployment-result.json", src_dir_fd=fd, dst_dir_fd=fd)
        os.fsync(fd)
    finally:
        try:
            os.unlink(tmp, dir_fd=fd)
        except FileNotFoundError:
            pass
finally:
    os.close(fd)
'''


def project(record, *, pending=False, modified_at=None):
    if not isinstance(record, dict):
        raise ValueError('Invalid deployment record')
    version, sha = record.get('version'), record.get('sha')
    if not isinstance(version, str) or not re.fullmatch(r'v\d+\.\d+\.\d+', version) \
            or not isinstance(sha, str) or not re.fullmatch(r'[0-9a-f]{40}', sha):
        raise ValueError('Invalid deployment identity')
    status = 'pending' if pending else record.get('status')
    if status not in STATUSES:
        raise ValueError('Invalid deployment outcome')
    receipt = {'version': version, 'sha': sha, 'status': status}
    if modified_at is not None:
        receipt['at'] = datetime.fromtimestamp(modified_at, timezone.utc).isoformat()
    raw = record.get('reason')
    reason = raw.lower() if isinstance(raw, str) else ''
    if status in ('rolled-back', 'failed', 'rollback-blocked'):
        if status == 'rollback-blocked':
            code = 'ROLLBACK_FAILED'
        elif 'backup failed' in reason or '/usr/bin/tar' in reason:
            code = 'BACKUP_FAILED'
        elif 'health check' in reason or 'readiness' in reason:
            code = 'HEALTH_FAILED'
        else:
            code = 'UNKNOWN'
        receipt['reasonCode'] = code
    return receipt


def read_record(directory_fd, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, 'rb') as file:
        meta = os.fstat(file.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
            raise ValueError('Unsafe root deployment journal')
        content = file.read(MAX_BYTES + 1)
        if len(content) > MAX_BYTES:
            raise ValueError('Deployment journal exceeds size limit')
        return json.loads(content), meta.st_mtime


def main():
    if os.geteuid() != 0:
        raise SystemExit('Root-owned journal reader requires root')
    fd = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        meta = os.fstat(fd)
        if meta.st_uid != 0 or meta.st_mode & 0o022:
            raise ValueError('Unsafe deployment journal directory')
        pending = read_record(fd, 'pending.json')
        result = pending or read_record(fd, 'last-result.json')
        if result is None:
            print('No deployment receipt to publish')
            return
        record, modified_at = result
        receipt = project(record, pending=pending is not None, modified_at=modified_at)
    finally:
        os.close(fd)
    subprocess.run(['/usr/bin/python3', '-I', '-c', WRITER, DATA],
                   user='astinus', group='astinus', extra_groups=[],
                   input=json.dumps(receipt).encode(), check=True, cwd='/',
                   env={'PATH': '/usr/bin:/usr/sbin', 'LANG': 'C'}, timeout=10)
    print('Deployment receipt published:', receipt['status'], receipt['version'])


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except Exception:
        # Never leak raw journal contents or traceback paths to the service logs.
        raise SystemExit('Deployment receipt not published; inspect root journal and publisher permissions locally.')
