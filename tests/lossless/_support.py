"""Shared fixtures for the server-side lossless tests (run with the server's Python, .venv/bin/python).

Nothing here writes under the repository's assets/: tests that need missing or broken files build a
scratch tree of symlinks to the real files and only ever unlink or add entries in that tree.
"""
from __future__ import annotations

import base64
import errno
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

# The pinned pre-feature commit: the tree the lossless work started from. Its server/ is run as the
# older server (its /api/health has no losslessAssets field) and is the independent reference that
# "assetMode omitted" output must reproduce exactly. LOSSLESS_BASELINE_REF may name the same object
# another way (the full id below, or a tag on it), never HEAD or another commit that already has the
# feature: the older-server check would then fail by design, and the render comparison would compare
# the tree with itself. If Lo-Fi output is later meant to change, give that comparison its own pinned
# reference and keep this one pre-feature.
#
# Needs from Git (the repository's object store, or GIT_DIR): this commit and its server/ tree and
# blobs, for git archive. A clone that lacks the commit (a shallow clone cut above it, or a fork
# without it) skips the baseline tests with "baseline ... not in this clone"; they never pass
# silently. tracked_lossless_paths reads the index, so the lossless masters must be tracked (or
# staged) there.
BASELINE_REF = os.environ.get("LOSSLESS_BASELINE_REF", "a6c5dd4b623c2fb4e5e26de8ef54c14bb9c12932")
PROBE = Path(__file__).resolve().parent / "_render_probe.py"


def git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=REPO, check=True, capture_output=True, text=True).stdout


def tracked_lossless_paths() -> set[str]:
    """The tracked lossless masters, relative to assets/."""
    out = git("ls-files", "-z", "--", "assets/lossless *")
    return {p[len("assets/"):] for p in out.split("\0") if p}


def baseline_available() -> bool:
    try:
        git("rev-parse", "--verify", f"{BASELINE_REF}^{{commit}}")
        return True
    except subprocess.CalledProcessError:
        return False


def symlink_or_skip(link: Path, target: Path, **kwargs) -> None:
    """link.symlink_to(target), or a skip of the calling test (or class) where this account may not
    create symlinks: Windows without Developer Mode or the symlink privilege, or a file system that
    refuses them. Any other failure is raised."""
    try:
        link.symlink_to(target, **kwargs)
    except OSError as err:
        if getattr(err, "winerror", None) != 1314 and err.errno not in (errno.EPERM, errno.ENOTSUP, errno.EOPNOTSUPP):
            raise
        raise unittest.SkipTest(f"this account cannot create symlinks: {err}") from err


def _artwork_data_url() -> str:
    from PIL import Image

    img = Image.new("RGB", (64, 48))
    px = img.load()
    for x in range(64):
        for y in range(48):
            px[x, y] = (x * 4, y * 5, (x + y) * 2)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def fixture_models() -> list[dict]:
    """Cards that between them load every kind of eligible asset: frames (Pendulum, Spell/Trap, Token,
    Skill), a Link with two arrows and a Rating of 3 (donor frame), attributes, Level, Rank and Dark
    Synchro stars and Spell/Trap icons."""
    art = _artwork_data_url()
    return [
        dict(name="Effect Monster", frameType="effect", cardCategory="monster", attribute="DARK",
             attributeLabel="DARK", level=4, typeLine="[Spellcaster/Effect]", desc="Some effect text. " * 6,
             atk=1800, **{"def": 1000}, passcode="12345678", setCode="LOB-EN001", edition="1st Edition",
             artworkUrl=art),
        dict(name="Xyz Monster", frameType="xyz", cardCategory="monster", attribute="LIGHT", level=4,
             levelStyle="rank", typeLine="[Warrior/Xyz/Effect]", desc="2 Level 4 monsters", atk=2500, **{"def": 2000}),
        dict(name="Dark Synchro", frameType="dark-synchro", cardCategory="monster", attribute="DARK", level=3,
             levelSide="left", typeLine="[Dragon/Dark Synchro]", desc="Text", atk=2000, **{"def": 1000}),
        dict(name="Link Monster", frameType="link", cardCategory="monster", attribute="EARTH",
             linkArrows=["BL", "BR"], linkRating=3, typeLine="[Cyberse/Link/Effect]", desc="2 Effect Monsters",
             atk=2300, setCode="ETCO-EN046", edition="1st Edition", artworkUrl=art),
        dict(name="Pendulum Monster", frameType="pendulum-effect", cardCategory="monster", attribute="WIND",
             level=5, isPendulum=True, pendScale=4, pendDesc="Pendulum effect text.",
             typeLine="[Dragon/Pendulum/Effect]", desc="Monster effect text.", atk=2500, **{"def": 2000},
             edition="1st Edition", artworkUrl=art),
        dict(name="Quick Spell", frameType="spell", cardCategory="spell", attribute="SPELL",
             typeLine="[Spell Card]", spellTrapIcon="quick-play", desc="Spell text."),
        dict(name="Counter Trap", frameType="trap", cardCategory="trap", attribute="TRAP",
             typeLine="[Trap Card]", spellTrapIcon="counter", desc="Trap text."),
        dict(name="Divine", frameType="ra", cardCategory="monster", attribute="DIVINE", level=10,
             typeLine="[Divine-Beast/Effect]", desc="?", atk="?", **{"def": "?"}),
        dict(name="Token", frameType="token", cardCategory="monster", attribute="FIRE", level=1,
             typeLine="[Fiend/Token]", desc="", atk=0, **{"def": 0}),
        dict(name="Skill", frameType="skill", cardCategory="skill", typeLine="[Skill]", desc="Skill text."),
    ]


WATERMARK = {"mode": "bottom", "text": "PROXY", "effectLogo": True}


def pdf_payloads(models: list[dict]) -> list[dict]:
    """PDF requests covering every back source: Original YGO (has a master), a shared back, a custom back
    and none, with bleed, cut border and both mark kinds."""
    items = [{"qty": 2 if i == 0 else 1, "model": m} for i, m in enumerate(models)]
    base = dict(format="a4", scale=100, gap=1, cropMarks=True, bleed=True, watermark=WATERMARK)
    custom = _artwork_data_url()
    return [
        {"items": items, "options": dict(base, backMode="og")},
        {"items": items, "options": dict(base, backMode="tcg", cutBorder=0.5, registrationMarks=True)},
        {"items": items[:3], "options": dict(base, backMode="custom", customBackDataUrl=custom, bleed=False)},
        {"items": items[:2], "options": dict(base, backMode="none", format="letter")},
    ]


def run_probe(app_root: Path, jobs: dict) -> dict:
    """Runs _render_probe.py against the server package under app_root in a fresh interpreter."""
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp, "in.json"), Path(tmp, "out.json")
        src.write_text(json.dumps(jobs))
        subprocess.run([sys.executable, str(PROBE), str(app_root), str(src), str(dst)], check=True)
        return json.loads(dst.read_text())


def extract_baseline(dest: Path) -> Path:
    """The pinned pre-feature server/ (BASELINE_REF, see above) under dest, with dest/assets pointing
    at the real assets (read only). Callers check baseline_available() first and skip without it."""
    dest.mkdir(parents=True, exist_ok=True)
    archive = subprocess.run(["git", "archive", BASELINE_REF, "server"], cwd=REPO, check=True, capture_output=True).stdout
    subprocess.run(["tar", "-x", "-C", str(dest)], input=archive, check=True)
    symlink_or_skip(dest / "assets", REPO / "assets", target_is_directory=True)
    return dest


def scratch_app(dest: Path) -> Path:
    """A disposable app root: a copy of the working tree's server/ and an assets/ tree of real
    directories holding one symlink per tracked or present asset file. Removing or replacing an
    entry there never changes the repository's files."""
    dest.mkdir(parents=True, exist_ok=True)
    shutil.copytree(REPO / "server", dest / "server", ignore=shutil.ignore_patterns("__pycache__"))
    src_root = REPO / "assets"
    for dirpath, _dirnames, filenames in os.walk(src_root):
        rel_dir = Path(dirpath).relative_to(src_root)
        (dest / "assets" / rel_dir).mkdir(parents=True, exist_ok=True)
        for name in filenames:
            symlink_or_skip(dest / "assets" / rel_dir / name, Path(dirpath) / name)
    return dest


def replace_entry(path: Path, data: bytes) -> None:
    """Puts data at a scratch tree entry, unlinking the symlink first so the real file is untouched."""
    if path.is_symlink() or path.exists():
        path.unlink()
    assert not path.is_symlink()
    path.write_bytes(data)


def restore_entry(scratch_assets: Path, rel: str) -> None:
    """Puts the symlink for rel back in a scratch tree."""
    path = scratch_assets / rel
    if path.is_symlink() or path.exists():
        path.unlink()
    path.symlink_to(REPO / "assets" / rel)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Server:
    """uvicorn serving server.main:app from app_root on a free local port (never Chris's 8000)."""

    def __init__(self, app_root: Path):
        self.port = free_port()
        self.base = f"http://127.0.0.1:{self.port}"
        self.proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "server.main:app", "--host", "127.0.0.1", "--port", str(self.port),
             "--log-level", "warning"],
            cwd=app_root,
            env={**os.environ, "PYTHONPATH": str(app_root), "PYTHONDONTWRITEBYTECODE": "1"},
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                self.get("/api/health")
                return
            except (urllib.error.URLError, ConnectionError):
                if self.proc.poll() is not None:
                    raise RuntimeError("server exited during startup")
                time.sleep(0.2)
        self.stop()
        raise RuntimeError("server did not start")

    def get(self, path: str) -> dict:
        with urllib.request.urlopen(self.base + path, timeout=10) as resp:
            return json.loads(resp.read())

    def post(self, path: str, body) -> tuple[int, str, bytes]:
        req = urllib.request.Request(
            self.base + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
        )
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                return resp.status, resp.headers.get("Content-Type", ""), resp.read()
        except urllib.error.HTTPError as err:
            return err.code, err.headers.get("Content-Type", ""), err.read()

    def stop(self) -> None:
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
