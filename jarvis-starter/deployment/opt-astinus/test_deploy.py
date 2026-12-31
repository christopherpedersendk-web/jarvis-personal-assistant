"""Run with python3 -m unittest -v test_deploy.py from this directory."""
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import deploy as d


class Transaction(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.commands = []
        self.old = 'a' * 40
        self.new = 'b' * 40
        self.head = self.old
        self.a = dict(version='v2.0.0', sha=self.new, schemaVersion=1,
                      readableFrom=1, packageVersion='2.0.0')
        self.original = dict(version='1.2.0', revision=4, sha256='old', fingerprinted=True)
        self.target = dict(self.original, sha256='new')
        self.pid = 12
        self.running = self.original
        self.fail_new = self.fail_old = False
        self.hold_pid = False
        self.remote = False
        mocks = patch.multiple(d, LIVE=self.root/'live', DATA=self.root/'data', STATE=self.root,
                               approval=lambda: self.a, git=self.git, run=self.run_cmd,
                               doc=self.doc, user=lambda *a, **k: None, healthy=lambda v: True,
                               lan_pid=lambda: None if self.remote else self.pid,
                               lan_release=lambda folder, sha: self.original if sha == self.old else self.target,
                               lan_health=self.health)
        mocks.start()
        self.addCleanup(mocks.stop)
        wait = patch.object(d.time, 'sleep', return_value=None)
        wait.start()
        self.addCleanup(wait.stop)

    def doc(self, path):
        return dict(version='1.0.0' if d.LIVE in path.parents else '2.0.0',
                    jarvisSchemaVersion=1, jarvisReadableSchemaFrom=1, schemaVersion=1)

    def git(self, folder, *args):
        if args == ('rev-parse', '--show-toplevel'):
            return str(d.LIVE)
        if args == ('rev-parse', 'HEAD'):
            return self.head if folder == d.LIVE else self.new
        if args[-1] == 'FETCH_HEAD^{commit}':
            return self.new
        if args[0] in ('merge', 'reset'):
            self.head = args[-1]
        return ''

    def run_cmd(self, args):
        self.commands.append(tuple(args[1:]))
        if args[1:] == ['start', d.LAN_UNIT]:
            if not self.hold_pid:
                self.pid += 1
            self.running = self.target if self.head == self.new else self.original

    def health(self, pid):
        r = self.running
        fail = self.fail_new if self.head == self.new else self.fail_old
        return dict(ok=True, agent='jarvis-lan-agent', agentVersion=r['version'],
                    homeControlRevision=r['revision'], runtimeSha256='stale' if fail else r['sha256'])

    def test_changed_code_same_version(self):
        d.deploy(False)
        self.assertEqual(self.commands, [('stop', d.UNIT), ('stop', d.LAN_UNIT),
                                        ('start', d.LAN_UNIT), ('start', d.UNIT)])
        tx = json.loads((self.root/'last-result.json').read_text())
        self.assertEqual(tx['lan']['verifiedPid'], 13)
        self.assertEqual(tx['status'], 'installed')

    def test_web_only_or_remote(self):
        self.target = self.original
        d.deploy(False)
        self.assertEqual(self.commands, [('stop', d.UNIT), ('start', d.UNIT)])
        self.set_remote_and_retry()

    def set_remote_and_retry(self):
        self.remote = True
        self.head = self.old
        self.commands.clear()
        d.deploy(False)
        self.assertEqual(self.commands, [('stop', d.UNIT), ('start', d.UNIT)])

    def test_check_only(self):
        d.deploy(True)
        self.assertEqual(self.commands, [])

    def test_stale_agent_rolls_back(self):
        self.fail_new = True
        with self.assertRaises(RuntimeError):
            d.deploy(False)
        self.assertEqual(self.head, self.old)
        self.assertEqual(self.commands.count(('start', d.LAN_UNIT)), 2)
        self.assertEqual(json.loads((self.root/'last-result.json').read_text())['status'], 'rolled-back')
        self.assertFalse((self.root/'pending.json').exists())

    def test_old_pid_rejected(self):
        self.hold_pid = True
        with self.assertRaises(RuntimeError):
            d.deploy(False)
        self.assertEqual(self.head, self.old)

    def test_recovery_failure_keeps_pending(self):
        self.fail_new = self.fail_old = True
        with self.assertRaises(RuntimeError):
            d.deploy(False)
        self.assertTrue((self.root/'pending.json').exists())

    def test_already_installed_wrong_version_or_revision(self):
        self.head = self.new
        self.target = dict(self.original)
        self.a['packageVersion'] = '1.0.0'
        for change in (dict(version='1.1.0'), dict(revision=3)):
            self.running = dict(self.original, **change)
            with self.assertRaisesRegex(RuntimeError, 'LAN agent'):
                d.deploy(False)
        self.assertEqual(self.commands, [])

    def test_legacy_recovery(self):
        self.original.update(fingerprinted=False)
        self.fail_new = self.fail_old = True
        with self.assertRaises(RuntimeError):
            d.deploy(False)
        self.assertFalse((self.root/'pending.json').exists())


class AgentIntegration(unittest.TestCase):
    def test_real_agent_health_is_bound_to_startup_code(self):
        source = Path(__file__).resolve().parents[3] / 'jarvis-lan-agent'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / 'jarvis-lan-agent'
            folder.mkdir()
            for name in d.LAN_FILES:
                shutil.copyfile(source/name, folder/name)
            def git(*args):
                return subprocess.check_output(['git', '-C', root, *args], text=True)
            git('init', '-q')
            git('config', 'core.autocrlf', 'false')
            git('add', 'jarvis-lan-agent')
            tree = git('write-tree').strip()
            with patch.object(d, 'user', side_effect=lambda *a, **kw: d.run(['git', *a[1:]], **kw)):
                expected = d.lan_release(root, tree)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            token = secrets.token_hex(32)
            env = dict(PATH=os.environ['PATH'], JARVIS_LAN_PORT=str(port), JARVIS_LAN_READ_TOKEN=token)
            if 'SystemRoot' in os.environ:
                env['SystemRoot'] = os.environ['SystemRoot']
            proc = subprocess.Popen(['node', 'server.mjs'], cwd=folder, env=env)
            try:
                def fake_run(args, **kw):
                    return subprocess.CompletedProcess(args, 0, stdout=f'LISTEN 0 1 127.0.0.1:{port} *:* users:(("node",pid={proc.pid},fd=1))')
                config = f'JARVIS_LAN_PORT={port}\nJARVIS_LAN_READ_TOKEN="{token}"\n'
                with patch.object(d, 'run', side_effect=fake_run), patch.object(d, 'user', return_value=subprocess.CompletedProcess([], 0, stdout=config)), patch.object(d, 'lan_pid', return_value=proc.pid):
                    self.assertEqual(d.verify_lan(expected), proc.pid)
                    with (folder/'security-monitor.mjs').open('a') as f:
                        f.write('\n// replaced after launch\n')
                    self.assertEqual(d.lan_health(proc.pid)['runtimeSha256'], expected['sha256'])
            finally:
                proc.terminate()
                proc.wait(timeout=5)


if __name__ == '__main__':
    unittest.main()
