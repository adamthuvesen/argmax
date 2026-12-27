"""Keep Cargo's original source timestamps only for identical cached inputs."""

import hashlib
import json
import os
from pathlib import Path
import stat
import sys


def refresh(paths, manifest):
    previous = json.loads(manifest.read_bytes()) if manifest.exists() else {}
    paths = list(paths)
    # A new or removed file can change module discovery.
    if set(paths) != previous.keys():
        previous = {}
    current = {}
    restored = 0
    for name in paths:
        path = Path(name)
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode):
            continue
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        modified = info.st_mtime_ns
        saved = previous.get(name)
        if saved and saved[:2] == [digest, info.st_mode] and saved[2] < modified:
            modified = saved[2]
            os.utime(path, ns=(info.st_atime_ns, modified), follow_symlinks=False)
            restored += 1
        current[name] = [digest, info.st_mode, modified]

    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps(current))
    print(f"Cargo inputs: {restored} unchanged timestamps restored of {len(current)} files")


if __name__ == "__main__":
    # Only the current checkout supplies paths. Never write to paths from a cache.
    tracked = sys.stdin.buffer.read().split(b"\0")
    refresh((os.fsdecode(p) for p in tracked if p), Path("src-tauri/target/ci-inputs.json"))
