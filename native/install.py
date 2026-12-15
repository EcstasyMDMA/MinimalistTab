#!/usr/bin/env python3
"""Register the Hyprland helper for the current Firefox user on Linux."""

import json
import os
from pathlib import Path
import shutil
import tempfile
import time

HOST = "quiet_newtab_hyprland"
EXTENSION = "@quiet-newtab.ecstasy"
HOST_PATH = Path.home() / ".local/lib/quiet-newtab/hyprland_theme.py"
MANIFEST = Path.home() / ".mozilla/native-messaging-hosts" / f"{HOST}.json"


def install(path, content, mode):
    if path.is_symlink():
        raise SystemExit(f"Отказ заменять символическую ссылку: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() == content and path.stat().st_mode & 0o777 == mode:
            return
        shutil.copy2(path, path.with_name(f"{path.name}.backup{time.time_ns()}"))
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        staged = Path(file.name)
        try:
            file.write(content)
            file.close()
            staged.chmod(mode)
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)
    print(path)


if __name__ == "__main__":
    manifest = {"name": HOST, "description": "Quiet New Tab: read Hyprland appearance",
                "path": str(HOST_PATH), "type": "stdio", "allowed_extensions": [EXTENSION]}
    install(HOST_PATH, Path(__file__).with_name("hyprland_theme.py").read_bytes(), 0o755)
    install(MANIFEST, (json.dumps(manifest, indent=2) + "\n").encode(), 0o644)
