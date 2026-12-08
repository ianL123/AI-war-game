import {mkdir, readFile, rename, rm} from 'node:fs/promises';
import {join, parse, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {randomInt, randomUUID} from 'node:crypto';
import {seededRandom} from './random.mjs';
import {newGame, snapshot, applyOrder, tick, ATTRITION_START} from './game.mjs';
import {startPlayer} from './player.mjs';
import {openVideo} from './video.mjs';

const help = `运行：node battle.mjs <地图.json> <橙方.mjs> <蓝方.mjs>
示例：node battle.mjs map.json advance.mjs hold.mjs
地图：terrain 为等宽的非空地形行；. 平原、F 林地、M 山地、= 公路、C 城市。
units 按创建顺序列出 {team, type, pos}。team 为 0 或 1；type 为 infantry、elite 或 tank。
格子从左到右、从上到下从 0 开始编号。可用 maxTurns 指定回合上限，默认 3000，达到上限记为平局。
从第 ${ATTRITION_START} 回合起，所有单位每回合额外失去 1 点生命。攻击与扣血一起结算，全灭判平，城市仅治疗存活单位。
策略：默认导出 decide(state)，返回 [{unit: 单位ID, target: 格子编号}]，可使用 async。单次决策限时 5 秒。
state 含 team、turn（已结算回合数）、turnMs、cols、rows、terrain、units 和上一轮的 orderErrors。
每个单位含 id、team、type、pos、hp、ap、facing、target。敌方移动目标不可见。
target 为 null 或单位当前格会取消移动，空数组会保留已有计划。不可达等指令错误会在下轮反馈。
输出：项目的 videos 文件夹内新建 MP4，文件名依次列出橙方、蓝方。每回合 0.2 秒，结算状态连续显示 6 帧，30 fps。`;

export async function battle(mapPath, scripts, seed, output) {
  const map = JSON.parse((await readFile(mapPath, 'utf8')).replace(/^\uFEFF/, ''));
  const game = newGame(map);
  const maxTurns = map.maxTurns ?? 3000;
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1) throw Error('maxTurns 应为正整数');
  const random = seededRandom(seed);
  const errors = [[], []], players = [];
  const partial = output && output + '.partial';
  let video;
  try {
    for (const [team, script] of scripts.entries()) {
      players.push(startPlayer(pathToFileURL(resolve(script)).href, (seed ^ [0x13579bdf, 0x2468ace0][team]) >>> 0, {cols:game.cols, rows:game.rows}));
    }
    while (game.winner === null && game.turn < maxTurns) {
      const decisions = await Promise.allSettled(players.map((p, team) =>
        p.decide({...snapshot(game, team), orderErrors:errors[team]})));
      const failures = decisions.flatMap((d, team) => d.status === 'rejected'
        ? [{team, message:d.reason.message, turn:game.turn + 1}] : []);
      if (failures.length) return {failures};
      if (output && !video) {
        video = await openVideo(partial, game, scripts, seed);
        await video.frame(game, 'intro', 5);
      }
      for (const [team, decision] of decisions.entries()) {
        errors[team] = [];
        for (const [index, order] of decision.value.entries()) {
          const message = applyOrder(game, team, order);
          if (message) errors[team].push({index, message});
        }
      }
      tick(game, random);
      await video?.frame(game);
    }
    if (video) {
      await video.frame(game, 'result', 15);
      await video.finish();
      await rename(partial, output);
    }
    return {winner:game.winner ?? -1, turns:game.turn};
  } finally {
    await Promise.all(players.map(player => player.close()));
    await video?.close();
    if (partial) await rm(partial, {force:true});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--match-json' && [5,6].includes(args.length)) {
      const [, map, orange, blue, seed, output] = args;
      console.log(JSON.stringify(await battle(map, [orange, blue], Number(seed), output)));
    } else if (args.length === 3) {
      const [map, ...scripts] = args;
      const seed = randomInt(2 ** 32);
      const dir = fileURLToPath(new URL('./videos/', import.meta.url));
      await mkdir(dir, {recursive:true});
      const output = join(dir, scripts.map(s => parse(s).name.slice(0,45)).join('-vs-') + '-' + randomUUID() + '.mp4');
      const result = await battle(map, scripts, seed, output);
      if (result.failures) throw Error(result.failures.map(f => scripts[f.team] + ' 第 ' + f.turn + ' 回合：' + f.message).join('\n'));
      console.log((['橙方胜','蓝方胜'][result.winner] ?? '平局') + ' · ' + result.turns + ' 回合 · 种子 ' + seed + '\n' + output);
    } else {
      console.log(help);
      if (args.length !== 1 || args[0] !== '--help') process.exitCode = 1;
    }
  } catch (error) {console.error('对战失败：' + error.message); process.exitCode = 1;}
}
