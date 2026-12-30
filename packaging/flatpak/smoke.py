#!/usr/bin/env python3
"""Disposable CI VM only: exercise the installed app without personal data."""
from pathlib import Path
import sqlite3
import json
import struct
import subprocess
import time

app = "org.nextks.notes"
profile = Path.home() / ".var/app" / app
evidence = Path("tmp/evidence")
evidence.mkdir(parents=True, exist_ok=True)


def check_install():
    arch = subprocess.check_output(["flatpak", "--default-arch"], text=True).strip()
    plan = json.loads((Path("dist") / f"{app}.flatpak-release.json").read_text())
    def info(field):
        return subprocess.check_output(["flatpak", "--user", "info", "--show-" + field, app], text=True).strip()
    assert info("commit") == plan["bundles"][arch]["commit"]
    files = Path(info("location")) / "files"
    assert (files / "share/applications" / f"{app}.desktop").is_file()
    with (files / "bin/nextnotes").open("rb") as binary:
        header = binary.read(20)
    assert header[:6] == b"\x7fELF\x02\x01"
    assert struct.unpack_from("<H", header, 18)[0] == {"x86_64": 62, "aarch64": 183}[arch]
    print("Native ELF, desktop file and installed commit verified:", arch)


check_install()

# Import must not depend on the desktop portal being available: the bundle
# declares read-only home access, so a plain Markdown file under $HOME is
# visible to the sandbox. This is the regression that made import fail when
# the portal file chooser fell back to an in-sandbox dialog.
probe = Path.home() / "nextnotes-import-probe.md"
probe.write_text("# nextnotes import probe\n")
try:
    readable = subprocess.run(
        ["flatpak", "run", "--command=sh", app, "-c",
         f'test -r "$HOME/{probe.name}"'],
        capture_output=True, text=True)
    if readable.returncode != 0:
        raise RuntimeError("Sandbox cannot read a Markdown file under $HOME")
finally:
    probe.unlink(missing_ok=True)


def wait_for(probe, description, seconds=45):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        result = probe()
        if result:
            return result
        time.sleep(0.5)
    raise RuntimeError("Timed out: " + description)


def database():
    return next(profile.glob("data/**/Library/notes.sqlite3"), None)


def note_count():
    db = database()
    if not db:
        return 0
    with sqlite3.connect(f"file:{db}?mode=ro", uri=True) as connection:
        return connection.execute("SELECT count(*) FROM notes WHERE deleted='' ").fetchone()[0]


def launch(label, create=False):
    with (evidence / f"{label}.log").open("w") as log:
        process = subprocess.Popen([
            "flatpak", "run", "--unshare=network", "--socket=x11", "--nosocket=wayland",
            "--env=QT_QPA_PLATFORM=xcb", "--env=QT_QUICK_BACKEND=software",
            "--env=QTWEBENGINE_CHROMIUM_FLAGS=--disable-gpu --disable-dev-shm-usage",
            app], stdout=log, stderr=subprocess.STDOUT)
        try:
            wait_for(database, "private library initialization")
            def window():
                found = subprocess.run(["xdotool", "search", "--onlyvisible", "--name", "笔记"],
                                       capture_output=True, text=True)
                return found.stdout.splitlines()[0] if found.returncode == 0 and found.stdout else None
            window_id = wait_for(window, "application window")
            if create:
                before = note_count()
                subprocess.run(["xdotool", "windowfocus", "--sync", window_id], check=True)
                # A visible window is not yet ready for commands: on restart
                # the controller restores the previous document asynchronously.
                # Retry only while no note has been committed, with time for
                # each command to complete before sending another one.
                def create_note():
                    if note_count() > before:
                        return True
                    subprocess.run(["xdotool", "key", "--clearmodifiers", "ctrl+n"], check=True)
                    time.sleep(2)
                    return note_count() > before
                wait_for(create_note, "create and persist a note")
            time.sleep(8)
            if process.poll() is not None:
                raise RuntimeError("Application exited during offline launch")
        finally:
            # Keep the actual failure screen as well as successful launches.
            subprocess.run(["import", "-window", "root", str(evidence / f"{label}.png")], check=False)
            subprocess.run(["flatpak", "kill", app], check=False)
            process.wait(timeout=15)
    text = (evidence / f"{label}.log").read_text()
    for forbidden in ("failed to load component", "is not installed", "Cannot load library", "ReferenceError:", "TypeError:"):
        if forbidden in text:
            raise RuntimeError(f"Runtime failure in {label}: {forbidden}")


launch("first-offline-launch", create=True)
count = note_count()
bundle = next(Path("dist").glob("org.nextks.notes-*.flatpak"))
subprocess.run(["flatpak", "uninstall", "--user", "--noninteractive", "--assumeyes", app], check=True)
assert database() and note_count() == count
subprocess.run(["flatpak", "install", "--user", "--noninteractive", "--assumeyes", "--no-deps", str(bundle)], check=True)
check_install()
launch("reinstall-offline-launch", create=True)
assert note_count() == count + 1
count = note_count()
subprocess.run(["flatpak", "uninstall", "--user", "--noninteractive", "--assumeyes", app], check=True)
assert database() and note_count() == count
subprocess.run(["flatpak", "info", "--user", "org.kde.Platform//6.11"], check=True)
(evidence / "acceptance.txt").write_text("PASS: install, offline launch, note creation, forced termination, reinstall, offline relaunch with another successful note creation, uninstall preserves notes and shared runtime.\n")
