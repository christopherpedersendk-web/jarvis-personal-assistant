"""Offline tests: no root journal, systemd, live deployer or device access."""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('receipt', Path(__file__).with_name('publish-deployment-receipt.py'))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class ReceiptTests(unittest.TestCase):
    def setUp(self):
        self.row = {'version': 'v10.5.0', 'sha': 'a' * 40, 'status': 'rolled-back',
                    'reason': 'Backup failed: /private/secret', 'backup': '/private/hidden'}

    def test_projection(self):
        projected = mod.project(self.row, modified_at=1)
        self.assertEqual(projected['reasonCode'], 'BACKUP_FAILED')
        self.assertNotIn('private', json.dumps(projected))
        self.assertEqual(mod.project(self.row, pending=True)['status'], 'pending')
        with self.assertRaises(ValueError):
            mod.project(dict(self.row, sha='bad'))
        with self.assertRaises(ValueError):
            mod.project(dict(self.row, status='not-valid'))

    def test_writer_replaces_link_not_destination(self):
        with tempfile.TemporaryDirectory() as path:
            target = Path(path) / 'untouched'
            target.write_text('keep')
            file = Path(path) / 'deployment-result.json'
            file.symlink_to(target)
            receipt = json.dumps(mod.project(self.row)).encode()
            subprocess.run([sys.executable, '-I', '-c', mod.WRITER, path], input=receipt, check=True)
            self.assertFalse(file.is_symlink())
            self.assertEqual(target.read_text(), 'keep')
            self.assertEqual(file.read_bytes(), receipt)
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(len(list(Path(path).glob('*.tmp'))), 0)


if __name__ == '__main__':
    unittest.main()
