"""Shared helpers: project paths, SRT parsing, fonts, state + progress reporting.

Every toolkit script takes the project directory as its first argument and
reads/writes only inside it. Machine-readable progress is printed to stdout as
single-line JSON prefixed with "@@vidcc " so the desktop app can parse it.
"""
from __future__ import annotations

import json
import os
import re
import sys
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

STAGES = ["ingest", "analyze", "research", "review_assets", "plan", "render", "qa", "deliver"]


# --------------------------------------------------------------------------- paths
@dataclass
class Project:
    root: Path

    @property
    def input(self) -> Path: return self.root / "input"
    @property
    def work(self) -> Path: return self.root / "work"
    @property
    def assets(self) -> Path: return self.work / "assets"
    @property
    def gen(self) -> Path: return self.work / "gen"
    @property
    def clips(self) -> Path: return self.work / "clips"
    @property
    def segments(self) -> Path: return self.work / "segments"
    @property
    def output(self) -> Path: return self.root / "output"
    @property
    def meta(self) -> Path: return self.root / ".vidcc"

    def ensure(self) -> "Project":
        for p in (self.input, self.work, self.assets, self.gen, self.clips, self.segments, self.output, self.meta):
            p.mkdir(parents=True, exist_ok=True)
        return self

    def rel(self, p: Path | str) -> str:
        return Path(p).resolve().relative_to(self.root.resolve()).as_posix()

    def abs(self, rel: str) -> Path:
        return self.root / rel

    def find_input(self, *exts: str) -> Path | None:
        for ext in exts:
            hits = sorted(self.input.glob(f"*{ext}"))
            if hits:
                return hits[0]
        return None


def project_from_argv(argv: list[str] | None = None) -> Project:
    argv = argv if argv is not None else sys.argv
    if len(argv) < 2:
        die("usage: <script> <project_dir> [...]")
    p = Project(Path(argv[1]).resolve()).ensure()
    use_project_fonts(p.root)
    return p


def die(msg: str, code: int = 2):
    print(msg, file=sys.stderr)
    sys.exit(code)


def skill_scripts() -> Path:
    """The yt-thumbnail skill's scripts (thumbprofile.py: the channel's thumbnail rules and words)."""
    for base in (os.environ.get("VIDCC_SKILLS", ""), str(Path(__file__).resolve().parent.parent.parent / "skills")):
        p = Path(base) / "yt-thumbnail" / "scripts" if base else None
        if p and (p / "thumbprofile.py").is_file():
            return p
    die("the yt-thumbnail skill was not found (VIDCC_SKILLS)")


# --------------------------------------------------------------------------- json io
def read_json(path: Path, default=None):
    """Read JSON; a file caught mid-write (the app or another script replacing it)
    is retried briefly before giving up."""
    for i in range(10):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return default
        except (ValueError, PermissionError):
            if i == 9:
                raise
            time.sleep(0.1 * (i + 1))


def write_json(path: Path, data) -> None:
    """Atomic write: a private temp file, then replace (retried while Windows has the
    target open for a moment, e.g. the app or an antivirus reading it)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    replace_file(tmp, path)


def replace_file(src: Path, dst: Path) -> None:
    """os.replace, retried while Windows has the target open for a moment."""
    for i in range(20):
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if i == 19:
                raise
            time.sleep(0.05 * (i + 1))


# --------------------------------------------------------------------------- project locks
# .vidcc/locks/<name>.lock = {"pid", "owner", "since"}. Shared with the desktop app
# (src/main/locks.ts): whoever holds a lock is the only writer of what it guards
# ("plan" guards work/plan.json). A lock whose process is gone is stale and ignored.
class LockBusy(RuntimeError):
    def __init__(self, name: str, info: dict):
        super().__init__(f"{name} is locked by pid {info.get('pid')} ({info.get('owner', '?')})")
        self.name, self.info = name, info


def pid_alive(pid) -> bool:
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    if os.name == "nt":
        # os.kill(pid, 0) would TerminateProcess on Windows: ask the kernel instead.
        import ctypes
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        h = k.OpenProcess(0x1000, False, pid)            # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return ctypes.get_last_error() == 5           # access denied: exists, not ours
        code = ctypes.c_ulong()
        ok = k.GetExitCodeProcess(h, ctypes.byref(code))
        k.CloseHandle(h)
        return bool(ok) and code.value == 259             # STILL_ACTIVE
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return not _zombie(pid)


def _zombie(pid: int) -> bool:
    """A process that has exited but was not reaped yet still answers kill(pid, 0) on Linux."""
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as f:
            return f.read().rsplit(")", 1)[1].split()[0] == "Z"
    except (OSError, IndexError):
        return False


def lock_info(project: "Project", name: str) -> dict | None:
    """The live holder of a lock, or None (missing, unreadable or stale)."""
    path = project.meta / "locks" / f"{name}.lock"
    try:
        info = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return info if pid_alive(info.get("pid")) else None


def _remove_stale(path: Path) -> bool:
    """Delete a lock whose holder is dead. A lock that is still empty is being written
    right now (create, then write) and is only stale once it is a few seconds old."""
    try:
        raw = path.read_text(encoding="utf-8").strip()
        if not raw and time.time() - path.stat().st_mtime < 3:
            return False
        path.unlink()
        return True
    except FileNotFoundError:
        return True
    except OSError:
        return False


@contextmanager
def project_lock(project: "Project", name: str, wait: float = 0.0):
    """Hold .vidcc/locks/<name>.lock for the duration of the block.
    Waits up to `wait` seconds for a live holder, then raises LockBusy."""
    d = project.meta / "locks"
    d.mkdir(parents=True, exist_ok=True)
    path = d / f"{name}.lock"
    me = {"pid": os.getpid(), "owner": os.environ.get("VIDCC_OWNER", "agent"), "since": time.time()}
    deadline = time.time() + wait
    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            holder = lock_info(project, name)
            if holder is None and _remove_stale(path):
                continue
            if time.time() >= deadline:
                raise LockBusy(name, holder or {"pid": None, "owner": "?"})
            time.sleep(0.2)
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(me, f)
        break
    try:
        yield
    finally:
        try:
            # os.getpid(), not me["pid"]: a forked child (multiprocessing on Linux) carries a copy
            # of this frame and must never release its parent's lock when it exits.
            if os.getpid() == me["pid"] and json.loads(path.read_text(encoding="utf-8")).get("pid") == me["pid"]:
                path.unlink()
        except (OSError, ValueError):
            pass


LOCK_WHAT = {"plan": "work/plan.json", "manifest": "work/assets/manifest.json",
             "approvals": ".vidcc/approvals.json", "audio": "work/audio.json", "qa": "work/qa.json",
             "title": "output/titles.json",
             "render": "rendering / assembling (work/segments, work/audio, output)"}
_HELD_ENV = "VIDCC_HELD_LOCKS"   # "name:pid,..." — locks held by an ancestor process


def _held_by_ancestor(project: "Project", name: str) -> bool:
    """assemble.py runs render.py / music.py / mix.py as children under its own lock."""
    info = lock_info(project, name)
    held = dict(x.split(":", 1) for x in os.environ.get(_HELD_ENV, "").split(",") if ":" in x)
    return bool(info) and str(info.get("pid")) == held.get(name)


def hold_lock(project: "Project", name: str, wait: float = 30.0) -> None:
    """Hold a lock until this process exits. A script that edits a shared file takes it
    for its whole run, so nobody else (the app included) writes that file meanwhile.
    Child processes inherit it. A crash leaves a stale lock, which everyone ignores."""
    import atexit
    if _held_by_ancestor(project, name):
        return
    cm = project_lock(project, name, wait)
    try:
        cm.__enter__()
    except LockBusy as e:
        pid = e.info.get("pid")
        if name == "render":
            if e.info.get("owner") == "app":
                die(f"a render/assemble started from the app (pid {pid}) is running on this project. "
                    "Do other work now (thumbnail, description, report) and run this again later; the app "
                    "tells you when it is done.")
            die(f"another render/assemble run (pid {pid}) is still running on this project, maybe one you "
                "started in the background. Wait for it to finish, then run this again.")
        who = "the app (the human is saving a change)" if e.info.get("owner") == "app" else "another toolkit run"
        die(f"{LOCK_WHAT.get(name, name)} is being changed by {who}, pid {pid}; wait a moment and retry")
    atexit.register(cm.__exit__, None, None, None)
    os.environ[_HELD_ENV] = ",".join(filter(None, [os.environ.get(_HELD_ENV, ""), f"{name}:{os.getpid()}"]))
    if name == "render":
        # Only the render lock's holder writes these, so whatever half-written file is left now
        # belongs to a run that was cut short (app closed, crash, power loss). A child that
        # inherits the lock returned above: its parent's partials may be in progress.
        gone = clear_partials(project)
        if gone:
            print(f"removed {gone} half-written file(s) of an interrupted run", flush=True)


PARTIAL_DIRS = ("work/segments", "output", "work/audio", "work/stock")
PARTIAL_RE = re.compile(r"\.part\.(mp4|wav|m4a)$|\.joined\.mp4$")   # also in src/main/jobs.ts


def clear_partials(project: "Project") -> int:
    """Delete the half-written outputs of render / assemble / music / mix (call holding `render`)."""
    gone = 0
    for sub in PARTIAL_DIRS:
        d = project.root / sub
        if not d.is_dir():
            continue
        for f in d.iterdir():
            if PARTIAL_RE.search(f.name):
                try:
                    f.unlink()
                    gone += 1
                except OSError:
                    pass
    return gone


def fsync_file(path: Path) -> None:
    """Flush a finished file to disk before it is renamed into place, so a power cut never
    leaves a complete-looking name over a file the disk did not get."""
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0))
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


# --------------------------------------------------------------------------- progress / state
# --------------------------------------------------------------------------- http identity
# Wikimedia (and other archives) throttle or refuse clients whose User-Agent carries no contact information
# ("robot policy" 429/403): https://meta.wikimedia.org/wiki/User-Agent_policy. VIDCC_HTTP_CONTACT overrides it.
HTTP_CONTACT = "https://github.com/dungld96/vidcc-studio"


def user_agent(purpose: str) -> str:
    contact = os.environ.get("VIDCC_HTTP_CONTACT") or HTTP_CONTACT
    py = f"{sys.version_info.major}.{sys.version_info.minor}"
    return f"VidCC-Studio/1.4 ({contact}; {purpose}) Python-urllib/{py}"


def emit(kind: str, **data) -> None:
    """Machine-readable line for the desktop app."""
    print("@@vidcc " + json.dumps({"kind": kind, **data}, ensure_ascii=False), flush=True)


def update_stage(project: Project, stage: str, status: str | None = None,
                 progress: float | None = None, message: str | None = None) -> None:
    """status: pending | running | waiting | done | failed | skipped"""
    path = project.meta / "state.json"
    st = read_json(path, {}) or {}
    stages = st.setdefault("stages", {})
    s = stages.setdefault(stage, {"status": "pending"})
    if status is not None:
        s["status"] = status
        if status == "running" and "startedAt" not in s:
            s["startedAt"] = time.time()
        if status in ("done", "failed", "skipped"):
            s["endedAt"] = time.time()
    if progress is not None:
        s["progress"] = max(0.0, min(1.0, float(progress)))
    if message is not None:
        s["message"] = message
    s["updatedAt"] = time.time()
    st["updatedAt"] = time.time()
    write_json(path, st)
    emit("stage", stage=stage, **{k: v for k, v in s.items() if k in ("status", "progress", "message")})


# --------------------------------------------------------------------------- srt
def _ts(s: str) -> float:
    h, m, rest = s.strip().replace(".", ",").split(":")
    sec, ms = (rest.split(",") + ["0"])[:2]
    return int(h) * 3600 + int(m) * 60 + int(sec) + int(ms.ljust(3, "0")[:3]) / 1000


def parse_srt(path: Path) -> list[dict]:
    text = path.read_text(encoding="utf-8-sig").replace("\r\n", "\n")
    cues = []
    for blk in re.split(r"\n\s*\n", text.strip()):
        lines = [l for l in blk.strip().split("\n") if l.strip()]
        ti = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if ti is None:
            continue
        a, b = lines[ti].split("-->")
        cues.append({"i": len(cues), "s": round(_ts(a), 3), "e": round(_ts(b.split()[0]), 3),
                     "t": " ".join(l.strip() for l in lines[ti + 1:]).strip()})
    return cues


# --------------------------------------------------------------------------- media tools
def ffmpeg_bin() -> str:
    return os.environ.get("VIDCC_FFMPEG") or "ffmpeg"


def ffprobe_bin() -> str:
    if os.environ.get("VIDCC_FFPROBE"):
        return os.environ["VIDCC_FFPROBE"]
    ff = ffmpeg_bin()
    if ff != "ffmpeg":
        cand = Path(ff).with_name(Path(ff).name.replace("ffmpeg", "ffprobe"))
        if cand.exists():
            return str(cand)
    return "ffprobe"


def audio_duration(p, path: Path) -> float:
    """Exact length of an audio file's first audio stream, by decoding all of it (M5).

    Container headers are not enough for the narration, whose length is the video's: a VBR MP3
    without a Xing header, or several MP3s joined with `cat`, makes ffmpeg *and* ffprobe estimate
    from the bitrate (a 60 s file read as 92 s). Decoding gives what the mixer will output.
    ~7 s for 45 minutes, so the result is kept in work/audio/durations.json per file + size + mtime.
    """
    import subprocess
    st = path.stat()
    key = f"{path.name}:{st.st_size}:{st.st_mtime_ns}"
    cache_file = p.work / "audio" / "durations.json"
    cache = read_json(cache_file, {}) or {}
    if isinstance(cache.get(key), (int, float)):
        return float(cache[key])
    err = subprocess.run([ffmpeg_bin(), "-hide_banner", "-nostdin", "-stats", "-i", str(path), "-map", "0:a:0", "-vn",
                          "-f", "null", "-"], capture_output=True, text=True).stderr
    m = re.findall(r"time=(\d+):(\d+):([\d.]+)", err)
    if not m:
        raise RuntimeError(f"could not decode the audio of {path.name}: {err.strip()[-300:]}")
    h, mi, se = m[-1]
    dur = round(int(h) * 3600 + int(mi) * 60 + float(se), 3)
    cache = {k: v for k, v in cache.items() if not k.startswith(f"{path.name}:")}   # older versions of this file
    cache[key] = dur
    cache_file.parent.mkdir(parents=True, exist_ok=True)
    write_json(cache_file, cache)
    return dur


def media_duration(path: Path) -> float:
    """Duration from the container header: exact for MP4/MOV/M4A/WAV, an estimate for MP3 and
    raw AAC (use audio_duration for the narration)."""
    import subprocess
    try:
        out = subprocess.run([ffprobe_bin(), "-v", "error", "-show_entries", "format=duration",
                              "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True).stdout
        return float(out.strip())
    except Exception:
        # ffprobe missing: fall back to ffmpeg's banner
        out = subprocess.run([ffmpeg_bin(), "-i", str(path)], capture_output=True, text=True).stderr
        m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out)
        if not m:
            raise
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


# --------------------------------------------------------------------------- fonts
_FONT_CANDIDATES = {
    # role -> list of (path, preferred face-name substring)
    "serif": [
        (os.environ.get("VIDCC_FONT_SERIF", ""), None),
        ("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc", "JP"),
        ("C:/Windows/Fonts/NotoSerifJP-Bold.otf", None),
        ("C:/Windows/Fonts/yumindb.ttf", None),
        ("C:/Windows/Fonts/YuMincho.ttc", None),
        ("C:/Windows/Fonts/msmincho.ttc", None),
        ("/System/Library/Fonts/ヒラギノ明朝 ProN.ttc", None),
    ],
    "sans": [
        (os.environ.get("VIDCC_FONT_SANS", ""), None),
        ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "JP"),
        ("C:/Windows/Fonts/NotoSansJP-Bold.otf", None),
        ("C:/Windows/Fonts/YuGothB.ttc", None),
        ("C:/Windows/Fonts/meiryob.ttc", None),
        ("C:/Windows/Fonts/msgothic.ttc", None),
        ("/usr/share/fonts/truetype/fonts-japanese-gothic.ttf", None),
        ("/System/Library/Fonts/ヒラギノ角ゴシック W6.ttc", None),
    ],
}
_font_cache: dict = {}


# 3.5: the fonts follow the project's channel. A channel's thumbnail profile names them (project's copy:
# channel/thumbnail/style.json "font_files": a font the app ships, or "fonts/<file>" of the channel's own), the same
# for its thumbnails and its videos; else the pair the app ships for the channel's language. A project with no
# channel (or from before channels) draws with the Japanese pair, as it always did.
BUNDLED_FONTS = {"noto-serif-jp": "NotoSerifJP-Bold", "noto-sans-jp": "NotoSansJP-Bold",
                 "noto-serif": "NotoSerif-Bold", "be-vietnam-pro": "BeVietnamPro-ExtraBold"}
LANGUAGE_FONTS = {"cjk": {"serif": "noto-serif-jp", "sans": "noto-sans-jp"},
                  "latin": {"serif": "noto-serif", "sans": "be-vietnam-pro"}}
CJK_LANGUAGES = {"ja": "JP", "zh": "SC", "ko": "KR"}
_font_profile: dict = {"language": None, "files": {}, "dir": None}


def use_project_fonts(root: Path) -> None:
    """Draw text the way the project's channel does (project.json "channel", channel/thumbnail/style.json)."""
    meta = read_json(Path(root) / "project.json", {}) or {}
    lang = (meta.get("channel") or {}).get("language")
    prof_dir = Path(root) / "channel" / "thumbnail"
    files = (read_json(prof_dir / "style.json", {}) or {}).get("font_files") or {}
    new = {"language": lang, "files": files, "dir": prof_dir}
    if new != _font_profile:
        _font_profile.clear()
        _font_profile.update(new)
        _font_cache.clear()


def _font_files(role: str) -> list:
    """(path, face of a .ttc) to try for a role, best first."""
    local = Path(__file__).resolve().parent.parent / "fonts"
    lang = _font_profile.get("language")
    face = CJK_LANGUAGES.get(lang or "ja")
    out = [(os.environ.get("VIDCC_FONT_SERIF" if role == "serif" else "VIDCC_FONT_SANS", ""), None)]

    def named(name: str) -> list:
        if name in BUNDLED_FONTS:
            return [(str(local / f"{BUNDLED_FONTS[name]}{ext}"), face) for ext in (".ttf", ".otf")]
        return [(str(_font_profile["dir"] / name), face)] if name and _font_profile.get("dir") else []

    out += named(str((_font_profile.get("files") or {}).get(role, "")))
    out += named(LANGUAGE_FONTS["cjk" if lang is None or lang in CJK_LANGUAGES else "latin"][role])
    if lang is None or lang in CJK_LANGUAGES:   # system fonts: Japanese ones, as before channels
        out += [(pth, f and face) for pth, f in _FONT_CANDIDATES[role] + _FONT_CANDIDATES["sans" if role == "serif" else "serif"]]
    return out


def font(role: str, size: int):
    """Return a PIL font for role 'serif' or 'sans': VIDCC_FONT_SERIF / VIDCC_FONT_SANS if set, else the channel's
    (use_project_fonts), else the pair shipped in <toolkit>/fonts for its language (copied there by `npm install`:
    the same look on every machine), else what the system has."""
    from PIL import ImageFont
    key = (role, size)
    if key in _font_cache:
        return _font_cache[key]
    for path, face in _font_files(role):
        if not path or not Path(path).exists():
            continue
        try:
            if face and path.endswith(".ttc"):
                for idx in range(16):
                    f = ImageFont.truetype(path, size, index=idx)
                    if face in f.getname()[0]:
                        _font_cache[key] = f
                        return f
            f = ImageFont.truetype(path, size)
            _font_cache[key] = f
            return f
        except Exception:
            continue
    f = ImageFont.load_default(size=size)
    _font_cache[key] = f
    return f


def font_signature() -> dict:
    """Which font files text is drawn with, for the segment hash (M3): another machine, another
    installed font or VIDCC_FONT_* re-renders instead of mixing two typefaces in one video."""
    import hashlib
    out = {}
    for role in ("serif", "sans"):
        f = font(role, 40)
        path = getattr(f, "path", None)
        if not path:
            out[role] = "pil-default"
            continue
        pth = Path(path)
        st = pth.stat()
        with open(pth, "rb") as fh:
            head = fh.read(65536)
            fh.seek(max(0, st.st_size - 65536))
            tail = fh.read()
        out[role] = [pth.name, getattr(f, "index", 0), st.st_size, hashlib.sha1(head + tail).hexdigest()[:16]]
    return out


def is_cjk(text: str) -> bool:
    return bool(re.search(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]", text))


# --------------------------------------------------------------------------- asset library
HUMAN_KEYS = ("status", "reason", "status_by", "decidedAt")


def decided_by_human(asset: dict) -> bool:
    """The human approved/rejected this asset in the app: their decision wins, the toolkit
    and the agent never change it (they can only report it)."""
    return asset.get("status_by") == "human"


def unsharpened(project: "Project", manifest: dict, plan: dict) -> list[dict]:
    """Pictures on screen in the plan that enhance.py has not dealt with yet: never measured (added
    after the last run) or rated soft/blurry with no sharpened copy, no "too degraded" verdict and no
    revert. `enhance.py <project> run` handles exactly these. Mirrored by `unsharpened` in src/main/auto.ts."""
    used = {s.get("asset") for s in (plan or {}).get("shots", []) if s.get("asset")}
    return [x for x in manifest.get("assets", [])
            if x["id"] in used and x.get("kind") == "image" and x.get("file") and not x.get("generated")
            and x.get("status") != "rejected" and x.get("quality") != "ok" and not x.get("enhanced")
            and not x.get("enhance_tried") and not x.get("enhance_reverted") and project.abs(x["file"]).exists()]


def upsert_asset(manifest: dict, entry: dict) -> dict:
    """Add or replace an asset by id, keeping a decision the human made on the old entry."""
    old = next((x for x in manifest["assets"] if x["id"] == entry["id"]), None)
    if old and decided_by_human(old):
        entry.update({k: old[k] for k in HUMAN_KEYS if k in old})
    manifest["assets"] = [x for x in manifest["assets"] if x["id"] != entry["id"]] + [entry]
    return entry


# --------------------------------------------------------------------------- audio
AUDIO_DEFAULTS = {
    "music": True,             # background music on/off
    "source": "generated",     # "generated" (music.py), "library" (the channel's clips, musiclib.py) or "file"
    "file": None,              # project-relative path of the user's track when source == "file"
    "mood": "somber",          # somber | tense | hopeful | calm
    "level_db": -10.0,         # music loudness relative to the narration, before ducking
    "duck_db": 8.0,            # extra reduction while someone is speaking
    "chapter_accents": True,   # piano motif + gentle string swell at chapter cards (generated music only)
    "target_lufs": -14.0,      # final loudness (YouTube normalises to about -14)
    "seed": None,              # variation of the generated score (None = the default one)
}


def audio_config(project: "Project") -> dict:
    cfg = dict(AUDIO_DEFAULTS)
    cfg.update(read_json(project.work / "audio.json", {}) or {})
    return cfg


def loudness(path: Path) -> float:
    """Integrated loudness (LUFS) measured with ffmpeg's ebur128 filter."""
    import subprocess
    out = subprocess.run([ffmpeg_bin(), "-nostats", "-i", str(path), "-af", "ebur128", "-f", "null", "-"],
                         capture_output=True, text=True).stderr
    vals = re.findall(r"^\s+I:\s+(-?[\d.]+) LUFS", out, re.M)
    if not vals:
        raise RuntimeError(f"could not measure loudness of {path}")
    return float(vals[-1])

# ----------------------------------------------------------------------------- the channel's style (1.9)
STYLES = Path(__file__).resolve().parent.parent / "styles"
BASE_STYLE = "history-doc"   # what every channel had before styles: a project without one keeps it


def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in (over or {}).items():
        out[k] = _merge(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v
    return out


def channel_style(root: Path) -> dict:
    """The project's copy of its channel's production style (channel/style/style.json), over the template it
    names, over the base template: every key is always there. Keys starting with "_" are comments."""
    own = read_json(Path(root) / "channel" / "style" / "style.json", None) or {}
    base = read_json(STYLES / BASE_STYLE / "style.json", {}) or {}
    tpl = own.get("template")
    if tpl and tpl != BASE_STYLE and (STYLES / str(tpl) / "style.json").is_file():
        base = _merge(base, read_json(STYLES / str(tpl) / "style.json", {}) or {})
    return _merge(base, own)
