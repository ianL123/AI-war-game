"""Cuts the episode described in script.md.   python video_edit/build.py  ->  videos/final/兵棋对抗_成片.mp4
Pieces are cached in video_edit/build/pieces by a hash of their parameters."""
import hashlib, json, os, pickle, re, subprocess, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import gfx
from subs import SUBS, INTRO_SUBS, REVEAL5, REVEALF

ROOT = gfx.ROOT
BUILD = ROOT / "video_edit" / "build"
PIECES = BUILD / "pieces"; PIECES.mkdir(parents=True, exist_ok=True)
OUTDIR = ROOT / "videos" / "final"; OUTDIR.mkdir(parents=True, exist_ok=True)
FFDIR = Path.home() / "AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.1-full_build/bin"
FF = str(FFDIR / "ffmpeg.exe") if (FFDIR / "ffmpeg.exe").exists() else "ffmpeg"
FFPROBE = FF.replace("ffmpeg.exe", "ffprobe.exe") if FF.endswith(".exe") else "ffprobe"
FPS = 30
ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS)]
HD = "videos/hd/"  # 1760x1088 re-renders (video_edit/regen_hd.py)
T = HD + "tournament-2d99dbac88c24ce8abde90611ba9a04b/"
PRE = "videos/预录素材/"

# speech edges found from the waveform (first / last sustained voiced frame); cut 0.2 s outside them
SPEECH = {27: (1.00, 82.96), 33: (1.82, 95.89), 45: (2.37, 80.78), 46: (1.75, 48.96), 52: (1.35, 71.35),
          65: (2.28, 91.99), 76: (2.41, 95.01), 84: (2.28, 102.01), 91: (2.13, 66.66)}
GAP = 0.8  # silence between consecutive recordings


def trim(n):
    a, b = SPEECH[n]
    return a - 0.2, b + 0.2


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError(" ".join(map(str, cmd))[:600] + "\n" + r.stderr[-3000:])
    return r.stdout


def duration(p):
    return float(run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(ROOT / p)]))


# ------------------------------------------------------------------ piece renderers
def fit_video(i, w, h, bg="0x29382e"):
    return (f"[{i}:v]setpts=(PTS-STARTPTS)/{{speed}},fps={FPS},scale={w}:{h}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color={bg},setsar=1,tpad=stop_mode=clone:stop_duration=600[v{i}]")


def render_videos(kind, srcs, n, out, cols=1, bg="0x29382e"):
    """single / grid / seq.  Speed = (longest or summed source length) / slot length."""
    slot = n / FPS
    durs = [duration(s) for s in srcs]
    ins = sum([["-i", str(ROOT / s)] for s in srcs], [])
    if kind == "grid":
        speed = max(durs) / slot
        rows = len(srcs) // cols
        w, h = 1920 // cols, 1080 // rows
        f = [fit_video(i, w, h, bg).format(speed=speed) for i in range(len(srcs))]
        layout = "|".join(f"{(k % cols) * w}_{(k // cols) * h}" for k in range(len(srcs)))
        f.append("".join(f"[v{i}]" for i in range(len(srcs))) + f"xstack=inputs={len(srcs)}:layout={layout}[o]")
    elif kind == "seq":
        speed = sum(durs) / slot
        f = [f"[{i}:v]setpts=PTS-STARTPTS,fps={FPS},scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,"
             f"pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color={bg},setsar=1[s{i}]" for i in range(len(srcs))]
        f.append("".join(f"[s{i}]" for i in range(len(srcs))) + f"concat=n={len(srcs)}:v=1:a=0,setpts=PTS/{speed},fps={FPS},"
                 "tpad=stop_mode=clone:stop_duration=60[o]")
    else:
        speed = durs[0] / slot
        f = [fit_video(0, 1920, 1080, bg).format(speed=speed).replace("[v0]", "[o]")]
    run([FF, "-y", "-v", "error", *ins, "-filter_complex", ";".join(f), "-map", "[o]", "-frames:v", str(n), "-an", *ENC, str(out)])
    return speed


def render_scene(args):
    scene_bytes, n, out = args
    scene = pickle.loads(scene_bytes)
    out = Path(out); tmp = out.with_name("tmp_" + out.name)
    p = subprocess.Popen([FF, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x1080", "-r", str(FPS),
                          "-i", "-", "-frames:v", str(n), *ENC, str(tmp)], stdin=subprocess.PIPE)
    for k in range(n):
        p.stdin.write(scene.render(k / FPS).tobytes())
    p.stdin.close()
    if p.wait():
        raise RuntimeError("encode failed " + str(out))
    tmp.replace(out)
    return str(out)


def render_shrink(src, n, out, t_shrink, board, vid_box=(30, 286, 900), board_box=(960, 250, 930), dur_anim=0.8):
    """Full-screen match footage that slides/shrinks to the left at t_shrink while a score board fades in on the right."""
    from PIL import Image, ImageDraw
    speed = duration(src) / (n / FPS)
    dec = subprocess.Popen([FF, "-v", "error", "-i", str(ROOT / src), "-vf",
                            f"setpts=(PTS-STARTPTS)/{speed},fps={FPS},scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,"
                            f"pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x29382e,tpad=stop_mode=clone:stop_duration=600",
                            "-frames:v", str(n), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    tmp = Path(out).with_name("tmp_" + Path(out).name)
    enc = subprocess.Popen([FF, "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x1080", "-r", str(FPS),
                            "-i", "-", "-frames:v", str(n), *ENC, str(tmp)], stdin=subprocess.PIPE)
    vx, vy, vw = vid_box; bx, by, bw = board_box
    bh = round(bw * 1080 / 1920)
    for k in range(n):
        t = k / FPS
        fr = Image.frombytes("RGB", (1920, 1080), dec.stdout.read(1920 * 1080 * 3))
        a = gfx.ease((t - t_shrink) / dur_anim)
        if a <= 0:
            img = fr
        else:
            img = Image.new("RGB", (1920, 1080), gfx.MAPBG)
            b = gfx.ease((t - t_shrink - dur_anim * 0.5) / 0.6)
            if b > 0:
                bimg = board.render(max(0.0, t - t_shrink - dur_anim * 0.5)).resize((bw, bh), Image.LANCZOS)
                card = Image.new("RGB", (bw + 24, bh + 24), gfx.BG)
                card.paste(bimg, (12, 12))
                mask = Image.new("L", card.size, 0)
                ImageDraw.Draw(mask).rounded_rectangle((0, 0, card.width - 1, card.height - 1), 18, fill=int(255 * b))
                img.paste(card, (bx - 12 + round((1 - b) * 60), by - 12), mask)
            w = round(1920 + (vw - 1920) * a); h = round(w * 1080 / 1920)
            x = round(vx * a); y = round(vy * a)
            img.paste(fr.resize((w, h), Image.LANCZOS), (x, y))
        enc.stdin.write(img.tobytes())
    enc.stdin.close(); dec.stdout.close()
    if enc.wait() or dec.wait():
        raise RuntimeError("shrink render failed " + str(out))
    tmp.replace(out)
    return speed


def render_overlay(base, src, n, out, x, y, w):
    speed = duration(src) / (n / FPS)
    f = (f"[1:v]setpts=(PTS-STARTPTS)/{speed},fps={FPS},scale={w}:-2:flags=lanczos,tpad=stop_mode=clone:stop_duration=600[v];"
         f"[0:v][v]overlay={x}:{y}:shortest=0[o]")
    run([FF, "-y", "-v", "error", "-i", str(base), "-i", str(ROOT / src), "-filter_complex", f, "-map", "[o]",
         "-frames:v", str(n), *ENC, str(out)])


# ------------------------------------------------------------------ section timelines (times = original recording)
G = gfx
def cues(map_, lst):
    g = G.MapGeom(map_)
    out = []
    for t0, t1, sel, color, label in lst:
        cells = g.select(**sel) if isinstance(sel, dict) else sel
        out.append(dict(t0=t0, t1=t1, cells=cells, color=color, label=label))
    return out


BLUE, ORANGE, GOLD, GREEN, GREY = (90, 175, 245), (245, 140, 60), (255, 214, 92), (140, 230, 140), (225, 225, 225)
D2 = [HD + "deepseek-vs-fable-testmap2/" + f for f in sorted(os.listdir(ROOT / HD / "deepseek-vs-fable-testmap2"))]
D2 += [T + "testmap2-Deepseek-vs-Fable-3199669989.mp4", T + "testmap2-Fable-vs-Deepseek-2291073157.mp4"]
DRAWS = [HD + "draws-testmap2/" + f for f in sorted(os.listdir(ROOT / HD / "draws-testmap2"))]


def both(a, others):
    return [(a, o) for o in others] + [(o, a) for o in others]


SECTIONS = [
 (27, [(None, "video", dict(src=PRE + "2026-12-02 00-38-59.mp4", bg="black"))]),
 (33, [
   (None, "map", dict(map="testmap1", title="地图一", pos="tl", cues=[
       (2.9, 6.0, dict(team=1, utype=["tank"]), BLUE, "蓝方：坦克更多"),
       (6.8, 13.3, dict(team=0), ORANGE, "橙方：初始兵力分散"),
       (17.9, 25.2, dict(terrain=["city"]), GOLD, "城区：每 4 回合回复 1 点生命")])),
   (25.30, "video", dict(src=T + "testmap1-Astra-vs-Sol-531543026.mp4")),
   (50.55, "video", dict(src=T + "testmap1-Fable-vs-Sol-2252500123.mp4")),
   (76.60, "rules", dict(t_title=77.0, t_win=80.3, t_draw=82.2)),
   (86.60, "board", dict(map="testmap1", hl=[dict(t0=89.3, t1=99, name="Sol")])),
   (90.90, "matchup", dict(map="testmap1", hl=[dict(t0=91.3, t1=99, cells=both("Sol", ["Astra", "Opus", "Fable", "Deepseek"]),
                                                     label="Sol：对其他选手发挥稳定")])),
 ]),
 (45, [
   (None, "map", dict(map="testmap2", title="地图二", cues=[
       (6.3, 9.8, dict(terrain=["mountain"]), GREY, "山地：坦克无法通过"),
       (6.3, 9.8, dict(utype=["tank"]), GOLD, "")])),
   (9.80, "grid", dict(srcs=[HD + "astra-beats-sol-testmap2/testmap2-Astra-vs-Sol-2535033256.mp4",
                             HD + "astra-beats-sol-testmap2/testmap2-Sol-vs-Astra-4191534749.mp4",
                             T + "testmap2-Astra-vs-Sol-2975461296.mp4", T + "testmap2-Sol-vs-Astra-198351336.mp4"], cols=2)),
   (33.35, "board", dict(map="testmap2", hl=[dict(t0=37.5, t1=39.7, name="Astra", part="win"), dict(t0=37.5, t1=39.7, name="Sol", part="win"),
                                             dict(t0=40.2, t1=46.0, name="Astra", part="draw")])),
   (46.15, "grid", dict(srcs=D2, cols=4)),
   (53.60, "grid", dict(srcs=DRAWS, cols=2)),
   (68.80, "matchup", dict(map="testmap2", hl=[
       dict(t0=69.6, t1=71.4, cells=both("Astra", ["Deepseek", "Fable"]), label="Astra 对 Deepseek / Fable：平局偏多"),
       dict(t0=71.8, t1=99, cells=[("Deepseek", "Fable"), ("Fable", "Deepseek")], label="Deepseek 与 Fable 之间：全部平局")])),
 ]),
 (46, [
   (None, "map", dict(map="testmap3", title="地图三", cues=[
       (8.7, 11.7, dict(terrain=["road"]), GOLD, "中间公路，其余全是平原")])),
   (11.65, "video", dict(src=T + "testmap3-Astra-vs-Opus-1969433237.mp4")),
   (17.90, "matchup", dict(map="testmap3", hl=[
       dict(t0=21.1, t1=23.1, cells=[("Astra", "Sol"), ("Sol", "Astra")], label="Astra 与 Sol：平分秋色"),
       dict(t0=23.3, t1=99, cells=both("Astra", ["Fable", "Opus", "Deepseek"]) + both("Sol", ["Fable", "Opus", "Deepseek"]),
            label="对其余三位：压倒性优势")])),
   (26.75, "board", dict(map="testmap3", hl=[dict(t0=30.3, t1=34.6, name="Astra"), dict(t0=30.3, t1=34.6, name="Sol"),
                                             dict(t0=36.9, t1=99, name="Fable")])),
 ]),
 (91, [
   (None, "map", dict(map="testmap4", title="地图四", cues=[
       (5.6, 7.6, dict(terrain=["forest"]), GREEN, "森林：拖慢行动，15% 闪避")])),
   (7.45, "shrink", dict(src=T + "testmap4-Sol-vs-Deepseek-3986154684.mp4", at=14.95, map="testmap4",
                         hl=[dict(t0=19.2, t1=21.0, name="Deepseek", part="draw"), dict(t0=21.0, t1=99, name="Deepseek")])),
   (26.80, "video", dict(src=T + "testmap4-Astra-vs-Sol-1015721522.mp4")),
   (48.75, "matchup", dict(map="testmap4", hl=[
       dict(t0=56.5, t1=60.9, cells=both("Astra", ["Deepseek", "Fable", "Opus"]), label="Astra 对其余三位：大量平局"),
       dict(t0=61.0, t1=99, cells=both("Sol", ["Deepseek", "Fable", "Opus"]), label="Sol：虐三小只拿下更多胜场")])),
   (61.95, "board", dict(map="testmap4", hl=[dict(t0=62.0, t1=99, name="Sol"), dict(t0=62.0, t1=99, name="Astra", part="draw")])),
 ]),
 (65, [
   (None, "black", {}),
   (11.75, "map", dict(map="testmap5", title="地图五", fade_in=0.9, title_at=0.9, cues=[
       (16.2, 19.6, dict(team=0, utype=["elite"]), ORANGE, "精锐步兵 : 坦克 ≈ 3 : 2.5"),
       (16.2, 19.6, dict(team=1, utype=["tank"]), BLUE, ""),
       (21.1, 25.0, dict(team=0, utype=["elite"]), ORANGE, "23 个橙方精锐"),
       (21.1, 25.0, dict(team=1, utype=["tank"]), BLUE, "6 辆蓝方坦克"),
       (25.5, 28.5, dict(terrain=["mountain"]), GREY, "坦克被困在山谷之中"),
       (28.6, 33.3, dict(terrain=["road"]), GOLD, "上下公路包抄"),
       (37.9, 43.3, dict(team=0), ORANGE, "橙方优势？")])),
   (43.25, "seq", dict(srcs=[T + f for f in ["testmap5-Sol-vs-Fable-3096539799.mp4", "testmap5-Deepseek-vs-Astra-3385143533.mp4",
                                             "testmap5-Fable-vs-Deepseek-3170190633.mp4", "testmap5-Opus-vs-Fable-1080480809.mp4",
                                             "testmap5-Deepseek-vs-Opus-2124505949.mp4", "testmap5-Sol-vs-Deepseek-2847801773.mp4"]])),
   (90.95, "black", {}),
 ]),
 (76, [
   (None, "board", dict(map="testmap5", reveal=REVEAL5,
                        stat=(5.9, "74 / 400", "橙方获胜对局"))),
   (70.50, "overlay", dict(map="testmap5", src=T + "testmap5-Astra-vs-Sol-3400678829.mp4", hl=[
       dict(t0=72.9, t1=77.6, cells=[("Astra", "Sol")], label="Astra 执橙对 Sol：0 胜"),
       dict(t0=77.9, t1=99, cells=[("Astra", "Opus"), ("Astra", "Fable"), ("Astra", "Deepseek")], label="执橙 60 胜全部来自这三位")])),
   (82.90, "video", dict(src=T + "testmap5-Astra-vs-Opus-1204684652.mp4")),
 ]),
 (84, [
   (None, "final", dict(reveal=REVEALF,
                        portraits=[("Deepseek", REVEALF["Deepseek"], REVEALF["Deepseek"] + 2.6, "single"),
                                   ("Fable", REVEALF["Fable"], REVEALF["Fable"] + 2.6, "single"),
                                   ("Opus", REVEALF["Opus"], REVEALF["Opus"] + 2.6, "single"),
                                   ("Astra", REVEALF["Astra"], REVEALF["Astra"] + 2.6, "left"),
                                   ("Sol", REVEALF["Sol"], REVEALF["Sol"] + 2.6, "right")])),
 ]),
]
EXTRA5 = {n: f"执橙 {w} 胜" for n, w in gfx.orange_wins("testmap5").items()}


def shift_hl(hl, t0):
    return [dict(h, t0=h["t0"] - t0, t1=h["t1"] - t0) for h in hl]


def make_scene(kind, p, t0, dur):
    if kind == "map":
        c = cues(p["map"], [(a - t0, b - t0, s, col, lab) for a, b, s, col, lab in p["cues"]])
        sc = G.MapScene(p["map"], dur, c, title=p.get("title"), fade_in=p.get("fade_in", 0), pos=p.get("pos", "tr"))
        if p.get("title_at"):
            sc.title_delay = p["title_at"]
        return sc
    if kind == "rules":
        return G.ScoringRules(dur, p["t_title"] - t0, p["t_win"] - t0, p["t_draw"] - t0)
    if kind == "board":
        rv = {k: v - t0 for k, v in p["reveal"].items()} if "reveal" in p else None
        st = (p["stat"][0] - t0,) + tuple(p["stat"][1:]) if "stat" in p else None
        extra = EXTRA5 if p["map"] == "testmap5" and rv else None
        return G.map_board(p["map"], dur, reveal=rv, highlights=shift_hl(p.get("hl", []), t0), stat=st, extra=extra)
    if kind in ("matchup", "overlay"):
        return G.MatchupGrid(p["map"], dur, shift_hl(p.get("hl", []), t0), side="right" if kind == "overlay" else "full")
    if kind == "black":
        return G.Black(dur)
    if kind == "final":
        rv = {k: v - t0 for k, v in p["reveal"].items()}
        board = G.total_board(dur, reveal=rv, width=1250)
        return G.WithPortraits(board, [(n, a - t0, b - t0, s) for n, a, b, s in p["portraits"]])
    raise ValueError(kind)


def key(*parts):
    return hashlib.md5(json.dumps(parts, ensure_ascii=False, default=str, sort_keys=True).encode()).hexdigest()[:12]


def plan():
    """-> list of sections with absolute frame layout and the pieces to render."""
    secs = []
    for k, (rec, pieces) in enumerate(SECTIONS):
        a, b = trim(rec)
        nframes = round((b - a) * FPS) + (round(GAP * FPS) if k < len(SECTIONS) - 1 else 0)
        starts = [a] + [p[0] for p in pieces[1:]]
        fr = [round((s - a) * FPS) for s in starts] + [nframes]
        items = []
        for (s, kind, p), f0, f1 in zip(pieces, fr, fr[1:]):
            t0 = a + f0 / FPS
            n = f1 - f0
            items.append(dict(kind=kind, p=p, t0=t0, n=n, out=PIECES / f"{rec}_{f0:05d}_{kind}_{key(rec, kind, p, t0, n, "" if kind in ("video", "grid", "seq") else GFX_VER)}.mp4"))
        secs.append(dict(rec=rec, a=a, b=b, n=nframes, items=items))
    return secs


GFX_VER = hashlib.md5((Path(gfx.__file__).read_bytes())).hexdigest()[:8]


def build_pieces(secs, jobs=6):
    scene_jobs, video_jobs = [], []
    for s in secs:
        for it in s["items"]:
            if it["out"].exists():
                continue
            k, p = it["kind"], it["p"]
            if k in ("video", "grid", "seq", "shrink"):
                video_jobs.append(it)
            else:
                dur = it["n"] / FPS
                sc = make_scene(k, p, it["t0"], dur)
                base = it["out"] if k != "overlay" else it["out"].with_suffix(".base.mp4")
                scene_jobs.append((pickle.dumps(sc), it["n"], base))
    print(f"render {len(scene_jobs)} graphic pieces, {len(video_jobs)} video pieces", flush=True)
    with ProcessPoolExecutor(jobs) as ex:
        for r in ex.map(render_scene, scene_jobs):
            print("  done", Path(r).name, flush=True)
    for it in video_jobs:
        k, p = it["kind"], it["p"]
        if k == "video":
            sp = render_videos("single", [p["src"]], it["n"], it["out"], bg=p.get("bg", "0x29382e"))
        elif k == "grid":
            sp = render_videos("grid", p["srcs"], it["n"], it["out"], cols=p["cols"])
        elif k == "seq":
            sp = render_videos("seq", p["srcs"], it["n"], it["out"])
        elif k == "shrink":
            ts = p["at"] - it["t0"]
            board = G.map_board(p["map"], it["n"] / FPS, highlights=shift_hl(p["hl"], p["at"] + 0.4))
            sp = render_shrink(p["src"], it["n"], it["out"], ts, board)
        print(f"  done {it['out'].name}  speed x{sp:.2f}", flush=True)
    for s in secs:
        for it in s["items"]:
            if it["kind"] == "overlay" and not it["out"].exists():
                render_overlay(it["out"].with_suffix(".base.mp4"), it["p"]["src"], it["n"], it["out"], 40, 270, 900)
                print("  done", it["out"].name, flush=True)


def build_sections(secs):
    outs = []
    for s in secs:
        lst = BUILD / f"sec_{s['rec']}.txt"
        lst.write_text("".join(f"file '{it['out'].as_posix()}'\n" for it in s["items"]), encoding="utf-8")
        out = BUILD / f"sec_{s['rec']}.mp4"
        run([FF, "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(lst),
             "-ss", f"{s['a']:.3f}", "-to", f"{s['b']:.3f}", "-i", str(ROOT / "audio" / f"录音 ({s['rec']}).m4a"),
             "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad",
             "-ac", "2", "-c:a", "aac", "-b:a", "192k", "-t", f"{s['n'] / FPS:.4f}", str(out)])
        outs.append(out)
    return outs


def build_intro():
    out = BUILD / "sec_intro_gap.mp4"
    if not out.exists():
        run([FF, "-y", "-v", "error", "-i", str(ROOT / PRE / "2026-12-01 20-51-59.mp4"),
             "-vf", f"fps={FPS},scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,tpad=stop_mode=clone:stop_duration={GAP}",
             "-af", f"loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000,apad=pad_dur={GAP}", "-ac", "2", "-c:a", "aac", "-b:a", "192k", *ENC, str(out)])
    return out


# ------------------------------------------------------------------ subtitles
def ass_time(t):
    t = max(t, 0); h = int(t // 3600); m = int(t % 3600 // 60); s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"


PUNCT = re.compile(r"[，。、？！：；…（）()\s,.?!:;\"“”|]")


def sub_events(offsets):
    tr = json.loads((BUILD / "transcripts.json").read_text(encoding="utf-8"))
    events = []
    for rec, items in SUBS.items():
        words = [w for s in tr[f"录音 ({rec}).m4a"]["segments"] for w in s["words"]]
        a, b = trim(rec)
        for s, e, text in items:
            ws = [w for w in words if s - 0.05 <= w["start"] <= e]
            ct = []  # char timeline from whisper words
            for w in ws:
                chars = PUNCT.sub("", w["word"]) or "x"
                for k in range(len(chars)):
                    ct.append(w["start"] + (w["end"] - w["start"]) * k / len(chars))
            parts = [x for x in text.split("|") if x.strip()]
            lens = [len(PUNCT.sub("", x)) for x in parts]
            total = sum(lens)
            starts, acc = [], 0
            for L in lens:
                if ct and total:
                    idx = min(len(ct) - 1, round(acc / total * len(ct)))
                    starts.append(ct[idx] if acc else s)
                else:
                    starts.append(s + (e - s) * acc / max(total, 1))
                acc += L
            starts.append(e)
            for k, x in enumerate(parts):
                t0, t1 = max(starts[k], a), min(starts[k + 1], b)
                events.append((offsets[rec] + t0 - a, offsets[rec] + t1 - a, x.strip()))
    for t0, t1, x in INTRO_SUBS:
        events.append((t0, t1, x))
    events.sort()
    # hold each line until the next one if the gap is short
    out = []
    for k, (t0, t1, x) in enumerate(events):
        if k + 1 < len(events) and events[k + 1][0] - t1 < 0.6:
            t1 = events[k + 1][0] - 0.02
        out.append((t0, t1, x))
    return out


def write_ass(events, path):
    head = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,MiSans Demibold,56,&H00FFFFFF,&H00FFFFFF,&H00201812,&H80000000,0,0,0,0,100,100,1,0,1,3.6,1.5,2,80,80,44,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    def clean(x):  # subtitles carry no punctuation: drop it at line ends, turn it into a space inside; keep correction brackets
        x = re.sub(r"[，。、？！：；…,.?!:;“”\"]+", " ", x)
        return re.sub(r" +", " ", x).strip()
    events = [(a, b, clean(x)) for a, b, x in events]
    lines = [f"Dialogue: 0,{ass_time(a)},{ass_time(b)},Default,,0,0,0,,{x}" for a, b, x in events]
    path.write_text(head + "\n".join(lines) + "\n", encoding="utf-8-sig")
    srt = []
    for i, (a, b, x) in enumerate(events, 1):
        f = lambda t: f"{int(t // 3600):02d}:{int(t % 3600 // 60):02d}:{int(t % 60):02d},{int(round(t % 1 * 1000)) % 1000:03d}"
        srt.append(f"{i}\n{f(a)} --> {f(b)}\n{x}\n")
    path.with_suffix(".srt").write_text("\n".join(srt), encoding="utf-8")


def main():
    secs = plan()
    build_pieces(secs, jobs=int(os.environ.get("JOBS", 6)))
    intro = build_intro()
    parts = [intro] + build_sections(secs)
    durs = [float(run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)])) for p in parts]
    offsets, acc = {}, durs[0]
    for s, d in zip(secs, durs[1:]):
        offsets[s["rec"]] = acc
        acc += d
    print("sections", [round(d, 2) for d in durs], "total", round(acc, 1))
    ev = sub_events(offsets)
    fontdir = BUILD / "fonts"; fontdir.mkdir(exist_ok=True)
    for w in ("Demibold", "Medium"):
        dst = fontdir / f"MiSans-{w}.otf"
        if not dst.exists():
            dst.write_bytes((gfx.FONT_DIR / f"MiSans-{w}.otf").read_bytes())
    write_ass(ev, BUILD / "subs.ass")
    (BUILD / "all.txt").write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    final = OUTDIR / "兵棋对抗_成片_v4.mp4"
    r =subprocess.run([FF, "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", "all.txt", "-vf", "subtitles=subs.ass:fontsdir=fonts",
                        "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-c:a", "copy",
                        "-movflags", "+faststart", str(final)], cwd=BUILD, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise RuntimeError(r.stderr[-3000:])
    print("wrote", final)


if __name__ == "__main__":
    main()
