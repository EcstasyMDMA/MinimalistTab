#!/usr/bin/env python3
"""Read theme settings and publish snapshots over Firefox Native Messaging (stdio)."""

import ctypes
import json
import math
import os
from pathlib import Path
import re
import selectors
import socket
import struct
import subprocess
import sys
import time

PALETTE = Path(os.environ.get("XDG_CACHE_HOME") or Path.home() / ".cache") / "dms/dms-colors.json"
RUNTIME = Path(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}") / "hypr"
OPTIONS = (
    "decoration:rounding",
    "general:border_size",
    "general:col.inactive_border",
    "general:col.active_border",
    "animations:enabled",
)
RETRY_SECONDS = 3

IN_CLOSE_WRITE = 0x00000008
IN_MOVED_FROM = 0x00000040
IN_MOVED_TO = 0x00000080
IN_DELETE = 0x00000200
IN_DELETE_SELF = 0x00000400
IN_MOVE_SELF = 0x00000800
IN_Q_OVERFLOW = 0x00004000
IN_IGNORED = 0x00008000
WATCH_MASK = IN_CLOSE_WRITE | IN_MOVED_FROM | IN_MOVED_TO | IN_DELETE | IN_DELETE_SELF | IN_MOVE_SELF
INOTIFY_HEADER = struct.Struct("=iIII")


def hyprctl(*args):
    return subprocess.run(["hyprctl", "-j", *args], check=True, capture_output=True,
                          text=True, timeout=2).stdout


def instance_socket(signature):
    if signature and re.fullmatch(r"[a-zA-Z0-9_-]+", signature):
        return RUNTIME / signature / ".socket2.sock"
    return None


def find_instance():
    inherited = os.environ.get("HYPRLAND_INSTANCE_SIGNATURE")
    path = instance_socket(inherited)
    if path and path.is_socket():
        return inherited

    instances = json.loads(hyprctl("instances"))
    display = os.environ.get("WAYLAND_DISPLAY")
    matches = [item for item in instances if item.get("wl_socket") == display]
    if len(matches) == 1:
        return matches[0]["instance"]
    return instances[0]["instance"] if len(instances) == 1 else None


def connect_hyprland():
    # An inherited instance can outlive its socket during a compositor restart.
    try:
        signature = find_instance()
        path = instance_socket(signature)
        if path:
            connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                connection.settimeout(1)
                connection.connect(str(path))
                connection.setblocking(False)
                return signature, connection
            except OSError:
                connection.close()
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None, None


def read_batch(signature):
    queries = "; ".join([*(f"getoption {name}" for name in OPTIONS), "animations"])
    result = hyprctl("-i", signature, "--batch", queries)
    decoder = json.JSONDecoder()
    for _ in range(len(OPTIONS) + 1):
        result = result.lstrip()
        value, consumed = decoder.raw_decode(result)
        yield value
        result = result[consumed:]


def border_color(option):
    # Hyprland reports gradients as ARGB stops followed by the angle. CSS uses RGBA.
    match = re.match(r"^([0-9a-fA-F]{8})(?:\s|$)", option.get("gradient", ""))
    if match:
        argb = match[1].lower()
        return "#" + argb[2:] + ("" if argb.startswith("ff") else argb[:2])
    return None


def animation(nodes, curves, names, globally_enabled):
    effective = next((nodes[name] for name in names if nodes.get(name, {}).get("overridden")), {})
    speed = effective.get("speed", 0)
    duration = 100 * speed if isinstance(speed, (int, float)) and math.isfinite(speed) else 0
    if not globally_enabled or not effective.get("enabled"):
        duration = 0
    curve = curves.get(effective.get("bezier"))
    points = [curve[key] for key in ("X0", "Y0", "X1", "Y1")] if curve else None
    if points and not all(isinstance(point, (int, float)) and math.isfinite(point) for point in points):
        points = None
    return duration, points


def compositor_theme(signature):
    try:
        radius, width, inactive, active, enabled, settings = read_batch(signature)
        nodes = {item["name"]: item for item in settings[0]}
        curves = {item["name"]: item for item in settings[1]}
        move_ms, move_curve = animation(nodes, curves, ("windowsMove", "windows", "global"), enabled["bool"])
        fade_ms, fade_curve = animation(nodes, curves, ("fade", "global"), enabled["bool"])
        values = {
            "radius": radius["int"], "borderWidth": width["int"],
            "borderColor": border_color(inactive), "activeBorder": border_color(active),
            "moveMs": move_ms, "moveCurve": move_curve, "fadeMs": fade_ms, "fadeCurve": fade_curve,
        }
        return {key: value for key, value in values.items() if value is not None}
    except (OSError, ValueError, TypeError, KeyError, IndexError, subprocess.SubprocessError):
        return {}


def palette_theme():
    try:
        with PALETTE.open(encoding="utf-8") as file:
            data = json.loads(file.read(1024 * 1024))
        colors = data["colors"][data["mode"]]
        mapping = {"background": "background", "surface": "surface_container",
                   "text": "on_surface", "accent": "primary"}
        theme = {key: colors[source] for key, source in mapping.items()}
        if all(isinstance(color, str) and re.fullmatch(r"#[\da-fA-F]{6}", color) for color in theme.values()):
            return theme
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return {}


def watch_palette():
    libc = ctypes.CDLL(None, use_errno=True)
    fd = libc.inotify_init1(os.O_CLOEXEC | os.O_NONBLOCK)
    if fd < 0:
        return None
    if libc.inotify_add_watch(fd, os.fsencode(PALETTE.parent), WATCH_MASK) < 0:
        os.close(fd)
        return None
    return fd


def palette_events(fd):
    try:
        batch = os.read(fd, 64 * 1024)
    except BlockingIOError:
        return False, False
    changed = disappeared = False
    offset = 0
    while offset < len(batch):
        _, mask, _, name_length = INOTIFY_HEADER.unpack_from(batch, offset)
        start = offset + INOTIFY_HEADER.size
        offset = start + name_length
        name = batch[start:offset].rstrip(b"\0")
        changed |= name == os.fsencode(PALETTE.name) or bool(mask & IN_Q_OVERFLOW)
        disappeared |= bool(mask & (IN_DELETE_SELF | IN_MOVE_SELF | IN_IGNORED))
    return changed, disappeared


def send(message):
    data = json.dumps(message, allow_nan=False).encode("utf-8")
    packet = memoryview(struct.pack("=I", len(data)) + data)
    while packet:
        packet = packet[os.write(sys.stdout.fileno(), packet):]


def monitor():
    with selectors.DefaultSelector() as events:
        events.register(sys.stdin, selectors.EVENT_READ, "firefox")
        connection = watch = None
        get_palette = get_compositor = True
        compositor = palette = {}
        pending = b""
        previous = None
        retry_at = 0
        while True:
            now = time.monotonic()
            if now >= retry_at and (connection is None or watch is None or not compositor):
                retry_at = now + RETRY_SECONDS
                if connection is None:
                    signature, connection = connect_hyprland()
                    if connection is not None:
                        events.register(connection, selectors.EVENT_READ, "hyprland")
                if connection is not None and not compositor:
                    get_compositor = True
                if watch is None:
                    watch = watch_palette()
                    if watch is not None:
                        events.register(watch, selectors.EVENT_READ, "palette")
                    get_palette = True
            if get_compositor:
                compositor = compositor_theme(signature) if connection is not None else {}
                get_compositor = False
            if get_palette:
                palette = palette_theme()
                get_palette = False

            status = "ready" if compositor and palette else "partial" if compositor or palette else "waiting"
            message = {"status": status, "theme": {**compositor, **palette}}
            if message != previous:
                send(message)
                previous = message

            retry = connection is None or watch is None or not compositor
            timeout = max(0, retry_at - time.monotonic()) if retry else None
            for source, _ in events.select(timeout):
                if source.data == "firefox" and not os.read(source.fd, 4096):
                    return
                if source.data == "palette":
                    changed, disappeared = palette_events(watch)
                    get_palette |= changed or disappeared
                    if disappeared:
                        events.unregister(watch)
                        os.close(watch)
                        watch = None
                if source.data == "hyprland":
                    try:
                        data = connection.recv(65536)
                    except BlockingIOError:
                        continue
                    except OSError:
                        data = b""
                    if not data:
                        events.unregister(connection)
                        connection.close()
                        connection = None
                        pending = b""
                        get_compositor = True
                    else:
                        *lines, pending = (pending + data).split(b"\n")
                        get_compositor |= any(line.partition(b">>")[0] == b"configreloaded" for line in lines)


if __name__ == "__main__":
    try:
        monitor()
    except BrokenPipeError:
        pass
