"""Prepare the embedded Android runtime. The network cache never enters the APK."""
import argparse
import hashlib
import os
import platform
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
NODE_VERSION = "24.20.0"
NDK_VERSION = "27.3.13750724"
RUNTIMES = (
    ("arm64-v8a", "arm64", "aarch64-linux-android", "aarch64-linux-android", "c11b570621a67cadc718bc42376d9482a09336159b3dc5bcb43cc9634a12a97f"),
    ("armeabi-v7a", "arm", "armv7a-linux-androideabi", "arm-linux-androideabi", "6849c963ad3d40b86aeb120045fa7b7c6a2f4ff6a8e032106247be6c2a8e67cc"),
    ("x86_64", "x64", "x86_64-linux-android", "x86_64-linux-android", "779b42587fed0820c4589e57356e3916d778304d216f9caedae9bf89b521fcc6"),
)


def digest(file):
    with file.open('rb') as stream:
        checksum = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            checksum.update(chunk)
        return checksum.hexdigest()


def checked_download(cache, filename, url, checksum):
    target = cache / filename
    if target.exists() and digest(target) == checksum:
        return target
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as pending:
        temporary = Path(pending.name)
    try:
        urllib.request.urlretrieve(url, temporary)
        if digest(temporary) != checksum:
            raise ValueError("Unexpected SHA-256 for " + filename)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return target


def copy_member(archive, name, destination):
    member = archive.getmember(name)
    if not member.isfile():
        raise ValueError("Expected regular archive member: " + name)
    with archive.extractfile(member) as source, destination.open('wb') as target:
        shutil.copyfileobj(source, target)


def main():
    args = argparse.ArgumentParser()
    args.add_argument("output", type=Path)
    args.add_argument("sdk", type=Path)
    options = args.parse_args()
    ndk = Path(os.environ.get("ANDROID_NDK_HOME", options.sdk / "ndk" / NDK_VERSION))
    if not (ndk / "source.properties").is_file():
        raise SystemExit("Install Android NDK " + NDK_VERSION + " with sdkmanager")
    host = {"Linux": "linux-x86_64", "Darwin": "darwin-x86_64", "Windows": "windows-x86_64"}[platform.system()]
    toolchain = ndk / "toolchains" / "llvm" / "prebuilt" / host
    clang = toolchain / "bin" / ("clang.exe" if platform.system() == "Windows" else "clang")
    assets = options.output / "assets" / "phone-assistant"
    libs = options.output / "jniLibs"
    cache = Path(os.environ.get("CLOUSTRA_NODE_CACHE", REPO / ".local" / "mobile-harness" / "build-input"))
    cache.mkdir(parents=True, exist_ok=True)
    assets.mkdir(parents=True, exist_ok=True)
    subprocess.run(["node", HERE / "bundle.mjs", assets], check=True)
    for abi, arch, target, triple, checksum in RUNTIMES:
        url = f"https://github.com/lakutata/libnode/releases/download/v{NODE_VERSION}/libnode_android_{arch}.tar.gz"
        archive = checked_download(cache, "node-" + arch + ".tgz", url, checksum)
        lib = libs / abi
        lib.mkdir(parents=True, exist_ok=True)
        with tarfile.open(archive) as bundle:
            copy_member(bundle, f"libnode_android_{arch}/lib/libnode.so", lib / "libnode.so")
            if arch == "arm64":
                copy_member(bundle, f"libnode_android_{arch}/LICENSE", assets / "node-licenses.txt")
        shutil.copyfile(toolchain / "sysroot/usr/lib" / triple / "libc++_shared.so", lib / "libc++_shared.so")
        subprocess.run([clang, "--target=" + target + "26", "-fPIE", "-pie", "-Wl,-z,max-page-size=16384",
                        "-Wl,-rpath,$ORIGIN", HERE / "node-main.cpp", "-L" + str(lib), "-lnode",
                        "-o", lib / "libcloustra_node.so"], check=True)
    # Keep the rest of the Workspace installable on legacy x86-only Android.
    legacy = libs / "x86"
    legacy.mkdir(parents=True, exist_ok=True)
    subprocess.run([clang, "--target=i686-linux-android26", "-shared", "-x", "c", "-",
                    "-o", legacy / "libcloustra_compat.so"], input=b"", check=True)
    license_file = checked_download(cache, "libnode-LICENSE",
        f"https://raw.githubusercontent.com/lakutata/libnode/v{NODE_VERSION}/LICENSE",
        "efe81277cf42cdb895ed0f8c228d13dbc5fed6024c70fdcd0ceaaf72fb001ea3")
    shutil.copyfile(license_file, assets / "libnode-license.txt")
    shutil.copyfile(ndk / "NOTICE.toolchain", assets / "ndk-licenses.txt")


if __name__ == "__main__":
    main()
