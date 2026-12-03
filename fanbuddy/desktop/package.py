import pathlib
import shutil
import subprocess
import sys
import zipfile

repo = pathlib.Path(__file__).resolve().parents[2]
root = repo / "desktop-build"
project = root / "FanBuddy"
action, platform = sys.argv[1:]
if action == "prepare":
    with zipfile.ZipFile(repo / "source" / "fanbuddy" / ("FanBuddy-" + platform + ".zip")) as archive:
        archive.extractall(root)
    path = project / "conversations.py"
    code = path.read_text(encoding="utf-8-sig")
    marker = 'CACHE = Path(__file__).resolve().parent / "cache"'
    assert marker in code
    code = "import os\n" + code.replace(marker, 'CACHE = Path(os.environ.get("FANBUDDY_DATA_DIR", Path(__file__).resolve().parent / "cache"))')
    path.write_text(code, encoding="utf-8")
    shutil.copy2(pathlib.Path(__file__).with_name("launcher.py"), project / "launcher.py")
elif action == "build":
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--windowed",
                    "--name", "FanBuddy", "--add-data", "web:web", "launcher.py"], cwd=project, check=True)
    dist = project / "dist"
    if platform == "Windows":
        executable = dist / "FanBuddy" / "FanBuddy.exe"
        subprocess.run([str(executable), "--self-test"], check=True, timeout=30)
        shutil.make_archive(str(root / ("FanBuddy-" + platform)), "zip", dist, "FanBuddy")
    else:
        executable = dist / "FanBuddy.app" / "Contents" / "MacOS" / "FanBuddy"
        subprocess.run([str(executable), "--self-test"], check=True, timeout=30)
        subprocess.run(["ditto", "-c", "-k", "--sequesterRsrc", "--keepParent",
                        str(dist / "FanBuddy.app"), str(root / ("FanBuddy-" + platform + ".zip"))], check=True)
else:
    raise SystemExit("Unknown build action")
