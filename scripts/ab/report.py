#!/usr/bin/env python3
"""A/B report (3.8, stage 4): compares two projects made from the same inputs, one by Claude Code and one by Codex
(scripts/ab/pair.mjs), against the acceptance table of the proposal, and prepares a blind-rating packet.

    <VidCC venv python> scripts/ab/report.py <project A> <project B> [--out <folder>] [--seed <n>]

Writes <out>/ab-report.md (Vietnamese, the numbers) and <out>/blind/ (the two deliveries under the letters X and Y,
the key in <out>/key.json: open it only after rating). Run it with the app's venv so the thumbnail check and the
loudness measurement use the same libraries as the app; VIDCC_FFMPEG points at ffmpeg if it is not on PATH.
Nothing in the projects is changed.
"""
from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "toolkit"))
from vidcc.common import loudness  # noqa: E402

STAGES = ["ingest", "analyze", "research", "review_assets", "plan", "render", "qa", "deliver"]


def read(p: Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def lines(p: Path) -> list[dict]:
    try:
        return [json.loads(x) for x in p.read_text(encoding="utf-8").splitlines() if x.strip()]
    except (OSError, ValueError):
        return []


def size(p: Path) -> int:
    try:
        return p.stat().st_size
    except OSError:
        return 0


def measure(d: Path) -> dict:
    """What one project left behind, as numbers and short texts."""
    meta = read(d / "project.json", {}) or {}
    run = meta.get("autoRun") or {}
    out, work, vidcc = d / "output", d / "work", d / ".vidcc"
    m: dict = {"name": meta.get("name", d.name), "agent": meta.get("agentKind", "claude"), "dir": str(d)}

    # the run
    m["outcome"] = run.get("outcome") or ("đang chạy" if run else "chưa chạy tự động")
    m["reason"] = run.get("reason", "")
    m["nudges"] = run.get("nudges", 0)
    m["material_retries"] = run.get("materialRetries", 0)
    m["hours"] = round((run["endedAt"] - run["startedAt"]) / 3_600_000, 2) if run.get("endedAt") is not None and run.get("startedAt") is not None else None
    state = (read(vidcc / "state.json", {}) or {}).get("stages", {})
    m["stages"] = {k: (state.get(k) or {}).get("status", "-") for k in STAGES}

    # the human's part: messages typed after the start, approvals a human answered
    feed = lines(vidcc / "events.jsonl")
    users = [e for e in feed if e.get("type") == "user"]
    m["human_messages"] = max(0, len(users) - 1)          # the first is the kickoff
    approvals = read(vidcc / "approvals.json", []) or []
    if isinstance(approvals, dict):
        approvals = approvals.get("approvals", [])
    m["approvals_human"] = sum(1 for a in approvals if a.get("answered_by") == "human")
    m["approvals_agent"] = sum(1 for a in approvals if a.get("answered_by") == "agent")
    m["errors"] = sum(1 for e in feed if e.get("type") == "error" or (e.get("type") == "result" and e.get("isError")))
    m["blocked"] = sum(1 for e in feed if "Đã chặn một lệnh" in str(e.get("text", "")) or "Blocked by VidCC" in str(e.get("text", "")))

    # hard checks
    m["files"] = {n: size(out / n) > 0 for n in ["final.mp4", "thumbnail.jpg", "title.txt", "description.txt", "chapters.txt", "report.md"]}
    report = (out / "report.md").read_text(encoding="utf-8") if size(out / "report.md") else ""
    m["decisions"] = "## Quyết định tự đưa ra" in report
    titles = read(out / "titles.json", {}) or {}
    m["title"] = titles.get("title", "")
    m["title_hard_fail"] = [c.get("text") for c in titles.get("check", []) if c.get("hard") and not c.get("ok")]
    thumb = out / "thumbnail.jpg"
    if size(thumb):
        r = subprocess.run([sys.executable, str(REPO / "skills" / "yt-thumbnail" / "scripts" / "check.py"), str(thumb)],
                           cwd=d, capture_output=True, text=True, encoding="utf-8", errors="replace")
        m["thumb_check"] = "đạt" if r.returncode == 0 else "KHÔNG đạt: " + (r.stdout + r.stderr).strip().splitlines()[-1][:200]
    else:
        m["thumb_check"] = "không có thumbnail"
    target = (read(work / "audio.json", {}) or {}).get("target_lufs", -14)
    m["lufs_target"] = target
    try:
        m["lufs"] = round(loudness(out / "final.mp4"), 1) if size(out / "final.mp4") else None
    except Exception as e:  # noqa: BLE001 - a broken file is a finding, not a crash
        m["lufs"] = None
        m["lufs_error"] = str(e)[:200]

    # material and shots
    assets = (read(work / "assets" / "manifest.json", {}) or {}).get("assets", [])
    m["assets"] = {s: sum(1 for a in assets if a.get("status") == s) for s in ("approved", "rejected", "pending")}
    m["assets_generated"] = sum(1 for a in assets if a.get("generated"))
    m["assets_unclear_licence"] = sum(1 for a in assets if a.get("status") == "approved" and not (a.get("license") or "").strip())
    m["sources"] = {}
    for a in assets:
        if a.get("status") == "approved":
            m["sources"][a.get("source", "?")] = m["sources"].get(a.get("source", "?"), 0) + 1
    plan = read(work / "plan.json", {}) or {}
    shots = plan.get("shots", [])
    qa = (read(work / "qa.json", {}) or {}).get("shots", {})
    open_flags = 0
    for s in shots:
        e = qa.get(s.get("id"))
        if e and (e.get("asset") or None) == (s.get("asset") or None) and e.get("verdict") == "flagged":
            open_flags += 1
    m["shots"] = len(shots)
    m["distinct_assets"] = len({s.get("asset") for s in shots if s.get("asset")})
    m["qa_open_flags"] = open_flags
    m["qa_reviewed"] = sum(1 for s in shots if (qa.get(s.get("id")) or {}).get("asset", None) == s.get("asset"))
    m["duration_min"] = round(plan.get("duration", 0) / 60, 1) if plan.get("duration") else None
    soft = {a["id"] for a in assets if a.get("quality") in ("soft", "blurry") and not a.get("enhanced")}
    m["soft_in_video"] = sum(1 for s in shots if s.get("asset") in soft)

    # usage
    u = read(vidcc / "usage.json", {}) or {}
    t = u.get("tokens", {})
    m["turns"] = u.get("turns", 0)
    m["tokens"] = sum(t.get(k, 0) for k in ("input", "output", "cacheRead", "cacheWrite"))
    m["agent_hours"] = round(u.get("durationMs", 0) / 3_600_000, 2)
    m["limit_waits"] = u.get("limitWaits", 0)
    m["compactions"] = u.get("compactions", 0)
    return m


def ok(b: bool) -> str:
    return "✓" if b else "✗"


def report(a: dict, b: dict) -> str:
    claude, codex = (a, b) if a["agent"] == "claude" else (b, a)
    rows = []

    def row(name: str, f, verdict=None):
        rows.append(f"| {name} | {f(claude)} | {f(codex)} | {verdict(claude, codex) if verdict else ''} |")

    files_ok = lambda m: all(m["files"].values()) and m["decisions"] and not m["title_hard_fail"]  # noqa: E731
    lufs_ok = lambda m: m["lufs"] is not None and abs(m["lufs"] - m["lufs_target"]) <= 1.0  # noqa: E731
    row("Kết quả chạy tự động", lambda m: f"{m['outcome']}{' (' + m['reason'][:60] + ')' if m['reason'] else ''}",
        lambda c, x: ok(x["outcome"] == "delivered"))
    row("Lần app nhắc làm tiếp / quay lại tìm tư liệu", lambda m: f"{m['nudges']} / {m['material_retries']}")
    row("Người can thiệp (tin nhắn + câu hỏi người trả lời)", lambda m: f"{m['human_messages']} + {m['approvals_human']}",
        lambda c, x: ok(x["human_messages"] + x["approvals_human"] <= 3))
    row("Đủ file bàn giao, report có mục quyết định, tiêu đề đạt", lambda m: ok(files_ok(m)) + ("" if files_ok(m) else
        " thiếu: " + ", ".join([n for n, v in m["files"].items() if not v] + ([] if m["decisions"] else ["mục quyết định"]) + m["title_hard_fail"])),
        lambda c, x: ok(files_ok(x)))
    row("Thumbnail (check.py)", lambda m: m["thumb_check"], lambda c, x: ok(x["thumb_check"] == "đạt"))
    row("Âm lượng (LUFS, mục tiêu)", lambda m: f"{m['lufs']} ({m['lufs_target']})", lambda c, x: ok(lufs_ok(x)))
    row("Cờ QA còn mở khi bàn giao", lambda m: m["qa_open_flags"], lambda c, x: ok(x["qa_open_flags"] <= c["qa_open_flags"]))
    row("Ảnh mờ chưa làm nét trong video", lambda m: m["soft_in_video"], lambda c, x: ok(x["soft_in_video"] <= c["soft_in_video"]))
    row("Tư liệu duyệt / loại / chờ", lambda m: f"{m['assets']['approved']} / {m['assets']['rejected']} / {m['assets']['pending']}")
    row("Tư liệu dùng không ghi giấy phép", lambda m: m["assets_unclear_licence"], lambda c, x: ok(x["assets_unclear_licence"] == 0))
    row("Nguồn tư liệu đã duyệt", lambda m: ", ".join(f"{k} {v}" for k, v in sorted(m["sources"].items())) or "-")
    row("Cảnh / tư liệu khác nhau / ảnh tạo thêm", lambda m: f"{m['shots']} / {m['distinct_assets']} / {m['assets_generated']}")
    row("Lệnh bị guard chặn", lambda m: m["blocked"])
    row("Lỗi trong nhật ký", lambda m: m["errors"])
    row("Lượt agent / token", lambda m: f"{m['turns']} / {m['tokens']:,}")
    row("Thời gian chạy (giờ, cả lúc chờ) / agent làm (giờ)", lambda m: f"{m['hours']} / {m['agent_hours']}")
    row("Lần chờ hạn mức / lần nén ngữ cảnh", lambda m: f"{m['limit_waits']} / {m['compactions']}")
    row("Tiêu đề", lambda m: m["title"].replace("|", "/") or "-")

    head = [
        f"# So sánh A/B: {claude['name']} ↔ {codex['name']}", "",
        f"- Claude Code: `{claude['dir']}`", f"- Codex: `{codex['dir']}`", "",
        "Cột cuối: Codex có đạt ngưỡng của bảng nghiệm thu không (để trống: chỉ để so sánh). "
        "Hai ngưỡng cần người: **đánh giá mù** (thư mục `blind/`) và **tư liệu sai người / sai thời kỳ** (người xem video).", "",
        "| Chỉ số | Claude Code | Codex | Codex đạt |", "| --- | --- | --- | --- |",
    ]
    stages = ["", "Công đoạn: " + " · ".join(f"{k} {claude['stages'][k]}/{codex['stages'][k]}" for k in STAGES) + " (Claude/Codex)"]
    return "\n".join(head + rows + stages) + "\n"


def link_or_copy(src: Path, dst: Path) -> None:
    try:
        os.link(src, dst)
    except OSError:
        shutil.copy2(src, dst)


def blind(a: dict, b: dict, out: Path, seed: int | None) -> dict:
    """The two deliveries under X and Y, in a random order; the key says which is which."""
    pair = [a, b]
    random.Random(seed).shuffle(pair)
    key = {}
    for letter, m in zip("XY", pair):
        d = out / "blind" / letter
        d.mkdir(parents=True, exist_ok=True)
        o = Path(m["dir"]) / "output"
        for n in ["final_light.mp4", "final.mp4", "thumbnail.jpg", "title.txt", "description.txt", "chapters.txt"]:
            if size(o / n) and not (n == "final.mp4" and size(o / "final_light.mp4")):
                link_or_copy(o / n, d / n)
        key[letter] = m["agent"]
    (out / "blind" / "PHIEU-CHAM.md").write_text(
        "# Phiếu chấm mù\n\nXem X và Y (video, thumbnail, tiêu đề, mô tả). Đừng mở key.json trước khi chấm xong.\n\n"
        "| Tiêu chí | X | Y | Ghi chú |\n| --- | --- | --- | --- |\n"
        "| Hình khớp lời kể (đúng người, nơi, thời kỳ) |  |  |  |\n| Nhịp dựng, chuyển cảnh |  |  |  |\n"
        "| Chất lượng hình (mờ, trùng, hiện đại lọt vào) |  |  |  |\n| Thumbnail |  |  |  |\n| Tiêu đề và mô tả |  |  |  |\n"
        "| Âm thanh (nhạc, sound effect) |  |  |  |\n| **Tổng thể: bản nào tốt hơn** |  |  |  |\n\n"
        "Chấm mỗi ô 1–5. Ghi những lỗi cụ thể (phút:giây) vào ghi chú.\n", encoding="utf-8")
    (out / "key.json").write_text(json.dumps(key, indent=2), encoding="utf-8")
    return key


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("a")
    ap.add_argument("b")
    ap.add_argument("--out", default=None, help="folder for the report and the blind packet (default: ab-<name> next to A)")
    ap.add_argument("--seed", type=int, default=None, help="fixes the X/Y order (only to repeat a packet)")
    args = ap.parse_args()
    a, b = measure(Path(args.a).resolve()), measure(Path(args.b).resolve())
    if {a["agent"], b["agent"]} != {"claude", "codex"}:
        print(f"Cần một dự án Claude Code và một dự án Codex (đang có: {a['agent']}, {b['agent']}).", file=sys.stderr)
        return 1
    out = Path(args.out) if args.out else Path(args.a).parent / f"ab-{Path(args.a).name.split(' [AB')[0]}"
    out.mkdir(parents=True, exist_ok=True)
    text = report(a, b)
    (out / "ab-report.md").write_text(text, encoding="utf-8")
    (out / "ab-measures.json").write_text(json.dumps({"claude": a if a["agent"] == "claude" else b,
                                                       "codex": b if b["agent"] == "codex" else a}, ensure_ascii=False, indent=2), encoding="utf-8")
    blind(a, b, out, args.seed)
    print(text)
    print(f"Báo cáo: {out / 'ab-report.md'}\nGói chấm mù: {out / 'blind'} (đừng mở key.json trước khi chấm)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
