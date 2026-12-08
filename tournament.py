"""
使用的美术：
署名：角色形象设计参考：小叶子XIYZ（B 站）；美术和制作：喵了个猫了个咪了个猫。新形象参考自小叶子XIYZ 的设计，由节目组制作。使用时请写上这两行并附本仓库链接。
角色名里的模型名和公司名属于各自的权利人，只用来说明角色对应哪个模型，不表示这些公司认可或参与本项目。

本次的选手分别是：Fable、Opus、Deepseek、Astra和Sol。她们将进行一对一的兵棋对抗。
我们将进行 2000 场比赛，每场比赛在 5 张地图上进行，每张地图进行 20 轮比赛。每轮比赛的双方选手将交换阵营（橙方和蓝方），并使用不同的随机种子。
每位选手已经写好的脚本，这些脚本将代表这五位选手进行比赛。
"""
import itertools
import json
import os
from pathlib import Path
import random
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parent
SCRIPTS = {
    "Fable": "my_strategy_fable.mjs",
    "Opus": "my_strategy_opus.mjs",
    "Deepseek": "my_strategy_ds.mjs",
    "Astra": "my_strategy_astra.mjs",
    "Sol": "my_strategy_sol.mjs",
}
MAPS = [f"testmap{i}" for i in range(1, 6)]


def schedule():
    seeds = iter(random.SystemRandom().sample(range(2**32), 2000))
    for leg in range(1, 21):
        for board in MAPS:
            for orange, blue in itertools.permutations(SCRIPTS, 2):
                yield dict(map=board, orange=orange, blue=blue, leg=leg, seed=next(seeds))


def play(match, video):
    args = ["node", "battle.mjs", "--match-json", f"maps/{match['map']}.json",
            *(f"tactics/{SCRIPTS[match[side]]}" for side in ("orange", "blue")),
            str(match["seed"])]
    if video:
        args.append(str(video))
    result = subprocess.run(args, cwd=ROOT, stdout=subprocess.PIPE, encoding="utf-8", check=True)
    return json.loads(result.stdout.strip().splitlines()[-1])


def adjudicate(match, failures):
    orange, blue = match["orange"], match["blue"]
    failed = [name for name in (orange, blue) if name in failures]
    if failed:
        winner = "平局" if len(failed) == 2 else (blue if orange in failed else orange)
        reason = "；".join(f"{name} 策略报错" for name in failed)
        return winner, reason
    winner = {0: orange, 1: blue, -1: "平局"}[match["winner"]]
    return winner, f"{match['turns']} 回合"


def main():
    videos = ROOT / "videos"
    videos.mkdir(exist_ok=True)
    failures, matches = {}, []
    with tempfile.TemporaryDirectory(dir=videos, prefix=".tournament-") as tmp:
        work = Path(tmp)
        count = 0
        for number, match in enumerate(schedule(), 1):
            players = [match["orange"], match["blue"]]
            if not any(name in failures for name in players):
                filename = f"{match['map']}-{players[0]}-vs-{players[1]}-{match['seed']}.mp4"
                video = work / filename if match["leg"] == 1 else None
                outcome = play(match, video)
                for error in outcome.get("failures", []):
                    name = players[error["team"]]
                    failures[name] = error["message"]
                    print(f"{name} 第 {error['turn']} 回合报错：{error['message']}", flush=True)
                if "winner" in outcome:
                    match.update(outcome)
                    if video:
                        match["video"] = video
                        count += 1
                        if count % 10 == 0:
                            print(f"已生成 {count} 个视频（计划总数的 {count}%）", flush=True)
            matches.append(match)
            if number <= 100 and number % 10 == 0:
                print(f"视频赛程 {number}%（含判罚跳过）", flush=True)

        # A late strategy error also invalidates its earlier wins and recordings.
        report = work / "result.txt"
        with report.open("w", encoding="utf-8") as output:
            print("场次\t地图\t橙方\t蓝方\t组内场次\t种子\t胜者\t判定", file=output)
            for number, match in enumerate(matches, 1):
                winner, reason = adjudicate(match, failures)
                print(number, match["map"], match["orange"], match["blue"], match["leg"],
                      match["seed"], winner, reason, sep="\t", file=output)
        folder = videos / f"tournament-{uuid.uuid4().hex}"
        folder.mkdir()
        for match in matches:
            if "video" in match and not any(match[s] in failures for s in ("orange", "blue")):
                video = match["video"]
                video.rename(folder / video.name)
        os.replace(report, ROOT / "result.txt")
        print(f"2000 场结果已写入 {ROOT / 'result.txt'}，视频目录为 {folder}")


if __name__ == "__main__":
    main()
