"""Animated graphics for the edit: map callouts, score boards, colour matchup grids, scoring rules, portraits.
Every scene is an object with .render(t) -> PIL.Image (1920x1080 RGB), t in seconds from the scene start."""
import json, math, re
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
W, H, FPS = 1920, 1080, 30
FONT_DIR = Path.home() / "AppData/Local/Microsoft/Windows/Fonts"
PLAYERS = ["Astra", "Sol", "Opus", "Fable", "Deepseek"]
PORTRAIT = {"Opus": "Claude_大_Opus.png", "Fable": "Claude_特大_Fable.png", "Deepseek": "DeepSeek_大.png",
            "Astra": "GPT_大_Astra.png", "Sol": "GPT_小_Sol.png"}
# chart palette (same family as map-score-rankings/*.png)
BG = (246, 248, 251); INK = (27, 42, 63); SUB = (92, 106, 125); GRID = (222, 228, 235)
WIN = (35, 98, 135); DRAW = (236, 178, 74); DRAWTXT = (139, 90, 18); HL = (232, 130, 58)
MAPBG = (41, 56, 46)


@lru_cache(None)
def font(weight, size):
    return ImageFont.truetype(str(FONT_DIR / f"MiSans-{weight}.otf"), size)


def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def ease(x):
    x = clamp(x)
    return 1 - (1 - x) ** 3


def ease_back(x):
    x = clamp(x); c = 1.70158
    return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2


def window(t, t0, t1, fade=0.35):
    """0..1 opacity for something visible during [t0,t1] with fades."""
    if t < t0 or t > t1 + fade:
        return 0.0
    return clamp((t - t0) / fade) * clamp((t1 + fade - t) / fade)


def mix(c1, c2, a):
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * a)) for i in range(3))


def text_center(d, xy, s, f, fill):
    d.text(xy, s, font=f, fill=fill, anchor="mm")


# ------------------------------------------------------------------ data
def load_scores():
    lines = (ROOT / "map-score-rankings/scores.txt").read_text(encoding="utf-8").splitlines()
    per_map = {}
    for ln in lines:
        p = ln.split("\t")
        if len(p) == 10 and p[0].startswith("testmap") and p[1].isdigit() and p[2] in PLAYERS:
            per_map.setdefault(p[0], []).append(dict(rank=int(p[1]), name=p[2], win=int(p[4]), draw=int(p[5]),
                                                    loss=int(p[6]), wpts=int(p[7]), dpts=int(p[8]), total=int(p[9])))
    return per_map


def load_results():
    rows = []
    for ln in (ROOT / "result.txt").read_text(encoding="utf-8").splitlines()[1:]:
        p = ln.split("\t")
        if len(p) >= 7:
            rows.append(dict(map=p[1], orange=p[2], blue=p[3], winner=p[6]))
    return rows


SCORES = load_scores()
RESULTS = load_results()


def total_scores():
    tot = {n: dict(name=n, wpts=0, dpts=0, total=0, win=0, draw=0) for n in PLAYERS}
    for m in SCORES.values():
        for r in m:
            for k in ("wpts", "dpts", "total", "win", "draw"):
                tot[r["name"]][k] += r[k]
    rows = sorted(tot.values(), key=lambda r: -r["total"])
    for i, r in enumerate(rows):
        r["rank"] = i + 1
    return rows


def matchup(mapname):
    """(orange, blue) -> [orange wins, draws, blue wins]"""
    m = {}
    for r in RESULTS:
        if r["map"] != mapname:
            continue
        c = m.setdefault((r["orange"], r["blue"]), [0, 0, 0])
        c[0 if r["winner"] == r["orange"] else 2 if r["winner"] == r["blue"] else 1] += 1
    return m


def orange_wins(mapname):
    w = {n: 0 for n in PLAYERS}
    for r in RESULTS:
        if r["map"] == mapname and r["winner"] == r["orange"]:
            w[r["orange"]] += 1
    return w


# ------------------------------------------------------------------ portraits
@lru_cache(None)
def portrait(name):
    im = Image.open(ROOT / "characters" / PORTRAIT[name]).convert("RGBA")
    return im.crop(im.getchannel("A").point(lambda a: 255 if a > 20 else 0).getbbox())


@lru_cache(None)
def avatar(name, size):
    """Circular head crop, same head positions as video.mjs."""
    pos = {"Opus": (833, 110), "Fable": (838, 112), "Deepseek": (830, 120), "Astra": (836, 112), "Sol": (834, 125)}[name]
    im = Image.open(ROOT / "characters" / PORTRAIT[name]).convert("RGBA")
    x, y = pos
    im = im.crop((x - 110, y - 110, x + 110, y + 110)).resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
    mask = mask.resize((size, size), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bgc = Image.new("RGBA", (size, size), (225, 231, 238, 255))
    bgc.alpha_composite(im)
    out.paste(bgc, (0, 0), mask)
    return out


# ------------------------------------------------------------------ map scene
TERRAIN = {".": "plain", "=": "road", "F": "forest", "C": "city", "M": "mountain"}


class MapGeom:
    R = 29
    SP = math.sqrt(3) * 29

    def __init__(self, mapname):
        j = json.loads((ROOT / "maps" / f"{mapname}.json").read_text(encoding="utf-8"))
        rows = j["terrain"]
        self.rows, self.cols = len(rows), len(rows[0])
        self.terrain = [TERRAIN.get(ch, "plain") for r in rows for ch in r]
        self.units = j["units"]
        w = self.SP * (self.cols + (0.5 if self.rows > 1 else 0))
        h = self.R * (2 + 1.5 * (self.rows - 1))
        self.scale = min(1, (880 - 56) / w, 424 / h)
        self.ox = (880 - (w - self.SP) * self.scale) / 2
        self.oy = 277 - (h / 2 - self.R) * self.scale

    def center(self, i):  # in initial-maps/*.png pixels (2x of the 880x544 video)
        row, col = divmod(i, self.cols)
        x = self.SP * (col + (row % 2) / 2)
        y = row * 1.5 * self.R
        return 2 * (self.ox + x * self.scale), 2 * (self.oy + y * self.scale)

    def hexagon(self, i, grow=1.0):
        cx, cy = self.center(i)
        r = 2 * self.R * self.scale * grow
        return [(cx + r * math.cos(k * math.pi / 3 - math.pi / 2), cy + r * math.sin(k * math.pi / 3 - math.pi / 2)) for k in range(6)]

    def select(self, terrain=None, team=None, utype=None):
        if terrain:
            return [i for i, t in enumerate(self.terrain) if t in terrain]
        return [u["pos"] for u in self.units if (team is None or u["team"] == team) and (utype is None or u["type"] in utype)]


TEAM_COL = {0: (238, 128, 52), 1: (80, 160, 230)}


class MapScene:
    """Initial map with slow push-in, pulsing hex highlights + callout labels, optional title card and fades.
    cues: list of dict(t0, t1, cells, color, label)"""

    def __init__(self, mapname, dur, cues=(), title=None, fade_in=0.0, zoom=0.07, focus=None, pos="tr"):
        self.g = MapGeom(mapname)
        self.base = Image.open(ROOT / "initial-maps" / f"{mapname}.png").convert("RGB")
        ImageDraw.Draw(self.base).rectangle((0, 0, self.base.width, 100), fill=MAPBG)  # drop the "第 0 回合" header
        self.pos = pos
        self.dur, self.cues, self.title, self.fade_in, self.zoom = dur, list(cues), title, fade_in, zoom
        self.focus = focus or (880, 560)

    def render(self, t):
        img = self.base.copy().convert("RGBA")
        ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(ov)
        labels = []
        for c in self.cues:
            a = window(t, c["t0"], c["t1"], 0.4)
            if a <= 0:
                continue
            pulse = 0.65 + 0.35 * math.sin((t - c["t0"]) * 5)
            col = c.get("color", (255, 215, 90))
            pop = ease_back((t - c["t0"]) / 0.45)
            for i in c["cells"]:
                poly = self.g.hexagon(i, 0.96 * (0.6 + 0.4 * pop))
                d.polygon(poly, fill=col + (int(70 * a * pulse),))
                d.line(poly + [poly[0]], fill=col + (int(255 * a),), width=6, joint="curve")
            if c.get("label"):
                labels.append((c["label"], col, a))
        img.alpha_composite(ov)
        # slow push-in
        z = 1 + self.zoom * ease(t / max(self.dur, 0.01))
        cw, ch = self.base.width / z, self.base.height / z
        fx, fy = self.focus
        x0 = clamp(fx - cw / 2, 0, self.base.width - cw); y0 = clamp(fy - ch / 2, 0, self.base.height - ch)
        img = img.convert("RGB").resize((1747, 1080), Image.LANCZOS, box=(x0, y0, x0 + cw, y0 + ch))
        frame = Image.new("RGB", (W, H), MAPBG)
        frame.paste(img, ((W - 1747) // 2, 0))
        frame = frame.convert("RGBA")
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
        y = 40 if self.pos[0] == "t" else 860 - 92 * (len(labels) - 1)
        for s, col, a in labels:  # callouts
            f = font("Demibold", 40)
            tw = d.textlength(s, font=f)
            if self.pos[1] == "r":
                x1 = W - 90; x0 = x1 - tw - 60
            else:
                x0 = 90; x1 = x0 + tw + 60
            dx = (1 - ease(a)) * 40
            d.rounded_rectangle((x0 + dx, y, x1 + dx, y + 74), 16, fill=(20, 30, 24, int(225 * a)))
            d.rounded_rectangle((x0 + dx, y, x0 + dx + 10, y + 74), 4, fill=col + (int(255 * a),))
            d.text((x0 + dx + 34, y + 37), s, font=f, fill=(245, 245, 235, int(255 * a)), anchor="lm")
            y += 92
        if self.title:
            tt = t - getattr(self, "title_delay", 0.0)
            a = 0.0 if tt < 0 else window(tt, 0.0, 2.2, 0.5) if tt > 0.3 else clamp(tt / 0.3)
            if a > 0:
                f = font("Heavy", 96)
                d.rectangle((0, 420, W, 640), fill=(18, 26, 21, int(215 * a)))
                d.text((W / 2, 530 - (1 - ease(a)) * 20), self.title, font=f, fill=(255, 236, 190, int(255 * a)), anchor="mm")
        frame.alpha_composite(ov)
        frame = frame.convert("RGB")
        if self.fade_in and t < self.fade_in:
            frame = Image.blend(Image.new("RGB", (W, H)), frame, ease(t / self.fade_in))
        return frame


# ------------------------------------------------------------------ score board
class ScoreBoard:
    """rows: list of dict(rank,name,wpts,dpts,total); mode 'grow' (all bars grow from t=0.2) or reveal by per-rank times.
    highlights: list of dict(t0,t1,name,part in {'row','win','draw','total'})"""

    def __init__(self, rows, dur, title, subtitle, axis_max, axis_step, reveal=None, highlights=(), width=W,
                 extra=None, stat=None, blank_hint=True):
        self.rows = sorted(rows, key=lambda r: r["rank"])
        self.dur, self.title, self.subtitle = dur, title, subtitle
        self.amax, self.astep = axis_max, axis_step
        self.reveal = reveal  # {name: t}
        self.hls = list(highlights)
        self.width = width
        self.extra = extra or {}  # name -> small note shown after reveal
        self.stat = stat  # (t, big text, small text)

    def _shown(self, name, t):
        if self.reveal is None:
            i = [r["name"] for r in self.rows].index(name)
            return t - 0.25 - 0.12 * i
        return t - self.reveal[name] if name in self.reveal else -1

    def render(self, t):
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img, "RGBA")
        sc = self.width / W
        L = 110; Rx = self.width - 90
        intro = ease(t / 0.5)
        d.rectangle((L, 70, L + 70, 78), fill=WIN)
        d.text((L, 100 + (1 - intro) * 12), self.title, font=font("Heavy", int(72 if sc > .8 else 62)), fill=INK + (int(255 * intro),))
        d.text((L, 200), self.subtitle, font=font("Regular", 30), fill=SUB)
        # legend
        d.rectangle((L, 262, L + 26, 288), fill=WIN); d.text((L + 40, 275), "胜场积分", font=font("Regular", 28), fill=SUB, anchor="lm")
        d.rectangle((L + 200, 262, L + 226, 288), fill=DRAW); d.text((L + 240, 275), "平局积分", font=font("Regular", 28), fill=SUB, anchor="lm")
        # columns
        wide = sc > .8
        bx0 = L + 360; bx1 = Rx - 480 if wide else Rx - 190
        cw, cd, ctot = (Rx - 330, Rx - 180, Rx) if wide else (-999, -999, Rx)
        hy = 345
        f_h = font("Regular", 26)
        d.text((L, hy), "名次", font=f_h, fill=SUB, anchor="lm"); d.text((L + 100, hy), "选手", font=f_h, fill=SUB, anchor="lm")
        if wide:
            d.text((cw, hy), "胜场积分", font=f_h, fill=SUB, anchor="rm"); d.text((cd, hy), "平局积分", font=f_h, fill=SUB, anchor="rm")
        d.text((ctot, hy), "总分", font=f_h, fill=SUB, anchor="rm")
        top, rh = 375, 102
        bot = top + rh * 5
        for k in range(0, self.amax + 1, self.astep):
            x = bx0 + (bx1 - bx0) * k / self.amax
            d.line((x, top - 10, x, bot), fill=GRID, width=2)
            d.text((x, bot + 28), f"{k:,}", font=font("Regular", 26), fill=SUB, anchor="mm")
        for i, r in enumerate(self.rows):
            y = top + rh * i + rh / 2
            s = self._shown(r["name"], t)
            # highlights
            for h in self.hls:
                a = window(t, h["t0"], h["t1"], 0.3)
                if a > 0 and h["name"] == r["name"]:
                    if h.get("part", "row") == "row":
                        d.rounded_rectangle((L - 30, y - rh / 2 + 6, Rx + 30, y + rh / 2 - 6), 18, fill=HL + (int(40 * a),), outline=HL + (int(255 * a),), width=4)
            d.text((L + 8, y), str(r["rank"]), font=font("Regular", 38), fill=SUB, anchor="lm")
            if s < 0:
                if self.reveal is not None:
                    d.text((L + 100, y), "？？？", font=font("Bold", 40), fill=(180, 188, 199), anchor="lm")
                    d.rounded_rectangle((bx0, y - 30, bx0 + 60, y + 30), 6, fill=(232, 236, 241))
                    d.text((ctot, y), "—", font=font("Bold", 46), fill=(180, 188, 199), anchor="rm")
                continue
            a = ease(s / 0.4)
            g = ease(s / 1.2)  # bar growth & counting
            nm_col = INK
            d.text((L + 100 + (1 - a) * 30, y), r["name"], font=font("Bold", 46), fill=nm_col + (int(255 * a),), anchor="lm")
            if r["name"] in self.extra:
                d.text((L + 100, y + 38), self.extra[r["name"]], font=font("Medium", 24), fill=HL + (int(255 * a),), anchor="lm")
            xw = bx0 + (bx1 - bx0) * r["wpts"] / self.amax * g
            xd = xw + (bx1 - bx0) * r["dpts"] / self.amax * g
            d.rectangle((bx0, y - 30, xw, y + 30), fill=WIN)
            if xd > xw + 0.5:
                d.rectangle((xw, y - 30, xd, y + 30), fill=DRAW)
            for h in self.hls:
                ha = window(t, h["t0"], h["t1"], 0.3)
                if ha > 0 and h["name"] == r["name"] and h.get("part") in ("win", "draw"):
                    x0, x1 = (bx0, xw) if h["part"] == "win" else (xw, xd)
                    pul = 0.6 + 0.4 * math.sin((t - h["t0"]) * 6)
                    d.rectangle((x0 - 6, y - 38, x1 + 6, y + 38), outline=HL + (int(255 * ha * pul),), width=6)
                    col = WIN if h["part"] == "win" else DRAWTXT
                    cx = cw if h["part"] == "win" else cd
                    if wide:
                        d.rounded_rectangle((cx - 120, y - 32, cx + 14, y + 32), 10, outline=HL + (int(255 * ha),), width=4)
            if wide:
                d.text((cw, y), f"{round(r['wpts'] * g):,}", font=font("Regular", 38), fill=WIN, anchor="rm")
                d.text((cd, y), f"{round(r['dpts'] * g):,}", font=font("Regular", 38), fill=DRAWTXT, anchor="rm")
            pop = ease_back((s - 0.9) / 0.5) if s > 0.9 else 0
            fsz = int(50 + 10 * (1 - abs(1 - pop)))
            d.text((ctot, y), f"{round(r['total'] * g):,}", font=font("Heavy", fsz), fill=INK, anchor="rm")
        if self.stat:
            ts, big, small = self.stat
            a = ease((t - ts) / 0.5)
            if a > 0:
                x1 = self.width - 90; x0 = x1 - 470
                d.rounded_rectangle((x0, 80 - (1 - a) * 20, x1, 240 - (1 - a) * 20), 20, fill=(255, 255, 255, int(255 * a)), outline=(226, 232, 239, int(255 * a)), width=3)
                d.text((x0 + 30, 120 - (1 - a) * 20), small, font=font("Medium", 28), fill=SUB + (int(255 * a),), anchor="lm")
                d.text((x0 + 30, 185 - (1 - a) * 20), big, font=font("Heavy", 64), fill=HL + (int(255 * a),), anchor="lm")
        return img


def map_board(mapname, dur, **kw):
    n = int(mapname[-1])
    return ScoreBoard(SCORES[mapname], dur, f"地图 {n} · 选手积分排名", "400 场对局 · 每位选手出战 160 场 · 胜 3 分 / 平 1 分 / 负 0 分",
                      480, 120, **kw)


def total_board(dur, **kw):
    return ScoreBoard(total_scores(), dur, "五张地图 · 总积分排名", "2,000 场对局 · 每位选手出战 800 场 · 胜 3 分 / 平 1 分 / 负 0 分",
                      2000, 500, **kw)


# ------------------------------------------------------------------ matchup grid
STOPS = [(-1.0, (42, 68, 160)), (-0.6, (72, 120, 200)), (-0.3, (117, 185, 220)), (0.0, (160, 218, 178)),
         (0.3, (214, 228, 140)), (0.6, (243, 196, 98)), (1.0, (232, 130, 58))]


def diverge(v):
    v = clamp(v, -1, 1)
    for (a, ca), (b, cb) in zip(STOPS, STOPS[1:]):
        if v <= b:
            return mix(ca, cb, (v - a) / (b - a))
    return STOPS[-1][1]


class MatchupGrid:
    """5x5 colour matchup for one map, rows = orange, cols = blue, both ordered by THIS map's ranking.
    highlights: dict(t0,t1,cells=[(orange,blue),...], label)"""

    def __init__(self, mapname, dur, highlights=(), side="full"):
        self.map = mapname
        self.order = [r["name"] for r in sorted(SCORES[mapname], key=lambda r: r["rank"])]
        self.m = matchup(mapname)
        self.dur, self.hls, self.side = dur, list(highlights), side

    def render(self, t):
        img = Image.new("RGB", (W, H), (250, 249, 246))
        d = ImageDraw.Draw(img, "RGBA")
        n = int(self.map[-1])
        cell = 118 if self.side == "full" else 112
        if self.side == "full":
            gx, gy, tx = 560, 300, 110
        else:  # right half, leaves room on the left for a video inset
            gx, gy, tx = 1200, 330, 1040
        intro = ease(t / 0.5)
        d.text((tx, 70 + (1 - intro) * 12), f"地图 {n} · 执色对战结果", font=font("Heavy", 64 if self.side == "full" else 52), fill=(24, 44, 52, int(255 * intro)))
        d.text((tx, 160), "行 = 橙方　列 = 蓝方　每格 20 场：橙胜 / 平局 / 蓝胜", font=font("Regular", 28 if self.side == "full" else 24), fill=SUB)
        d.text((tx, 205), "选手按本图积分排名排序", font=font("Regular", 24 if self.side == "full" else 22), fill=(140, 150, 160))
        # axis labels
        d.text((gx + cell * 2.5, gy - 70), "蓝方 →", font=font("Medium", 28), fill=(72, 120, 200), anchor="mm")
        d.text((gx - 175, gy - 30), "橙方 ↓", font=font("Medium", 28), fill=(232, 130, 58), anchor="mm")
        active = [h for h in self.hls if window(t, h["t0"], h["t1"], 0.35) > 0]
        hl_cells = {}
        for h in active:
            a = window(t, h["t0"], h["t1"], 0.35)
            for c in h["cells"]:
                hl_cells[c] = max(hl_cells.get(c, 0), a)
        dim = max([window(t, h["t0"], h["t1"], 0.35) for h in active], default=0)
        for j, b in enumerate(self.order):
            d.text((gx + cell * j + cell / 2, gy - 25), b, font=font("Medium", 26), fill=INK, anchor="mm")
        for i, o in enumerate(self.order):
            d.text((gx - 18, gy + cell * i + cell / 2), o, font=font("Medium", 28), fill=INK, anchor="rm")
            for j, b in enumerate(self.order):
                k = i + j
                s = ease_back((t - 0.15 - 0.05 * k) / 0.35)
                if s <= 0:
                    continue
                x, y = gx + cell * j, gy + cell * i
                inset = (1 - clamp(s)) * (cell / 2 - 6) + 3
                if o == b:
                    col, txt = (233, 232, 227), "—"
                else:
                    ow, dr, bw = self.m.get((o, b), [0, 0, 0])
                    col, txt = diverge((ow - bw) / 20), f"{ow}/{dr}/{bw}"
                ha = hl_cells.get((o, b), 0)
                if dim and not ha:
                    col = mix(col, (250, 249, 246), 0.72 * dim)
                d.rectangle((x + inset, y + inset, x + cell - inset, y + cell - inset), fill=col)
                if s > 0.6:
                    lum = 0.299 * col[0] + 0.587 * col[1] + 0.114 * col[2]
                    tc = (255, 255, 255) if lum < 140 else (30, 40, 45)
                    if dim and not ha:
                        tc = mix(tc, (200, 200, 200), 0.6 * dim)
                    d.text((x + cell / 2, y + cell / 2), txt, font=font("Medium", 30 if self.side == "full" else 26), fill=tc, anchor="mm")
                if ha:
                    pul = 0.7 + 0.3 * math.sin(t * 6)
                    d.rectangle((x + 1, y + 1, x + cell - 1, y + cell - 1), outline=(20, 20, 20, int(255 * ha * pul)), width=7)
        # side panel: this map's ranking
        if self.side == "full":
            px = gx + cell * 5 + 120
            d.text((px, gy - 25), "本图积分", font=font("Bold", 34), fill=(24, 44, 52), anchor="lm")
            for i, r in enumerate(sorted(SCORES[self.map], key=lambda r: r["rank"])):
                yy = gy + cell * i + cell / 2
                a = ease((t - 0.5 - 0.1 * i) / 0.4)
                d.text((px, yy), f"{r['rank']}  {r['name']}", font=font("Medium", 32), fill=INK + (int(255 * a),), anchor="lm")
                d.text((px + 420, yy), f"{r['total']}", font=font("Heavy", 40), fill=INK + (int(255 * a),), anchor="rm")
                d.text((px, yy + 38), f"{r['win']} 胜 {r['draw']} 平 {r['loss']} 负", font=font("Regular", 22), fill=SUB + (int(255 * a),), anchor="lm")
        # labels of highlights
        for h in active:
            if h.get("label"):
                a = window(t, h["t0"], h["t1"], 0.35)
                f = font("Demibold", 36)
                tw = d.textlength(h["label"], font=f)
                if self.side == "full":
                    yy = gy + cell * 5 + 22; x0 = gx + cell * 2.5 - tw / 2 - 30
                else:
                    yy = 170; x0 = 40
                d.rounded_rectangle((x0, yy, x0 + tw + 60, yy + 64), 14, fill=(24, 44, 52, int(235 * a)))
                d.text((x0 + 30, yy + 32), h["label"], font=f, fill=(255, 240, 210, int(255 * a)), anchor="lm")
        # colour legend
        lx, ly = (W - 110 - 300, 190) if self.side == "full" else (gx + cell * 2.5 - 150, gy + cell * 5 + 18)
        for k in range(300):
            d.line((lx + k, ly, lx + k, ly + 14), fill=diverge(k / 299 * 2 - 1))
        d.text((lx, ly + 34), "蓝方 +20", font=font("Regular", 22), fill=SUB, anchor="lm")
        d.text((lx + 150, ly + 34), "持平", font=font("Regular", 22), fill=SUB, anchor="mm")
        d.text((lx + 300, ly + 34), "橙方 +20", font=font("Regular", 22), fill=SUB, anchor="rm")
        return img


# ------------------------------------------------------------------ scoring rules
class ScoringRules:
    def __init__(self, dur, t_title, t_win, t_draw):
        self.dur, self.tt, self.tw, self.td = dur, t_title, t_win, t_draw

    def card(self, d, x, y, w, h, a, head, pts, note, col):
        if a <= 0:
            return
        dy = (1 - ease(a)) * 40
        d.rounded_rectangle((x, y + dy, x + w, y + h + dy), 28, fill=(255, 255, 255, int(255 * a)), outline=col + (int(255 * a),), width=5)
        d.rounded_rectangle((x, y + dy, x + w, y + 90 + dy), 28, fill=col + (int(255 * a),))
        d.rectangle((x, y + 60 + dy, x + w, y + 90 + dy), fill=col + (int(255 * a),))
        d.text((x + w / 2, y + 47 + dy), head, font=font("Bold", 44), fill=(255, 255, 255, int(255 * a)), anchor="mm")
        d.text((x + w / 2, y + 230 + dy), pts, font=font("Heavy", 120), fill=col + (int(255 * a),), anchor="mm")
        d.text((x + w / 2, y + 360 + dy), note, font=font("Medium", 32), fill=SUB + (int(255 * a),), anchor="mm")

    def render(self, t):
        img = Image.new("RGB", (W, H), BG)
        d = ImageDraw.Draw(img, "RGBA")
        a = ease((t - self.tt) / 0.5)
        d.rectangle((110, 70, 180, 78), fill=WIN)
        d.text((110, 100 + (1 - a) * 12), "计分方法", font=font("Heavy", 72), fill=INK + (int(255 * a),))
        d.text((110, 200), "每张地图 400 场对局，每位选手出战 160 场，按积分排名", font=font("Regular", 30), fill=SUB + (int(255 * a),))
        w, h, y = 460, 420, 360
        xs = [W / 2 - w * 1.5 - 60, W / 2 - w / 2, W / 2 + w / 2 + 60]
        self.card(d, xs[0], y, w, h, ease((t - self.tw) / 0.45), "胜", "+3", "获胜方得 3 分", WIN)
        self.card(d, xs[1], y, w, h, ease((t - self.td) / 0.45), "平", "+1", "双方各得 1 分", DRAW)
        self.card(d, xs[2], y, w, h, ease((t - self.td - 0.6) / 0.45), "负", "0", "失败方不得分", (150, 160, 172))
        return img


# ------------------------------------------------------------------ helpers
class Black:
    def __init__(self, dur):
        self.dur = dur

    def render(self, t):
        return Image.new("RGB", (W, H))


class WithPortraits:
    """Wraps a scene; shows character art on the right, drifting right, fading in/out.
    shows: list of (name, t0, t1, slot) where slot in {'single','left','right'}"""

    def __init__(self, scene, shows):
        self.scene, self.shows, self.dur = scene, shows, scene.dur

    def render(self, t):
        img = self.scene.render(t).convert("RGBA")
        for name, t0, t1, slot in self.shows:
            a = window(t, t0, t1, 0.6)
            if a <= 0:
                continue
            p = portrait(name)
            hgt = 1000 if slot == "single" else 900
            p = p.resize((int(p.width * hgt / p.height), hgt), Image.LANCZOS)
            drift = (t - t0) * 9  # slow move to the right
            cx = {"single": 1640, "left": 1500, "right": 1760}[slot] + drift - 40
            x = int(cx - p.width / 2); y = H - hgt - 20
            if a < 1:
                al = p.getchannel("A").point(lambda v: int(v * a))
                p.putalpha(al)
            img.alpha_composite(p, (x, y))
        return img.convert("RGB")
