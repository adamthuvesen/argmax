"""Check actual Cargo reuse and failure detection with a tiny offline crate."""

from pathlib import Path
import os
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).with_name("restore-inputs.py").resolve()


class CargoInputs(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.project = self.root / "src-tauri"
        self.caps = self.project / "capabilities"
        self.caps.mkdir(parents=True)
        self.policy = self.caps / "default.json"
        self.policy.write_text("good")
        self.source = self.project / "lib.rs"
        self.source.write_text('#[test] fn check() { std::fs::write("ran", "ok").unwrap(); }')

    def restore(self, *extra):
        tracked = ["src-tauri/lib.rs", "src-tauri/capabilities/default.json", *extra]
        subprocess.run(
            [sys.executable, HELPER], cwd=self.root, check=True,
            input="\0".join(tracked).encode() + b"\0",
        )

    def test_checkout_and_defect(self):
        (self.project / "Cargo.toml").write_text(
            '[package]\nname="probe"\nversion="0.1.0"\nedition="2021"\n[lib]\npath="lib.rs"\n'
        )
        # tauri-build watches the directory, even when every file is unchanged.
        (self.project / "build.rs").write_text(
            'fn main() { println!("cargo:rerun-if-changed=capabilities");'
            'assert_eq!(std::fs::read_to_string("capabilities/default.json").unwrap(), "good"); }'
        )

        def test():
            return subprocess.run(
                ["cargo", "test", "--offline", "--lib"], cwd=self.project,
                env={**os.environ, "CARGO_TARGET_DIR": str(self.project / "target")},
                capture_output=True, text=True,
            )

        self.restore()
        first = test()
        self.assertEqual(first.returncode, 0, first.stderr)
        ran = self.project / "ran"
        ran.unlink()
        for path in (self.source, self.policy, self.caps):
            path.touch()
        self.restore()
        warm = test()
        self.assertEqual(warm.returncode, 0, warm.stderr)
        self.assertNotIn("Compiling probe", warm.stderr)
        self.assertEqual(ran.read_text(), "ok")

        self.source.write_text('#[test] fn check() { panic!("defect"); }')
        self.restore()
        broken = test()
        self.assertNotEqual(broken.returncode, 0)
        self.assertIn("check ... FAILED", broken.stdout)

        self.policy.write_text("bad")
        self.caps.touch()
        changed = self.caps.stat().st_mtime_ns
        self.restore()
        self.assertEqual(self.caps.stat().st_mtime_ns, changed)
        denied = test()
        self.assertNotEqual(denied.returncode, 0)
        self.assertIn("bad", denied.stderr)

    def test_untracked_entries_and_changed_inventory_keep_checkout_time(self):
        self.restore()
        extra = self.caps / "extra.json"
        extra.write_text("unknown")
        added = self.caps.stat().st_mtime_ns
        self.restore()
        self.assertEqual(self.caps.stat().st_mtime_ns, added)
        self.restore("src-tauri/capabilities/extra.json")
        extra.unlink()
        removed = self.caps.stat().st_mtime_ns
        self.restore()
        self.assertEqual(self.caps.stat().st_mtime_ns, removed)
        self.policy.chmod(0o700)
        self.caps.touch()
        mode_change = self.caps.stat().st_mtime_ns
        self.restore()
        self.assertEqual(self.caps.stat().st_mtime_ns, mode_change)
        self.policy.unlink()
        self.policy.symlink_to(self.source)
        linked = self.caps.stat().st_mtime_ns
        self.restore()
        self.assertEqual(self.caps.stat().st_mtime_ns, linked)


if __name__ == "__main__":
    unittest.main()
