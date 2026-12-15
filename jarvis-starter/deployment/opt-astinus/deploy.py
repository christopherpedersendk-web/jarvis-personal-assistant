#!/usr/bin/python3
"""Approved-release worker for the /opt/astinus Git installation."""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

LIVE = Path('/opt/astinus/current')
DATA = Path('/opt/astinus/shared/data')
STATE = Path('/var/lib/astinus-deploy')
UNIT = 'astinus.service'
REPO = 'https://github.com/christopherpedersendk-web/jarvis-personal-assistant.git'
HEALTH = 'http://127.0.0.1:8787/health'


def run(args, **kw):
    return subprocess.run(args, check=True, **kw)


def user(*args, **kw):
    return run(['/usr/sbin/runuser', '-u', 'astinus', '--', *args], **kw)


def git(folder, *args):
    return user('/usr/bin/git', '-c', 'core.hooksPath=/dev/null', '-c',
                'core.fsmonitor=false', '-C', folder, *args,
                stdout=subprocess.PIPE, text=True).stdout.strip()


def doc(path):
    return json.loads(user('/usr/bin/cat', path, stdout=subprocess.PIPE).stdout)


def checked(value, message):
    if not value:
        raise RuntimeError(message)


def approval():
    state = doc(DATA / 'update-state.json')
    a = state.get('approved')
    if not a:
        return None
    s = state.get('staged') or {}
    checked(re.fullmatch(r'v\d+\.\d+\.\d+', a['version']) and
            re.fullmatch(r'[0-9a-f]{40}', a['sha']), 'Invalid approved release')
    for key in ('version', 'sha', 'testedSha', 'testedAt', 'packageVersion',
                'schemaVersion', 'readableFrom'):
        checked(a[key] == s[key], 'Approval differs from test evidence: ' + key)
    checked(a['approvedAt'] and a['testedAt'] and a['testedSha'] == a['sha']
            and a['packageVersion'] == a['version'][1:], 'Incomplete approval')
    return a


def healthy(version):
    for _ in range(20):
        try:
            with urllib.request.urlopen(HEALTH, timeout=2) as res:
                data = json.loads(res.read(4096))
            if data.get('ok') is True and data.get('version') == version:
                return True
        except (OSError, ValueError):
            pass
        time.sleep(1)
    return False


def record(name, data):
    tmp = STATE / (name + '.tmp')
    with tmp.open('w') as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(STATE / name)


def deploy(check_only):
    a = approval()
    if not a:
        return 'No approved release'
    current = git(LIVE, 'rev-parse', 'HEAD')
    checked(not (STATE / 'pending.json').exists(),
            'Interrupted deployment: inspect pending.json and service before retrying')
    checked(git(LIVE, 'rev-parse', '--show-toplevel') == str(LIVE), 'Unexpected Git root')
    manifest = doc(LIVE / 'jarvis-starter/package.json')
    if current == a['sha']:
        checked(manifest['version'] == a['packageVersion'] and healthy(manifest['version']),
                'Installed commit failed version/health verification')
        return 'Already installed and healthy: ' + a['version']
    result = STATE / 'last-result.json'
    if result.exists():
        last = json.loads(result.read_text())
        if last.get('sha') == a['sha'] and last.get('status') == 'rolled-back':
            return 'Previous attempt rolled back; inspect last-result.json before retry'
    stage = DATA / 'update-staging' / a['version']
    checked(git(stage, 'rev-parse', 'HEAD') == a['sha'] and not
            git(stage, 'status', '--porcelain', '--untracked-files=all', '--ignored=matching'),
            'Tested checkout missing or changed')
    checked(not git(LIVE, 'status', '--porcelain', '--untracked-files=no'), 'Live changes present')
    target = doc(stage / 'jarvis-starter/package.json')
    checked(target['version'] == a['packageVersion'] and
            target['jarvisSchemaVersion'] == a['schemaVersion'] == manifest['jarvisSchemaVersion']
            and target['jarvisReadableSchemaFrom'] == a['readableFrom']
            and a['readableFrom'] <= doc(DATA / 'state.json').get('schemaVersion', 0) <= a['schemaVersion'],
            'Schema or manifest mismatch; manual migration required')
    checked(healthy(manifest['version']), 'Existing service failed health check')
    if check_only:
        return 'Approved release ready for deployment: ' + a['version']
    opts = ['--unshallow'] if git(LIVE, 'rev-parse', '--is-shallow-repository') == 'true' else []
    git(LIVE, 'fetch', *opts, '--no-tags', REPO, 'refs/tags/' + a['version'])
    checked(git(LIVE, 'rev-parse', 'FETCH_HEAD^{commit}') == a['sha'], 'GitHub tag mismatch')
    git(LIVE, 'merge-base', '--is-ancestor', current, a['sha'])
    checked(approval() == a, 'Approval changed')
    backup = STATE / ('before-' + a['sha'] + '.tar.gz')
    tx = {'previous': current, 'sha': a['sha'], 'version': a['version'], 'backup': str(backup)}
    record('pending.json', tx)
    try:
        run(['systemctl', 'stop', UNIT])
        checked(approval() == a, 'Approval changed before activation')
        # Archive using application permissions; root owns the completed backup.
        with backup.with_suffix('.partial').open('wb') as out:
            user('/usr/bin/tar', '-czf', '-', '--exclude=shared/data/update-staging',
                 '-C', '/opt/astinus', 'shared', 'current/jarvis-starter', stdout=out)
        backup.with_suffix('.partial').replace(backup)
        git(LIVE, 'merge', '--ff-only', '--no-overwrite-ignore', a['sha'])
        run(['systemctl', 'start', UNIT])
        checked(healthy(target['version']), 'New release failed health check')
    except Exception as err:
        head = git(LIVE, 'rev-parse', 'HEAD')
        if head == a['sha']:
            run(['systemctl', 'stop', UNIT])
            git(LIVE, 'reset', '--keep', current)
        else:
            checked(head == current, 'Unexpected live HEAD; manual recovery required')
        run(['systemctl', 'start', UNIT])
        checked(healthy(manifest['version']), 'Manual recovery required; pending record retained')
        record('last-result.json', dict(tx, status='rolled-back', reason=str(err)))
        (STATE / 'pending.json').unlink()
        raise
    record('last-result.json', dict(tx, status='installed'))
    (STATE / 'pending.json').unlink()
    return 'Installed and verified ' + a['version']


if __name__ == '__main__':
    os.umask(0o077)
    print(deploy('--check' in sys.argv), flush=True)
