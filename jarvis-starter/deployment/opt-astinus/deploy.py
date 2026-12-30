#!/usr/bin/python3
"""Approved-release worker for the /opt/astinus Git installation."""
import hashlib
import http.client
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


LAN_UNIT = 'astinus-lan-agent.service'
LAN_ENV = Path('/opt/astinus/shared/lan-agent.env')
LAN_FILES = ('server.mjs', 'security-monitor.mjs', 'package.json')


def lan_pid():
    result = subprocess.run(
        ['systemctl', 'show', LAN_UNIT, '-p', 'LoadState', '-p', 'ActiveState',
         '-p', 'MainPID', '-p', 'WorkingDirectory'], stdout=subprocess.PIPE,
        text=True)
    info = dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)
    if info.get('LoadState') == 'not-found':
        return None  # Installation with a separate LAN agent.
    result.check_returncode()
    checked(info.get('LoadState') == 'loaded' and info.get('ActiveState') == 'active'
            and int(info['MainPID']) > 0, 'Co-located LAN agent is not active')
    checked(info['WorkingDirectory'] == str(LIVE / 'jarvis-lan-agent'),
            'Unexpected LAN agent working directory')
    return int(info['MainPID'])


def lan_release(folder, sha):
    # Read committed bytes as the service user, never import checkout code as root.
    files = [user('/usr/bin/git', '-C', folder, 'cat-file', 'blob',
                  sha + ':jarvis-lan-agent/' + name, stdout=subprocess.PIPE).stdout
             for name in LAN_FILES]
    source = files[0].decode()
    version = json.loads(files[2])['version']
    rev = re.search(r'^const HOME_CONTROL_REVISION = (\d+);', source, re.M)
    checked(re.fullmatch(r'\d+\.\d+\.\d+', version) and rev and
            ("const LAN_AGENT_VERSION = '" + version + "';") in source,
            'Unsupported LAN agent version contract')
    # Also restart for newly introduced runtime modules even if version is unchanged.
    paths = git(folder, 'ls-tree', '-r', sha, '--', 'jarvis-lan-agent').splitlines()
    modules = [line for line in paths if line.endswith(('.mjs', '.js', '.cjs', '.json'))
               and '/test/' not in line and not line.endswith('.test.mjs')]
    return {'version': version, 'revision': int(rev[1]),
            'modules': hashlib.sha256('\n'.join(modules).encode()).hexdigest(),
            'sha256': hashlib.sha256(b'\0'.join(files)).hexdigest(),
            'fingerprinted': 'runtimeSha256' in source}


def lan_health(pid):
    # Parse only the two plain settings from the provisioning file. No shell,
    # write token, proxy, redirects, credentials in argv or health body in logs.
    raw = user('/usr/bin/cat', LAN_ENV, stdout=subprocess.PIPE, text=True).stdout
    settings = {}
    for line in raw.splitlines():
        m = re.fullmatch(r'\s*(?:export\s+)?(JARVIS_LAN_READ_TOKEN|JARVIS_LAN_PORT)\s*=\s*'
                         r"""(?:"([^"]*)"|'([^']*)'|([^#\s]+))\s*(?:#.*)?""", line)
        if m:
            settings[m[1]] = next(v for v in m.groups()[1:] if v is not None)
    token = settings.get('JARVIS_LAN_READ_TOKEN', '')
    port = int(settings.get('JARVIS_LAN_PORT') or 8790)
    checked(len(token) >= 32 and token.isascii() and token.isprintable()
            and 0 < port < 65536, 'Invalid LAN probe configuration')
    sockets = run(['/usr/bin/ss', '-H', '-ltnp', 'sport', '=', str(port)],
                  stdout=subprocess.PIPE, text=True).stdout
    checked(any(f'127.0.0.1:{port}' in row.split() and f'pid={pid},' in row
                for row in sockets.splitlines()), 'LAN service does not own loopback port')
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=2)
    try:
        conn.request('GET', '/health', headers={'Authorization': 'Bearer ' + token})
        res = conn.getresponse()
        checked(res.status == 200, 'LAN health request rejected')
        return json.loads(res.read(16384))
    finally:
        conn.close()


def verify_lan(expected, previous_pid=None):
    for attempt in range(20):
        try:
            pid = lan_pid()
            if pid and pid != previous_pid:
                data = lan_health(pid)
                if (isinstance(data, dict) and data.get('ok') is True
                        and data.get('agent') == 'jarvis-lan-agent'
                        and data.get('agentVersion') == expected['version']
                        and data.get('homeControlRevision') == expected['revision']
                        and (not expected['fingerprinted'] or
                             data.get('runtimeSha256') == expected['sha256'])
                        and lan_pid() == pid):
                    return pid
        except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError,
                http.client.HTTPException):
            pass
        if attempt < 19:
            time.sleep(1)
    raise RuntimeError('LAN agent process, health, version, revision or fingerprint mismatch')


def deploy(check_only):
    a = approval()
    if not a:
        return 'No approved release'
    current = git(LIVE, 'rev-parse', 'HEAD')
    checked(not (STATE / 'pending.json').exists(),
            'Interrupted deployment: inspect pending.json and service before retrying')
    checked(git(LIVE, 'rev-parse', '--show-toplevel') == str(LIVE), 'Unexpected Git root')
    manifest = doc(LIVE / 'jarvis-starter/package.json')
    pid = lan_pid()
    previous = lan_release(LIVE, current) if pid else None
    if current == a['sha']:
        if pid:
            verify_lan(previous)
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
    wanted = lan_release(stage, a['sha']) if pid else None
    if pid and previous['fingerprinted']:
        checked(wanted['fingerprinted'], 'LAN release removed the startup fingerprint')
    changed = previous != wanted
    if pid and not changed:
        verify_lan(previous)
    if check_only:
        return 'Approved release ready for deployment: ' + a['version']
    opts = ['--unshallow'] if git(LIVE, 'rev-parse', '--is-shallow-repository') == 'true' else []
    git(LIVE, 'fetch', *opts, '--no-tags', REPO, 'refs/tags/' + a['version'])
    checked(git(LIVE, 'rev-parse', 'FETCH_HEAD^{commit}') == a['sha'], 'GitHub tag mismatch')
    git(LIVE, 'merge-base', '--is-ancestor', current, a['sha'])
    checked(approval() == a, 'Approval changed')
    backup = STATE / ('before-' + a['sha'] + '.tar.gz')
    tx = {'previous': current, 'sha': a['sha'], 'version': a['version'], 'backup': str(backup)}
    if pid:
        tx['lan'] = dict(wanted, restart=changed, previousPid=pid)
    record('pending.json', tx)
    try:
        run(['systemctl', 'stop', UNIT])
        checked(approval() == a, 'Approval changed before activation')
        if changed:
            run(['systemctl', 'stop', LAN_UNIT])
        # Archive using application permissions; root owns the completed backup.
        with backup.with_suffix('.partial').open('wb') as out:
            user('/usr/bin/tar', '-czf', '-', '--exclude=shared/data/update-staging',
                 '-C', '/opt/astinus', 'shared', 'current/jarvis-starter',
                 *(['current/jarvis-lan-agent'] if pid else []), stdout=out)
        backup.with_suffix('.partial').replace(backup)
        git(LIVE, 'merge', '--ff-only', '--no-overwrite-ignore', a['sha'])
        if changed:
            run(['systemctl', 'start', LAN_UNIT])
        if pid:
            tx['lan']['verifiedPid'] = verify_lan(wanted, pid if changed else None)
        run(['systemctl', 'start', UNIT])
        checked(healthy(target['version']), 'New release failed health check')
    except Exception as err:
        head = git(LIVE, 'rev-parse', 'HEAD')
        if head == a['sha']:
            run(['systemctl', 'stop', UNIT])
            if changed:
                run(['systemctl', 'stop', LAN_UNIT])
            git(LIVE, 'reset', '--keep', current)
        else:
            checked(head == current, 'Unexpected live HEAD; manual recovery required')
        if changed:
            run(['systemctl', 'start', LAN_UNIT])
        run(['systemctl', 'start', UNIT])
        if pid:
            tx['lanRollbackPid'] = verify_lan(previous)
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
