"""Keep Cargo's original source timestamps only for identical cached inputs."""

import hashlib
import json
import os
from pathlib import Path
import stat
import sys


CAPABILITIES = Path("src-tauri/capabilities")


def record_capabilities(current, previous, saved_dir):
    # tauri-build watches this directory recursively. Only reuse a flat directory
    # whose complete contents are tracked regular files in both snapshots.
    directory = CAPABILITIES
    if not directory.is_dir() or directory.is_symlink():
        return
    entries = {str(path) for path in directory.iterdir()}
    tracked = {name for name in current if Path(name).parent == directory}
    if not entries or entries != tracked:
        return
    info = directory.stat()
    modified = info.st_mtime_ns
    if (
        saved_dir
        and saved_dir[0] == info.st_mode
        and saved_dir[1] < modified
        and all(current[name] == previous.get(name) for name in entries)
    ):
        modified = saved_dir[1]
        os.utime(directory, ns=(info.st_atime_ns, modified), follow_symlinks=False)
        print("Cargo inputs: restored unchanged capabilities directory")
    current[str(directory)] = [info.st_mode, modified]


def refresh(paths, manifest):
    previous = json.loads(manifest.read_bytes()) if manifest.exists() else {}
    saved_dir = previous.pop(str(CAPABILITIES), None)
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

    print(f"Cargo inputs: {restored} unchanged timestamps restored of {len(current)} files")
    record_capabilities(current, previous, saved_dir)
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text(json.dumps(current))


if __name__ == "__main__":
    # Only the current checkout supplies paths. Never write to paths from a cache.
    tracked = sys.stdin.buffer.read().split(b"\0")
    refresh((os.fsdecode(p) for p in tracked if p), Path("src-tauri/target/ci-inputs.json"))
