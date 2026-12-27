import json
from pathlib import Path
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import run


class Serial(unittest.TestCase):
    def test_release(self):
        paths = []

        def launch(cmd, *, env, **kwargs):
            path = Path(env['MODEL'])
            if cmd[0] != 'node':
                self.assertTrue(all(not p.exists() for p in paths))
                paths.append(path)
                path.write_bytes(b'fixture')
                return
            spec = run.PROFILES[env['QUANT']]
            rows = [dict(id=i, quant=env['QUANT'], sha256=spec['sha256'],
                         modelBytes=spec['bytes'], mmap=True, output=[1])
                    for i in ['mini', 'correction']]
            return SimpleNamespace(stdout='\n'.join(map(json.dumps, rows)))

        with patch.object(run.shutil, 'disk_usage', return_value=SimpleNamespace(free=50e9)), \
                patch.object(run.subprocess, 'run', side_effect=launch):
            for name in run.PROFILES:
                run.run(name)
            with patch.object(run.subprocess, 'run', side_effect=RuntimeError('stop')):
                with self.assertRaises(RuntimeError):
                    run.run('Q8_0')
        self.assertEqual(len(paths), 7)
        self.assertTrue(all(not p.exists() for p in paths))

    def test_budget(self):
        with patch.object(run.shutil, 'disk_usage', return_value=SimpleNamespace(free=1)), \
                patch.object(run.subprocess, 'run') as command:
            with self.assertRaises(OSError):
                run.run('Q8_0')
            command.assert_not_called()


if __name__ == '__main__':
    unittest.main()
