// 自包含的实时兵棋策略：只使用 decide(state)，不依赖工程内其他文件。
//
// 打法要点：
//  1) 全军抱团：行动点在待机时攒满，行军时快单位等慢单位，避免添油战术被各个击破；
//  2) 防守反击：先在出生点附近列阵，让对手先进入接触圈，用满行动点和局部兵力优势换血
//     （移动当回合不能攻击，进攻方接触后才会挨打，防守方天然占便宜）；
//  3) 城市守备：留一名 12 生命单位驻守城市回血。301 回合起每回合 -1 生命、城市每 4 回合 +1，
//     约等于多活 3 回合；对手没有回血单位时，消耗战必定先崩；
//  4) 消耗战推演决定进退：比较双方"最大生命 + 城市回血"的有效血量，我方更高就守住等赢；
//     更低则必须主动进攻；完全同血时没有回血就打平，有回血则抢攻破局；
//  5) 进攻时抱团推进，集中火力打残血/高威胁目标，尽量从非正面方向攻击（少 1 点减伤）；
//  6) 残局追杀：对方单位很少或我方兵力明显占优时全军压上，避免被对方回血单位拖成平局。

const DIRS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]];
let SIZE, AX, NB, DIST;
function initBoard(cols, rows) {
  SIZE = cols * rows;
  AX = Array.from({length: SIZE}, (_, i) => {
    const r = Math.floor(i / cols);
    return [i % cols - Math.floor(r / 2), r];
  });
  NB = AX.map(([q, r]) => DIRS.map(([dq, dr]) => {
    const y = r + dr, x = q + dq + Math.floor(y / 2);
    return y >= 0 && y < rows && x >= 0 && x < cols ? y * cols + x : -1;
  }));
  DIST = AX.map(([aq, ar]) => AX.map(([bq, br]) => {
    const dq = aq - bq, dr = ar - br;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  }));
}

const TYPE = {
  infantry: {maxAP: 15, maxHP: 10, attackCost: 6, power: 2, soft: true, armor: false, move: '普通', value: 1},
  elite: {maxAP: 18, maxHP: 12, attackCost: 6, power: 3, soft: true, armor: false, move: '普通', value: 2},
  tank: {maxAP: 10, maxHP: 12, attackCost: 8, power: 4, soft: false, armor: true, move: '履带', value: 2.4}
};
const TILE = {
  plain: {普通: [8, 12, 16], 履带: [3, 4, 4]},
  forest: {普通: [10, 15, 20], 履带: [6, 9, 10], miss: 0.15},
  mountain: {普通: [10, 15, 25], 履带: [12, 15, 18]},
  road: {普通: [6, 10, 12], 履带: [2, 3, 3]},
  city: {普通: [8, 12, 16], 履带: [8, 12, 16], heal: 1}
};
const CONFIG = {
  cohesion: 3,     // 行军时最前单位最多领先最后单位多少格
  passiveTurns: 20 // 敌军连续静止多少回合视为龟缩
};

const INF = 1e9;
let M = null;

function tile(state, cell) { return TILE[state.terrain[cell]] || TILE.plain; }

function moveCost(state, type, from, to, foes) {
  const d = NB[from].indexOf(to);
  if (d < 0) return INF;
  const around = NB[from];
  const a = around[(d + 5) % 6], b = around[(d + 1) % 6];
  const sides = (a >= 0 && foes.has(a) ? 1 : 0) + (b >= 0 && foes.has(b) ? 1 : 0);
  const table = tile(state, to)[TYPE[type].move];
  return table ? table[sides] : INF;
}

// 复刻引擎的寻路代价（行动点累计），用于判断可达与到达时间。
function costMap(state, unit, occupied, foes) {
  const cost = new Array(SIZE).fill(INF);
  const done = new Uint8Array(SIZE);
  cost[unit.pos] = 0;
  for (let iter = 0; iter < SIZE; iter++) {
    let i = -1;
    for (let n = 0; n < SIZE; n++) if (!done[n] && cost[n] < INF && (i < 0 || cost[n] < cost[i])) i = n;
    if (i < 0) break;
    done[i] = 1;
    for (const n of NB[i]) {
      if (n < 0 || occupied.has(n)) continue;
      const step = moveCost(state, unit.type, i, n, foes);
      if (step > TYPE[unit.type].maxAP) continue;
      const next = cost[i] + step;
      if (next < cost[n]) cost[n] = next;
    }
  }
  return cost;
}

// 单次攻击的期望伤害（含血量暴击档位、地形闪避与装甲减伤）。
function damageOf(state, attacker, defender) {
  const off = TYPE[attacker.type], def = TYPE[defender.type];
  let reduction = 0;
  if (off.soft && def.armor) reduction = 2;
  else if (off.soft || def.armor) reduction = 1;
  const health = attacker.hp / off.maxHP;
  const crit = health > 0.66 ? 1 : health > 0.33 ? 0.5 : 0;
  const miss = tile(state, defender.pos).miss || 0;
  return Math.max(0, (off.power + crit) * (1 - miss) - reduction);
}

function centroidPos(list) {
  if (!list.length) return 0;
  let q = 0, r = 0;
  for (const u of list) { q += AX[u.pos][0]; r += AX[u.pos][1]; }
  q /= list.length; r /= list.length;
  let best = 0, bestD = INF;
  for (let i = 0; i < SIZE; i++) {
    const d = (AX[i][0] - q) ** 2 + (AX[i][1] - r) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

function power(list) {
  return list.reduce((a, u) => a + TYPE[u.type].value * (0.35 + 0.65 * u.hp / TYPE[u.type].maxHP), 0);
}

function initMemory(state, allies, enemies) {
  initBoard(state.cols, state.rows);
  const cities = [];
  for (let i = 0; i < SIZE; i++) if (state.terrain[i] === 'city') cities.push(i);
  M = {
    team: state.team, cities, keeper: null, keeperCity: null, deploy: false,
    enemyPrev: new Map(enemies.map(e => [e.id, e.pos])), enemyStill: 0, cityDwell: new Map(),
    home: centroidPos(allies)
  };
  if (allies.length >= 3 && cities.length) chooseKeeper(state, allies, enemies);
}

function chooseKeeper(state, allies, enemies) {
  const foeHome = centroidPos(enemies);
  // 消耗战比拼的是"最后一个存活单位"的血量，因此守备必须是 12 生命的兵种（精锐优先，省下坦克）。
  const topHP = Math.max(...allies.map(u => TYPE[u.type].maxHP));
  const pool = [...allies].filter(u => TYPE[u.type].maxHP === topHP).sort((a, b) => {
    const rank = u => u.type === 'elite' ? 0 : u.type === 'tank' ? 1 : 2;
    return rank(a) - rank(b) || b.hp - a.hp;
  });
  if (!pool.length) return;
  let best = null, bestScore = -INF;
  for (const city of M.cities) {
    for (const u of pool) {
      // 离自己近、离敌人远，且不要选正在交战的城市。
      const score = -0.8 * DIST[u.pos][city] + 0.75 * DIST[foeHome][city];
      if (score > bestScore) { bestScore = score; best = {unit: u.id, city}; }
    }
  }
  M.keeper = best.unit;
  M.keeperCity = best.city;
  M.deploy = false;   // 先随队防守，确认局面安全（或残局）后再回城驻守。
}

function chooseFocus(state, field, enemies) {
  let best = null, bestScore = -INF;
  for (const e of enemies) {
    const avgD = field.reduce((a, u) => a + DIST[u.pos][e.pos], 0) / Math.max(1, field.length);
    const localAllies = field.filter(u => DIST[u.pos][e.pos] <= 2).length;
    const localFoes = enemies.filter(x => DIST[x.pos][e.pos] <= 2).length;
    const hpFrac = e.hp / TYPE[e.type].maxHP;
    let score = -0.55 * avgD + 0.9 * localAllies - 1.1 * localFoes - 2.4 * hpFrac + TYPE[e.type].value;
    if (e.type === 'tank' && !field.some(u => u.type !== 'infantry')) score -= 4;
    if (e.hp <= 3) score += 1.2;
    if (score > bestScore) { bestScore = score; best = e; }
  }
  return best;
}

// 在目标敌人周围挑一个落脚格：优先非正面方向（少 1 点减伤）、林地（闪避）、同伴多的位置。
function adjacentCell(state, unit, focus, occupied, claimed, field, enemies, maxDist) {
  const foes = new Set(enemies.map(e => e.pos));
  const cost = costMap(state, unit, occupied, foes);
  const frontal = NB[focus.pos][focus.facing];
  let best = null, bestScore = -INF;
  for (let c = 0; c < SIZE; c++) {
    if (occupied.has(c) || claimed.has(c)) continue;
    if (DIST[c][focus.pos] !== 1) continue;
    if (cost[c] >= INF) continue;
    if (DIST[unit.pos][c] > maxDist) continue;
    const adjFoes = NB[c].filter(n => n >= 0 && foes.has(n)).length;
    const adjAllies = NB[c].filter(n => n >= 0 && field.some(a => a.pos === n)).length;
    let score = -0.6 * cost[c] + 0.8 * adjAllies - 1.4 * adjFoes;
    if (c !== frontal) score += 1.3;
    if (state.terrain[c] === 'forest') score += 1.8;
    else if (state.terrain[c] === 'mountain') score -= 1.5;
    if (cost[c] <= 3) score += 0.8;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

export default function decide(state) {
  const {team, turn} = state;
  const units = state.units || [];
  const allies = units.filter(u => u.team === team);
  const enemies = units.filter(u => u.team !== team);
  if (!allies.length || !enemies.length) return [];
  if (turn === 0 || !M || M.team !== team) initMemory(state, allies, enemies);

  // 记录敌军是否在移动，以及每名敌军在城市停留的回合数（判断对方是否在蹲城回血）。
  let moved = false;
  for (const e of enemies) if (M.enemyPrev.get(e.id) !== e.pos) { moved = true; break; }
  if (moved) {
    M.enemyStill = 0;
    M.enemyPrev = new Map(enemies.map(e => [e.id, e.pos]));
  } else M.enemyStill++;
  for (const e of enemies)
    M.cityDwell.set(e.id, state.terrain[e.pos] === 'city' ? (M.cityDwell.get(e.id) || 0) + 1 : 0);

  const keeperUnit = allies.find(u => u.id === M.keeper);
  if (!keeperUnit && allies.length >= 3 && M.cities.length) chooseKeeper(state, allies, enemies);
  const activeKeeper = allies.find(u => u.id === M.keeper);

  const orders = [];
  const occupied = new Set(units.map(u => u.pos));
  const contact = allies.some(a => enemies.some(e => DIST[a.pos][e.pos] === 1));
  let nearest = INF;
  for (const a of allies) for (const e of enemies) nearest = Math.min(nearest, DIST[a.pos][e.pos]);

  // 守备单位的派遣：敌人还在活动时留在队列里一起防守，局面安全后再回城回血。
  const keeperOnCity = activeKeeper && state.terrain[activeKeeper.pos] === 'city';
  if (activeKeeper && !M.deploy) {
    const calm = M.enemyStill >= 5 || turn >= 110 || enemies.length <= 2;
    if (calm && !contact && nearest > 5) {
      const reach = costMap(state, activeKeeper, occupied, new Set(enemies.map(e => e.pos)));
      if (reach[M.keeperCity] < INF) M.deploy = true;
    }
  }
  if (activeKeeper && M.deploy) {
    const blocked = units.some(u => u.pos === M.keeperCity && u.id !== activeKeeper.id);
    const threatened = enemies.some(e => DIST[activeKeeper.pos][e.pos] === 1);
    if (blocked) {
      M.deploy = false;
      if (activeKeeper.target !== null) orders.push({unit: activeKeeper.id, target: null});
    } else if (activeKeeper.pos === M.keeperCity) {
      if (activeKeeper.target !== null) orders.push({unit: activeKeeper.id, target: null});
    } else if (threatened) {
      // 路被敌人卡住：先就地反击，别带着移动指令挨打。
      if (activeKeeper.target !== null) orders.push({unit: activeKeeper.id, target: null});
    } else if (activeKeeper.target !== M.keeperCity) {
      orders.push({unit: activeKeeper.id, target: M.keeperCity});
    }
  }
  const guard = activeKeeper && M.deploy ? activeKeeper : null;
  const field = allies.filter(u => u !== guard);
  if (!field.length) return orders;

  // 消耗战推演：301 回合起每回合 -1 生命，城市每 4 回合 +1（约等于多活 3 回合）。
  const effHP = u => TYPE[u.type].maxHP + (state.terrain[u.pos] === 'city' ? 3 : 0);
  const ourBest = Math.max(...allies.map(effHP));
  const theirBest = Math.max(...enemies.map(effHP));
  const enemyHeals = enemies.some(e => state.terrain[e.pos] === 'city' && (M.cityDwell.get(e.id) || 0) >= 6);
  let policy;
  if (ourBest > theirBest) policy = 'hold';                       // 拖下去我们活得更久
  else if (ourBest < theirBest) policy = 'attack';                // 拖下去必输，只能打
  else policy = (keeperOnCity || enemyHeals) ? 'attack' : 'hold'; // 完全同血：无回血可接受平局，有回血则抢攻破局

  // 残局：对方单位很少或我方兵力明显占优，转为进攻追杀。
  const advantage = power(field) > power(enemies) * 1.5 || enemies.length <= 2;

  // 有接触就地防守反击；没有接触时按消耗战推演决定守或攻。
  let mode = 'hold';
  if (contact) mode = 'fight';
  else if (advantage) mode = 'attack';
  else if (M.enemyStill >= CONFIG.passiveTurns) mode = policy;
  else if (turn >= 285) mode = (policy === 'attack' || turn >= 300) ? 'attack' : 'hold';

  // 选择集火目标：交战时只看已经贴到我们身上的敌人。
  let pool = enemies;
  if (contact) {
    const engaged = enemies.filter(e => field.some(u => DIST[u.pos][e.pos] === 1));
    if (engaged.length) pool = engaged;
  }
  const focus = chooseFocus(state, field, pool);
  if (!focus) return orders;

  const maxDist = Math.max(...field.map(u => DIST[u.pos][focus.pos]));

  // 派一名坦克偷袭对方蹲城的回血单位：哪怕只打掉 1 点血，也能赢下 301 回合后的消耗战。
  let raider = null, raidTarget = null;
  if (turn >= 50 && !contact && enemies.length >= 3 && field.length >= 5) {
    const tanks = field.filter(u => u.type === 'tank');
    if (tanks.length >= 2) {
      const healer = enemies
        .filter(e => state.terrain[e.pos] === 'city' && (M.cityDwell.get(e.id) || 0) >= 6)
        .sort((a, b) => DIST[a.pos][focus.pos] - DIST[b.pos][focus.pos])[0];
      if (healer) {
        const pick = tanks.reduce((a, b) => DIST[a.pos][healer.pos] <= DIST[b.pos][healer.pos] ? a : b);
        const reach = costMap(state, pick, occupied, new Set(enemies.map(e => e.pos)));
        const canStand = NB[healer.pos].some(n => n >= 0 && !occupied.has(n) && reach[n] < INF);
        if (canStand) { raider = pick; raidTarget = healer; }
      }
    }
  }

  const claimed = new Set();
  const sorted = [...field].sort((a, b) => DIST[a.pos][focus.pos] - DIST[b.pos][focus.pos]);

  for (const u of sorted) {
    if (u === raider) {
      const adjacent = enemies.some(e => DIST[u.pos][e.pos] === 1);
      const want = adjacent ? null : raidTarget.pos;
      if (u.target !== want) orders.push({unit: u.id, target: want});
      continue;
    }
    if (enemies.some(e => DIST[u.pos][e.pos] === 1)) {
      // 贴身就开火：没有移动计划时引擎会自动攻击相邻敌军。
      if (u.target !== null) orders.push({unit: u.id, target: null});
      continue;
    }
    const dFocus = DIST[u.pos][focus.pos];
    let engage = false;
    let maxMove = SIZE;   // 进攻时目的地可以很远：引擎会自行算路，逐回合推进。
    if (mode === 'attack') engage = true;
    else if (mode === 'fight') {
      // 防守：不上前追敌，只让近旁的同伴补位围杀已经贴到我方身上的敌人。
      engage = contact && dFocus <= 2;
      maxMove = 1;
    }
    if (!engage) {
      if (u.target !== null) orders.push({unit: u.id, target: null});
      continue;
    }
    // 抱团：跑太快的先头部队原地等主力，避免添油。
    if (mode === 'attack' && !advantage && dFocus < maxDist - CONFIG.cohesion) {
      if (u.target !== null) orders.push({unit: u.id, target: null});
      continue;
    }
    const cell = adjacentCell(state, u, focus, occupied, claimed, field, enemies, maxMove);
    if (cell === null) {
      if (u.target !== null) orders.push({unit: u.id, target: null});
      continue;
    }
    claimed.add(cell);
    if (u.target !== cell) orders.push({unit: u.id, target: cell});
  }
  return orders;
}

