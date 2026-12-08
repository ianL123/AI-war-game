"""Re-render every recorded match at 2x (1760x1088) into videos/hd/<same folder>/<same name>,
replaying the same map, scripts and seed. Checks each new file has the same length as the old one."""
import os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FFPROBE = str(Path.home() / "AppData/Local/Microsoft/WinGet/Packages/Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe/ffmpeg-9.1-full_build/bin/ffprobe.exe")
SCRIPTS = {"Fable": "my_strategy_fable.mjs", "Opus": "my_strategy_opus.mjs", "Deepseek": "my_strategy_ds.mjs",
           "Astra": "my_strategy_astra.mjs", "Sol": "my_strategy_sol.mjs"}
FOLDERS = ["tournament-2d99dbac88c24ce8abde90611ba9a04b", "astra-beats-sol-testmap2", "deepseek-vs-fable-testmap2", "draws-testmap2"]


def dur(p):
    return float(subprocess.run([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)],
                                capture_output=True, text=True).stdout)


def job(src):
    m = re.match(r"(testmap\d)-(\w+)-vs-(\w+)-(\d+)\.mp4$", src.name)
    mp, o, b, seed = m.groups()
    out = ROOT / "videos" / "hd" / src.parent.name / src.name
    if out.exists():
        return src.name, "cached", abs(dur(out) - dur(src)) < 0.05
    out.parent.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(["node", "battle.mjs", "--match-json", f"maps/{mp}.json", f"tactics/{SCRIPTS[o]}", f"tactics/{SCRIPTS[b]}",
                        seed, str(out)], cwd=ROOT, capture_output=True, text=True, encoding="utf-8",
                       env=dict(os.environ, WARGAME_VIDEO_SCALE="2"))
    return src.name, r.stdout.strip().splitlines()[-1] if r.stdout.strip() else r.stderr[-300:], out.exists() and abs(dur(out) - dur(src)) < 0.05


srcs = [p for f in FOLDERS for p in sorted((ROOT / "videos" / f).glob("*.mp4"))]
bad = []
with ThreadPoolExecutor(int(sys.argv[1]) if len(sys.argv) > 1 else 6) as ex:
    for i, (name, res, ok) in enumerate(ex.map(job, srcs), 1):
        print(f"[{i}/{len(srcs)}] {'OK ' if ok else 'BAD'} {name} {res}", flush=True)
        if not ok:
            bad.append(name)
print("mismatched:", bad)
