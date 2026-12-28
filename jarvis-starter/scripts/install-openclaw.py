#!/usr/bin/env python3
"""Ubuntu first install for the v10.0.4 checkout. No production changes without --install."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import pwd
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

SOURCE = Path(__file__).resolve().parents[1]
ROOT = Path('/opt/astinus-openclaw-10.0.4')
SERVICE = 'openjarvis-research.service'
UNIT = Path('/etc/systemd/system') / SERVICE
ENV = Path('/etc/openjarvis-research.env')
DROP = Path('/etc/systemd/system/astinus.service.d/90-openclaw-10.0.4.conf')
MARK = '# ASTINUS managed OpenClaw 10.0.4'
NODE = ROOT / 'node'
RUNTIME = ROOT / 'jarvis-starter/openclaw-runtime'
DIST = 'https://nodejs.org/dist/latest-v24.x/'
PATH = '/usr/sbin:/usr/bin:/sbin:/bin'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def system(*args, check=True):
    return subprocess.run(['systemctl', *args], env={'PATH': PATH}, check=check,
                          text=True, stdout=subprocess.PIPE, timeout=100).stdout.strip()


def request(port, path, token=None):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        conn.request('GET', path, headers={'Authorization': 'Bearer ' + token} if token else {})
        response = conn.getresponse()
        return json.loads(response.read(4096)) if response.status == 200 else {}
    except (OSError, ValueError, http.client.HTTPException):
        return {}
    finally:
        conn.close()


def wait_ready(port, token=None, timeout=150):
    deadline = time.monotonic() + timeout
    while True:
        data = request(port, '/health', token)
        if isinstance(data, dict):
            if token and all(data.get(k) == v for k, v in {
                    'contractVersion': 1, 'runtimeVersion': '2026.11.1',
                    'status': 'ready', 'tools': ['web_search']}.items()):
                return
            if not token and data.get('ok') is True and data.get('version') == '10.0.4':
                return
        require(time.monotonic() < deadline, 'Local service health or version check failed.')
        time.sleep(2)


def node_archive(manifest, machine):
    arch = {'x86_64': 'x64', 'aarch64': 'arm64'}.get(machine)
    require(arch, 'Expected Ubuntu x86_64 or aarch64.')
    for line in manifest.splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})\s+(node-v24\.(\d+)\.\d+-linux-' + arch + r'\.tar\.xz)', line)
        if match and int(match[3]) >= 16:
            return match[1], match[2]
    raise RuntimeError('No matching Node 24.16+ archive in SHA256 manifest.')


def write_new(path, body):
    with path.open('x') as out:
        os.fchmod(out.fileno(), 0o600)
        out.write(MARK + '\n' + body)
        out.flush()
        os.fsync(out.fileno())


def check_inputs():
    require(os.geteuid() == 0 and Path('/run/systemd/system').is_dir(), 'Use sudo on Ubuntu with systemd.')
    require(sys.version_info >= (3, 11), 'Use Python 3.11 or newer.')
    require(json.loads((SOURCE / 'package.json').read_text())['version'] == '10.0.4', 'Use the v10.0.4 checkout.')
    for path in [ROOT, UNIT, ENV, DROP]:
        require(not os.path.lexists(path), 'Existing installation or conflict at ' + str(path) + '. Left untouched.')
    require(not DROP.parent.is_symlink(), 'Refusing linked drop-in directory.')
    require(not system('show', SERVICE, '-p', 'FragmentPath', '--value', check=False), 'Another gateway unit exists.')
    require(system('is-active', 'astinus.service') == 'active', 'Start ASTINUS before installing.')
    pid = int(system('show', 'astinus.service', '-p', 'MainPID', '--value'))
    names = {entry.partition(b'=')[0] for entry in Path(f'/proc/{pid}/environ').read_bytes().split(b'\0')}
    require(not any(k.startswith((b'OPENJARVIS_', b'JARVIS_OPENCLAW_')) for k in names),
            'Existing host configuration detected. Review it instead of overwriting it.')
    for port in (18790, 18791):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', port))
    require((SOURCE / 'openclaw-runtime/vendor/npm-12.2.3-unbundled.tgz').is_file(), 'Use a complete release checkout.')
    require(shutil.disk_usage('/opt').free >= 3 * 1024**3, 'At least 3 GiB free required in /opt.')
    require(all(shutil.which(name, path=PATH) for name in ['runuser', 'useradd', 'userdel', 'tar', 'xz']),
            'Install util-linux, tar and xz-utils.')
    return b'JARVIS_BROWSER_IMAGE' in names


def prepare():
    # Keep ASTINUS on its existing Node version. The research service uses a private runtime.
    with urllib.request.urlopen(DIST + 'SHASUMS256.txt', timeout=30) as resp:
        digest, filename = node_archive(resp.read().decode(), platform.machine())
    archive = ROOT / filename
    with urllib.request.urlopen(DIST + filename, timeout=90) as resp, archive.open('xb') as out:
        shutil.copyfileobj(resp, out)
    with archive.open('rb') as src:
        require(hashlib.file_digest(src, 'sha256').hexdigest() == digest, 'Node archive checksum mismatch.')
    archive.chmod(0o644)
    ROOT.chmod(0o755)
    NODE.mkdir(mode=0o755)
    RUNTIME.parent.mkdir(mode=0o755)
    RUNTIME.parent.chmod(0o755)
    for name in ['privacy.mjs', 'openjarvis-transport.mjs']:
        shutil.copyfile(SOURCE / name, RUNTIME.parent / name)
    shutil.copytree(SOURCE / 'openclaw-runtime', RUNTIME, ignore=shutil.ignore_patterns('node_modules', '.env*', '.npmrc', '.git'))
    for item in RUNTIME.parent.rglob('*'):
        item.chmod(0o755 if item.is_dir() else 0o644)
    # A disposable unprivileged user owns only build outputs. Never execute Node or npm as root.
    user = 'ocbuild-' + secrets.token_hex(5)
    cache = ROOT / 'cache'
    cache.mkdir()
    subprocess.run(['useradd', '--system', '--no-create-home', '--no-user-group',
                    '--shell', '/usr/sbin/nologin', user], check=True)
    try:
        uid = pwd.getpwnam(user).pw_uid
        for path in [NODE, RUNTIME, cache]:
            path.chmod(0o755)
            os.chown(path, uid, 0)
        def build(*command, capture=False):
            return subprocess.run(['runuser', '-u', user, '--', 'env', '-i', 'HOME=' + str(cache),
                            'PATH=' + str(NODE / 'bin') + ':' + PATH, *command],
                           cwd=RUNTIME, env={'PATH':PATH}, timeout=900, check=True, umask=0o022,
                           stdout=subprocess.PIPE if capture else None)
        build('tar', '-xJf', archive, '--strip-components=1', '-C', NODE)
        build('npm', 'ci', '--ignore-scripts', '--no-fund', '--no-audit')
        build('npm', 'audit', '--omit=dev', '--audit-level=high')
        # Reject permissive dependency directories before plugin discovery.
        build('chmod', '-R', 'go-w', 'node_modules')
        # OpenClaw prepares its package on first CLI use. Do it before the
        # service's read-only mount, without any service or operator secrets.
        build('node', '--input-type=module', '-e', '''
            import { gatewayConfig } from './config.mjs';
            import { writeFileSync } from 'node:fs';
            import { randomBytes } from 'node:crypto';
            const cfg = gatewayConfig({port:18791, token:randomBytes(32).toString('hex'),
                workspace:process.env.HOME, pluginPath:process.cwd()+'/node_modules/@openclaw/parallel-plugin'});
            writeFileSync(process.env.HOME+'/openclaw.json', JSON.stringify(cfg), {mode:0o600});
        ''')
        validated = build('OPENCLAW_CONFIG_PATH=' + str(cache / 'openclaw.json'), 'OPENCLAW_NO_AUTO_UPDATE=1',
              'node', 'node_modules/openclaw/openclaw.mjs', 'config', 'validate', '--json', capture=True)
        report = json.loads(validated.stdout)
        require(report.get('valid') is True and not any(
            row.get('path', '').startswith(('plugins.', 'tools.web.search'))
            for row in report.get('warnings', [])), 'OpenClaw search plugin validation failed.')
    finally:
        subprocess.run(['userdel', user], check=True)
    subprocess.run(['chown', '-hR', 'root:root', NODE, RUNTIME], check=True)
    subprocess.run(['chmod', '-R', 'a+rX,go-w', NODE, RUNTIME], check=True)
    shutil.rmtree(cache)
    archive.unlink()
    for package in ('openclaw', '@openclaw/parallel-plugin'):
        metadata = RUNTIME / 'node_modules' / package / 'package.json'
        require(json.loads(metadata.read_text())['version'] == '2026.11.1', 'Unexpected runtime version.')


def rollback():
    require(not ROOT.is_symlink() and (ROOT / 'owner').read_text() == MARK, 'No managed installation.')
    require(not DROP.parent.is_symlink(), 'Refusing linked drop-in directory.')
    for path in [DROP, UNIT, ENV]:
        if os.path.lexists(path):
            require(not path.is_symlink() and path.read_text().startswith(MARK + '\n'),
                    'Unmanaged file detected. Nothing removed.')
    linked = DROP.exists()
    if linked:
        DROP.unlink()
        system('daemon-reload')
        system('restart', 'astinus.service')
    if UNIT.exists():
        system('disable', '--now', SERVICE)
        UNIT.unlink()
    ENV.unlink(missing_ok=True)
    system('daemon-reload')
    shutil.rmtree(ROOT)


def install(port):
    image = check_inputs()
    wait_ready(port, timeout=0)
    ROOT.mkdir(mode=0o755)
    (ROOT / 'owner').write_text(MARK)
    try:
        prepare()
        token = secrets.token_hex(32)
        write_new(ENV, f'OPENJARVIS_GATEWAY_TOKEN={token}\n')
        template = (RUNTIME / SERVICE).read_text()
        unit = template.replace('/opt/openjarvis/node-v24.16.0-linux-x64', str(NODE))
        unit = unit.replace('/opt/openjarvis/jarvis-starter', str(RUNTIME.parent))
        unit = unit.replace('Restart=no', 'Restart=always\nRestartSec=15s')
        require('ExecStart=' + str(NODE / 'bin/node') in unit, 'Unexpected service template.')
        write_new(UNIT, unit)
        UNIT.chmod(0o644)
        system('daemon-reload')
        system('enable', '--now', SERVICE)
        wait_ready(18790, token)
        DROP.parent.mkdir(mode=0o755, exist_ok=True)
        write_new(DROP, f"""[Service]
EnvironmentFile={ENV}
Environment=OPENJARVIS_ENABLED=yes
Environment=OPENJARVIS_GATEWAY_MODE=restricted-v1
Environment=OPENJARVIS_GATEWAY_URL=http://127.0.0.1:18790
Environment=JARVIS_OPENCLAW_RUNTIME_DIRECTORY={RUNTIME}
Environment=JARVIS_OPENCLAW_NODE={NODE}/bin/node
""")
        DROP.chmod(0o644)
        system('daemon-reload')
        system('restart', 'astinus.service')
        wait_ready(port, timeout=60)
        wait_ready(18790, token, timeout=15)
        print('ASTINUS and restricted gateway ready. Use Agenter → OpenClaw Skills → Test søgning.')
        print('Check the product container in Agenter.' if image else 'Product browser needs a reviewed local browser image.')
    except BaseException:
        print('Installation failed. Rolling back managed files.', file=sys.stderr)
        rollback()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--install', action='store_true')
    mode.add_argument('--rollback', action='store_true')
    parser.add_argument('--port', type=int, default=8787)
    args = parser.parse_args()
    os.umask(0o077)
    os.environ.clear()
    os.environ['PATH'] = PATH
    os.chdir('/')
    if args.rollback:
        rollback()
    elif args.install:
        install(args.port)
    else:
        check_inputs()
        wait_ready(args.port, timeout=0)
        print('Preflight passed. Run with --install to provision OpenClaw and restart ASTINUS.')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error) if isinstance(error, RuntimeError) else type(error).__name__ + ': check service and build output.', file=sys.stderr)
        sys.exit(1)
