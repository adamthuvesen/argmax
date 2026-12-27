"""Exercise Cargo freshness with the same fixture under three checkout states."""

from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).with_name("restore-inputs.py").resolve()


class CargoInputs(unittest.TestCase):
    def test_checkout_and_defect(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            project = root / "src-tauri"
            project.mkdir()
            (project / "Cargo.toml").write_text(
                '[package]\nname="probe"\nversion="0.1.0"\nedition="2021"\n[lib]\npath="lib.rs"\n'
            )
            source = project / "lib.rs"
            source.write_text("#[test] fn check() { assert_eq!(1, 1); }")
            timestamp = source.stat().st_mtime_ns

            def restore():
                subprocess.run(
                    [sys.executable, HELPER], cwd=root, check=True, input=b"src-tauri/lib.rs\0"
                )

            def test():
                return subprocess.run(
                    ["cargo", "test", "--offline", "--lib"], cwd=project,
                    env={**os.environ, "CARGO_TARGET_DIR": str(project / "target")},
                    capture_output=True, text=True,
                )

            restore()
            first = test()
            self.assertEqual(first.returncode, 0, first.stderr)
            source.touch()
            restore()
            self.assertEqual(source.stat().st_mtime_ns, timestamp)
            warm = test()
            self.assertEqual(warm.returncode, 0, warm.stderr)
            self.assertIn("1 passed", warm.stdout)

            source.write_text("#[test] fn check() { assert_eq!(1, 2); }")
            changed = source.stat().st_mtime_ns
            restore()
            self.assertEqual(source.stat().st_mtime_ns, changed)
            broken = test()
            self.assertNotEqual(broken.returncode, 0)
            self.assertIn("check ... FAILED", broken.stdout)


if __name__ == "__main__":
    unittest.main()
