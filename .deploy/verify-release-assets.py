#!/usr/bin/env python3
import hashlib
import json
import os
import sys
import tarfile
import zipfile


def fail(message):
    raise SystemExit(f"Ошибка: {message}")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_file(path):
    with open(path, "rb") as handle:
        return handle.read()


def verify_file(root, relative, data, label):
    path = os.path.join(root, relative)
    if not os.path.isfile(path):
        fail(f"в дереве тега нет файла {relative} ({label})")
    expected = read_file(path)
    if digest(data) != digest(expected):
        fail(
            f"содержимое {label} не совпадает с деревом тега: {digest(data)} != {digest(expected)}"
        )
    return digest(data)


def main():
    if len(sys.argv) != 4:
        raise SystemExit("Использование: verify-release-assets.py ROOT ASSETS_DIR TAG")
    root, assets, tag = sys.argv[1:4]
    with open(os.path.join(root, "package.json"), encoding="utf-8") as handle:
        package = json.load(handle)
    if tag != f"v{package['version']}":
        fail(f"тег {tag} не совпадает с версией пакета {package['version']}")

    tgz = os.path.join(assets, f"{package['name']}-{package['version']}.tgz")
    if not os.path.isfile(tgz):
        fail(f"нет архива пакета {os.path.basename(tgz)}")

    sidecar_root = os.path.join(root, "dist", "sidecar")
    expected_sidecars = set()
    if os.path.isdir(sidecar_root):
        for directory, _, files in os.walk(sidecar_root):
            for filename in files:
                expected_sidecars.add(
                    os.path.relpath(os.path.join(directory, filename), root).replace(
                        os.sep, "/"
                    )
                )
    found_sidecars = set()
    with tarfile.open(tgz, "r:gz") as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            relative = (
                member.name[len("package/") :]
                if member.name.startswith("package/")
                else member.name
            )
            data = archive.extractfile(member).read()
            sha = verify_file(root, relative, data, f"пакет {relative}")
            if relative.startswith("dist/sidecar/"):
                found_sidecars.add(relative)
                print(f"sidecar {relative} sha256={sha}")
    missing_sidecars = sorted(expected_sidecars - found_sidecars)
    if missing_sidecars:
        fail("в архиве пакета нет sidecar: " + ", ".join(missing_sidecars))

    plugins_root = os.path.join(root, "plugins")
    if os.path.isdir(plugins_root):
        for name in sorted(os.listdir(plugins_root)):
            directory = os.path.join(plugins_root, name)
            if not os.path.isfile(os.path.join(directory, "plugin.toml")):
                continue
            zip_path = os.path.join(assets, f"{name}-opencode-plugin-{tag}.zip")
            if not os.path.isfile(zip_path):
                fail(f"нет архива плагина {os.path.basename(zip_path)}")
            expected = {}
            for current, _, files in os.walk(directory):
                for filename in files:
                    path = os.path.join(current, filename)
                    relative = os.path.relpath(path, plugins_root).replace(os.sep, "/")
                    expected[relative] = read_file(path)
            with zipfile.ZipFile(zip_path) as archive:
                names = sorted(
                    entry for entry in archive.namelist() if not entry.endswith("/")
                )
                if set(names) != set(expected):
                    fail(
                        f"состав {os.path.basename(zip_path)} не совпадает с деревом тега"
                    )
                for relative in names:
                    if archive.read(relative) != expected[relative]:
                        fail(
                            f"содержимое {relative} в {os.path.basename(zip_path)} не совпадает с деревом тега"
                        )
    print(f"Проверка релиза пройдена: {tag}")


if __name__ == "__main__":
    main()
