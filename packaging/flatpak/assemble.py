"""Validate both same-revision native artifacts before creating a release draft."""
import base64
import configparser
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import tarfile

import gi
gi.require_version("Flatpak", "1.0")
from gi.repository import Flatpak, Gio

APP = "org.nextks.notes"
ARCHES = ("x86_64", "aarch64")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_text())


def inspect(source, arch, revision, version):
    asset = f"{APP}-{version}-{arch}.flatpak"
    sources = f"{APP}.Sources-{version}-{arch}.flatpak"
    names = {asset, sources, "SHA256SUMS", f"{APP}.flatpak-release.json",
             f"{APP}.flatpak-metadata.ini", f"{APP}.build-info.json",
             f"{APP}.build-manifest.json", f"{APP}.validation.tar.gz"}
    require({p.name for p in source.iterdir()} == names, "Unexpected native artifact set")
    require(all(p.is_file() and not p.is_symlink() and p.stat().st_size for p in source.iterdir()),
            "Unsafe artifact path")
    checks = {f"{sha(source / f)}  {f}" for f in names if f != "SHA256SUMS"}
    require(set((source / "SHA256SUMS").read_text().splitlines()) == checks, "Checksum mismatch")
    plan = read(source / f"{APP}.flatpak-release.json")
    require(plan["appId"] == APP and plan["schemaVersion"] == 2 and plan["version"] == version
            and plan["revision"] == revision and set(plan["bundles"]) == {arch}, "Release identity mismatch")
    item = plan["bundles"][arch]
    runtime = f"org.kde.Platform/{arch}/6.11"
    for name, ref in ((asset, f"app/{APP}/{arch}/stable"), (sources, f"runtime/{APP}.Sources/{arch}/stable")):
        bundle = Flatpak.BundleRef.new(Gio.File.new_for_path(str((source / name).resolve())))
        require(bundle.format_ref() == ref and not bundle.get_origin() and not bundle.get_runtime_repo_url(),
                "Bundle identity or origin mismatch")
        if name == sources:
            continue
        meta = bytes(bundle.get_metadata().get_data())
        cfg = configparser.ConfigParser(interpolation=None)
        cfg.read_string(meta.decode())
        require(item["asset"] == asset and item["ref"] == ref and item["commit"] == bundle.get_commit()
                and item["size"] == (source / asset).stat().st_size and item["sha256"] == sha(source / asset)
                and 0 < item["installedSize"] == bundle.get_installed_size() <= 2**31
                and item["runtime"] == {"ref": "runtime/" + runtime} and item["requiredExtensions"] == []
                and cfg["Application"]["runtime"] == runtime and cfg["Application"]["name"] == APP
                and meta == base64.b64decode(item["metadata"], validate=True)
                and meta == (source / f"{APP}.flatpak-metadata.ini").read_bytes()
                and hashlib.sha256(meta).hexdigest() == item["metadataSha256"], "Bundle plan mismatch")
    manifest = read(Path("packaging/flatpak") / f"{APP}.json")
    manifest["modules"][-1]["sources"] = [{"type": "git", "url": "https://github.com/NextKde/NkNotes.git",
                                          "commit": revision}]
    require(read(source / f"{APP}.build-manifest.json") == manifest, "Unexpected source or permissions")
    info = read(source / f"{APP}.build-info.json")
    require(info["revision"] == revision, "Wrong source revision")
    for key, ident in (("Platform", "org.kde.Platform"), ("Sdk", "org.kde.Sdk"),
                       ("WebEngine", "io.qt.qtwebengine.BaseApp")):
        require(info[key]["ref"] == f"{ident}/{arch}/6.11" and re.fullmatch("[a-f0-9]{64}", info[key]["commit"]),
                "Unexpected dependency")
    with tarfile.open(source / f"{APP}.validation.tar.gz") as archive:
        member = archive.getmember("evidence/acceptance.txt")
        require(member.isfile() and 0 < member.size <= 2048 and archive.extractfile(member).read().startswith(b"PASS:"),
                "Missing installed application acceptance")
    return item, names


def main(directory, output, revision):
    require(re.fullmatch("[a-f0-9]{40}", revision), "Invalid commit")
    version = Path("VERSION").read_text().strip()
    require(re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version), "Invalid version")
    output.mkdir(parents=True, exist_ok=False)
    plan = {"schemaVersion": 2, "appId": APP, "version": version, "revision": revision, "bundles": {}}
    for arch in ARCHES:
        source = directory / f"nextnotes-flatpak-{arch}"
        item, names = inspect(source, arch, revision, version)
        plan["bundles"][arch] = item
        for name in sorted(names - {"SHA256SUMS", f"{APP}.flatpak-release.json"}):
            target = output / name
            if target.exists():
                if name == f"{APP}.build-manifest.json":
                    require(sha(source / name) == sha(target), "Manifest mismatch")
                    continue
                target = output / name.replace(APP + ".", APP + "." + arch + ".", 1)
            require(not target.exists(), "Asset collision")
            shutil.copyfile(source / name, target)
    (output / f"{APP}.flatpak-release.json").write_text(json.dumps(plan, indent=2) + "\n")
    sums = "".join(f"{sha(p)}  {p.name}\n" for p in sorted(output.iterdir()))
    (output / "SHA256SUMS").write_text(sums)
    print(version, revision, "validated both native plans and offline lifecycle evidence")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
