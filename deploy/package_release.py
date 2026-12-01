"""Package code and built assets only; no runtime data, environment or secrets."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
build = root / "frontend" / "build"
if not (build / "index.html").is_file():
    raise SystemExit("Build the frontend first (cd frontend && npm run build)")
target = root / "release-package"
if target.exists():
    shutil.rmtree(target)
target.mkdir(exist_ok=True)
source = os.environ.get("GITHUB_SHA") or subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
if not re.fullmatch("[0-9a-f]{40}", source):
    raise SystemExit("Invalid source revision")
files = [(root / "backend" / name, Path("backend") / name) for name in ["server.py", "configure_admin.py"]]
files += [(p, Path("web") / p.relative_to(build)) for p in build.rglob("*") if p.is_file() and p.suffix != ".map"]
sums = []
for original, relative in sorted(files):
    dest = target / relative
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(original, dest)
    sums.append(hashlib.sha256(dest.read_bytes()).hexdigest() + "  " + relative.as_posix())
(target / "SHA256SUMS").write_text("\n".join(sums) + "\n")
(target / "SOURCE_COMMIT").write_text(source + "\n")
print(f"Packaged {len(files)} files for {source}")
