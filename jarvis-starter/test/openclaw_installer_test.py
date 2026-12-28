"""Offline checks for Ubuntu installation boundaries. No system files or services used."""
from pathlib import Path
import importlib.util
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'scripts/install-openclaw.py'


class Installer(unittest.TestCase):
    def setUp(self):
        spec = importlib.util.spec_from_file_location('installer', SCRIPT)
        self.m = m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        m.ROOT = base / 'release'
        m.RUNTIME = m.ROOT / 'jarvis-starter/openclaw-runtime'
        m.NODE = m.ROOT / 'node'
        m.DROP = base / 'drop/agent.conf'
        m.ENV = base / 'research.env'
        m.UNIT = base / m.SERVICE
        self.actions = []
        m.system = lambda *a: self.actions.append(a)
        m.check_inputs = lambda: True
        m.wait_ready = lambda *a, **kw: None

        def prepare():
            m.RUNTIME.mkdir(parents=True)
            template = m.SOURCE / 'openclaw-runtime' / m.SERVICE
            (m.RUNTIME / m.SERVICE).write_bytes(template.read_bytes())
        m.prepare = prepare

    def test_manifest(self):
        digest = 'a' * 64
        archive = 'node-v24.16.0-linux-x64.tar.xz'
        self.assertEqual(self.m.node_archive(digest+'  '+archive, 'x86_64'), (digest, archive))
        for value in ['../'+archive, archive.replace('.16.', '.15.'), archive.replace('x64','arm64')]:
            with self.assertRaises(RuntimeError):
                self.m.node_archive(digest+'  '+value,'x86_64')

    def test_install_then_rollback(self):
        m = self.m
        m.install(8787)
        token = m.ENV.read_text().split('=')[-1].strip()
        self.assertEqual(len(token), 64)
        self.assertFalse(m.ENV.stat().st_mode & 0o077)
        self.assertNotIn(token,m.DROP.read_text()+m.UNIT.read_text())
        self.assertIn('Restart=always', m.UNIT.read_text())
        self.assertIn('DynamicUser=yes', m.UNIT.read_text())
        self.assertIn('127.0.0.1:18790', m.DROP.read_text())
        m.rollback()
        self.assertFalse(any(path.exists() for path in [m.DROP,m.ENV,m.ROOT,m.UNIT]))
        self.assertEqual(self.actions.count(('restart','astinus.service')),2)

    def test_failed_checks(self):
        for failure in (2,3,4):
            self.actions.clear()
            m = self.m
            with patch.object(m,'wait_ready', side_effect=[None]*(failure-1)+[RuntimeError('unhealthy')]):
                with self.assertRaisesRegex(RuntimeError,'unhealthy'):
                    m.install(8787)
            self.assertFalse(any(path.exists() for path in [m.DROP,m.ENV,m.ROOT,m.UNIT]))
            self.assertEqual(self.actions.count(('restart','astinus.service')),0 if failure==2 else 2)

    def test_unmanaged_unit_preserved(self):
        m = self.m
        m.install(8787)
        m.UNIT.write_text('operator-managed')
        self.actions.clear()
        with self.assertRaises(RuntimeError):
            m.rollback()
        self.assertTrue(m.DROP.exists())
        self.assertEqual(self.actions,[])

    def test_exact_health(self):
        m=self.m
        check=importlib.util.module_from_spec(m.__spec__)
        m.__spec__.loader.exec_module(check)
        data = dict(status='ready',runtimeVersion='2026.11.1',contractVersion=1,tools=['web_search'])
        with patch.object(check,'request',return_value=data):
            check.wait_ready(18790,'synthetic',timeout=0)
            data['tools'].append('write')
            with self.assertRaises(RuntimeError):
                check.wait_ready(18790,'synthetic',timeout=0)


if __name__ == '__main__':
    unittest.main()
