#!/usr/bin/env python3
"""Run only in the disposable CI VM, on a private Xvfb display and session bus."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import time

from PIL import Image

APP = "org.nextks.notes"
out = Path("tmp/controls").resolve()
out.mkdir(parents=True)
config = out / "config"
(config / "kos").mkdir(parents=True)
(config / "kwinrc").write_text("[org.kde.kdecoration2]\nlibrary=org.kde.breeze\n[Plugins]\nkos_bridgeEnabled=true\n")
(config / "kos/window-appearance.json").write_text('{"version":2,"enabled":true}')
plugins = out / "plugins/kwin/effects/plugins"
plugins.mkdir(parents=True)
shutil.copy2(Path("tmp/bridge/kos_bridge.so"), plugins)
sock = f"wayland-controls-{os.getpid()}"
qdbus = shutil.which("qdbus6") or shutil.which("qdbus-qt6") or "/usr/lib/qt6/bin/qdbus"
env = dict(os.environ, XDG_CONFIG_HOME=str(config), QT_PLUGIN_PATH=str(out / "plugins"),
           LIBGL_ALWAYS_SOFTWARE="1", KWIN_COMPOSE="O2", XDG_MENU_PREFIX="plasma-",
           XDG_CONFIG_DIRS=str(Path("tmp/menu/etc/xdg").resolve()) + ":/etc/xdg",
           XDG_CURRENT_DESKTOP="KDE", QT_LOGGING_RULES="kwin_core.debug=true;KWIN_UTILS.debug=true")


def check_pixels(capture, painted):
    with Image.open(capture) as image:
        screen = image.convert("RGB")
    if sum(screen.convert("L").histogram()[20:]) < 60000:
        raise RuntimeError("No visible application content in the composited screen")
    active = [w for w in painted if w.get("active")]
    if len(active) != 1:
        raise RuntimeError("The active window and its control slot are required")
    # Reference colors from the pinned bridge's renderCooperativeLight().
    palette = ((255, 95, 87), (254, 188, 46), (40, 200, 64))
    dots = [rect for rect in active[0]["buttons"] if min(rect[2:]) > 0]
    if not dots:
        raise RuntimeError("Missing active control geometry")
    for x, y, width, height in dots:
        area = screen.crop((round(x), round(y), round(x + width), round(y + height)))
        colors = area.getdata()
        if not any(sum(max(abs(c - v) for c, v in zip(pixel, color)) < 22
                       for pixel in colors) > width * height * .12 for color in palette):
            raise RuntimeError(f"No visible control at {x},{y}")
    print("Verified compositor pixels of all active control slots", len(dots))


def check_window(scenario):
    args = ["flatpak", "run", "--unshare=network", "--env=QT_QPA_PLATFORM=wayland",
            "--env=LIBGL_ALWAYS_SOFTWARE=1", "--env=QSG_RHI_BACKEND=opengl",
            # Mesa llvmpipe only. Avoid probing a hardware Vulkan ICD on this
            # disposable VM with a virtual memory device and no physical GPU.
            "--env=QSG_INFO=1", "--env=VK_DRIVER_FILES=/dev/null",
            "--env=QTWEBENGINE_CHROMIUM_FLAGS=--disable-gpu --disable-dev-shm-usage",
            APP]
    proc = subprocess.Popen(args, env=dict(os.environ, WAYLAND_DISPLAY=sock))
    try:
        end = time.monotonic() + 50
        while time.monotonic() < end:
            if proc.poll() is not None:
                raise RuntimeError(f"Window exited before takeover: {proc.returncode}")
            query = subprocess.run([qdbus, "org.kde.KWin", "/Effects", "org.kde.kwin.Effects.debug",
                                    "kos_bridge", "window-controls"], text=True, capture_output=True, timeout=5)
            if query.returncode == 0 and query.stdout.strip().startswith("{"):
                windows = json.loads(query.stdout)["windows"]
                painted = [w for w in windows if w.get("painted") and w.get("cooperative")
                           and not w.get("background") and not w.get("sampling")]
                if len(painted) >= 1:
                    print("Confirmed KWin cooperative rendering", scenario, [w["localRect"] for w in painted])
                    time.sleep(1.7)
                    stable = subprocess.check_output([qdbus, "org.kde.KWin", "/Effects",
                                                      "org.kde.kwin.Effects.debug", "kos_bridge",
                                                      "window-controls"], timeout=5)
                    painted = [w for w in json.loads(stable)["windows"] if w.get("painted")
                               and w.get("cooperative") and not w.get("background") and not w.get("sampling")]
                    capture = out / f"{scenario}-kwin.png"
                    capture_env = dict(os.environ, WAYLAND_DISPLAY=sock, XDG_SESSION_TYPE="wayland",
                                       XDG_CURRENT_DESKTOP="KDE", QT_QPA_PLATFORM="wayland")
                    subprocess.run(["spectacle", "-b", "-n", "-f", "-o", str(capture)],
                                   env=capture_env, check=True, timeout=20)
                    if not capture.is_file() or capture.stat().st_size < 9000:
                        raise RuntimeError("Missing composited screen")
                    check_pixels(capture, painted)
                    break
            time.sleep(.15)
        else:
            raise RuntimeError("No painted cooperative controls reported by KWin")
        if proc.poll() is not None:
            raise RuntimeError("Notes exited during KWin acceptance")
    finally:
        if proc.poll() is None:
            subprocess.run(["flatpak", "kill", APP], check=False, timeout=15)
            proc.wait(timeout=20)


subprocess.run(["kbuildsycoca6", "--noincremental"], env=env, check=True, timeout=30)
kwin = subprocess.Popen(["kwin_wayland", "--virtual", "--socket", sock,
                         "--width", "1520", "--height", "1040", "--no-lockscreen",
                         "--no-global-shortcuts", "--no-kactivities"], env=env)
try:
    for _ in range(150):
        if kwin.poll() is not None:
            raise RuntimeError("Nested KWin exited")
        if (Path(os.environ["XDG_RUNTIME_DIR"]) / sock).is_socket():
            break
        time.sleep(.2)
    else:
        raise RuntimeError("No nested Wayland socket")
    time.sleep(2)
    check_window("notes")
finally:
    if kwin.poll() is None:
        kwin.terminate()
        kwin.wait(timeout=15)
