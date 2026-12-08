import {units as unitTypes, tiles} from './game-data.mjs';

// Each strategy worker imports the geometry of its own match.
import {workerData} from 'node:worker_threads';
const dimensions = workerData?.battlePlayer ? workerData.dimensions : undefined;
export const COLS = dimensions?.cols ?? 15, ROWS = dimensions?.rows ?? 9;
export const SIZE = COLS * ROWS;
const axial = (i, cols) => [i % cols - Math.floor(Math.floor(i / cols) / 2), Math.floor(i / cols)];
const directions = [[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
function buildNeighbors(cols, rows) {
  return Array.from({length:cols * rows}, (_, i) => {
    const [q,r] = axial(i, cols);
    return directions.map(([dq,dr]) => {
      const y = r + dr, x = q + dq + Math.floor(y / 2);
      return y >= 0 && y < rows && x >= 0 && x < cols ? y * cols + x : -1;
    });
  });
}
export const neighbors = buildNeighbors(COLS, ROWS);
function boardNeighbors(game) {
  if (game.neighbors) return game.neighbors;
  const {cols = COLS, rows = ROWS} = game;
  return cols === COLS && rows === ROWS ? neighbors : buildNeighbors(cols, rows);
}
export const TURN_MS = 100;
export const ATTRITION_START = 301;
const terrainKey = {'.':'plain', F:'forest', M:'mountain', '=':'road', C:'city'};

export function newGame(map) {
  const rows = map?.terrain?.length, cols = map?.terrain?.[0]?.length;
  if (!Array.isArray(map?.terrain) || !rows || !cols ||
      !map.terrain.every(row => typeof row === 'string' && row.length === cols))
    throw Error('terrain 应为非空矩形，每行格数相同');
  const terrain = [...map.terrain.join('')].map(symbol => {
    if (!Object.hasOwn(terrainKey, symbol)) throw Error('未知地形符号 ' + symbol);
    return terrainKey[symbol];
  });
  if (!Array.isArray(map.units)) throw Error('地图缺少 units 数组');
  const occupied = new Set();
  const units = map.units.map(({team, type, pos}, id) => {
    if ((team !== 0 && team !== 1) || !Object.hasOwn(unitTypes, type))
      throw Error('单位 ' + id + ' 的阵营或兵种无效');
    if (!Number.isInteger(pos) || pos < 0 || pos >= terrain.length || occupied.has(pos))
      throw Error('单位 ' + id + ' 的初始位置越界或重叠');
    occupied.add(pos);
    return {id, team, type, pos, hp:unitTypes[type].maxHP, ap:unitTypes[type].maxAP,
      facing:team ? 3 : 0, path:[]};
  });
  if (new Set(units.map(u => u.team)).size !== 2) throw Error('双方均需要至少一个单位');
  return {cols, rows, neighbors:boardNeighbors({cols, rows}), terrain, units, turn:0, winner:null};
}

export function applyOrder(game, team, order) {
  const u = game.units.find(v => v.id === order?.unit && v.team === team);
  if (!u) return '请选择己方单位';
  const {target} = order;
  if (target === null || target === u.pos) {
    u.path = [];
    return;
  }
  if (!Number.isInteger(target) || target < 0 || target >= game.terrain.length) return '目标超出地图';
  const path = route(game, u, target);
  if (!path.length) return '没有可通行的路径';
  u.path = path;
}

export function snapshot(game, team) {
  return {team, turn:game.turn, turnMs:TURN_MS, cols:game.cols ?? COLS, rows:game.rows ?? ROWS, terrain:[...game.terrain],
    units:game.units.map(({path, ...unit}) => ({...unit,
      target:unit.team === team ? path.at(-1) ?? null : null}))};
}

export function moveCost(game, unit, from, to, foes) {
  const around = boardNeighbors(game)[from], d = around.indexOf(to);
  const sides = Number(foes.has(around[(d+5)%6])) + Number(foes.has(around[(d+1)%6]));
  return tiles[game.terrain[to]][unitTypes[unit.type].movement][sides];
}

// Dijkstra with cumulative perpendicular deviation as a secondary cost.
export function route(game, unit, target) {
  const occupied = new Set(game.units.filter(u => u !== unit).map(u => u.pos));
  const foes = new Set(game.units.filter(u => u.team !== unit.team).map(u => u.pos));
  const size = game.terrain.length, cols = game.cols ?? COLS;
  if (!Number.isInteger(target) || target < 0 || target >= size) return [];
  const adjacent = boardNeighbors(game);
  const cost = Array(size).fill(Infinity), deviation = Array(size).fill(Infinity);
  const prev = Array(size).fill(-1), open = new Set([unit.pos]);
  const [x,y] = axial(unit.pos, cols), [tx,ty] = axial(target, cols);
  cost[unit.pos] = deviation[unit.pos] = 0;
  while (open.size) {
    let i = -1;
    for (const n of open) if (i === -1 || cost[n] < cost[i] || (cost[n] === cost[i] && deviation[n] < deviation[i])) i = n;
    if (i === target) break;
    open.delete(i);
    for (const n of adjacent[i]) {
      if (n < 0 || (occupied.has(n) && n !== target)) continue;
      const step = moveCost(game,unit,i,n,foes);
      if (step > unitTypes[unit.type].maxAP) continue;
      const [nx,ny] = axial(n, cols);
      const bend = deviation[i] + Math.abs((nx-x)*(ty-y) - (ny-y)*(tx-x));
      const next = cost[i] + step;
      if (next > cost[n] || (next === cost[n] && bend >= deviation[n])) continue;
      cost[n] = next; deviation[n] = bend; prev[n] = i; open.add(n);
    }
  }
  if (prev[target] === -1) return [];
  const path = [];
  for (let i = target; i !== unit.pos; i = prev[i]) path.push(i);
  return path.reverse();
}

export function attackDamage(attacker,defender,terrainType,random=Math.random,adjacent=neighbors) {
  const offense=unitTypes[attacker.type], defense=unitTypes[defender.type].defense;
  const miss=tiles[terrainType].missChance;
  if (miss && random()<miss) return 0;
  const health=attacker.hp/offense.maxHP;
  const criticalMax=health>0.66 ? 2 : health>0.33 ? 1 : 0;
  const bonus=Math.floor(random()*(criticalMax+1));
  const frontal=adjacent[defender.pos][defender.facing]===attacker.pos;
  let reduction=0;
  if (offense.attack==='软攻' && defense==='装甲') reduction=2;
  else if (offense.attack==='软攻' || defense==='装甲') reduction=Number(frontal);
  return Math.max(0,offense.power+bonus-reduction);
}

export function tick(game, random = Math.random) {
  if (game.winner !== null) return;
  game.turn++;
  const units = game.units, adjacent = boardNeighbors(game);
  const occupied = new Set(units.map(u => u.pos));
  const positions = [0,1].map(team => new Set(units.filter(u => u.team === team).map(u => u.pos)));
  const movers = [], attackers = [];
  for (const u of units) {
    const stats=unitTypes[u.type];
    u.ap = Math.min(stats.maxAP, u.ap+1);
    if (u.path.length) {
      const to = u.path[0], cost = moveCost(game,u,u.pos,to,positions[1-u.team]);
      if (u.ap >= cost) movers.push({u,to,cost});
    } else if (u.ap >= stats.attackCost) {
      const enemy = units.find(v => v.team !== u.team && adjacent[u.pos].includes(v.pos));
      if (enemy) attackers.push({u,enemy});
    }
  }
  // Units remain in creation order. All intents use the same occupancy snapshot.
  for (const {u,to,cost} of movers) {
    if (occupied.has(to)) continue;
    u.facing = adjacent[u.pos].indexOf(to);
    occupied.add(to); u.pos = to; u.ap -= cost; u.path.shift();
  }
  for (const {u} of movers) {
    const contact = units.find(v => v.team !== u.team && adjacent[u.pos].includes(v.pos));
    if (contact) {
      u.path = [];
      u.facing = adjacent[u.pos].indexOf(contact.pos);
    }
  }
  const strikes = attackers.filter(({u,enemy}) => adjacent[u.pos].includes(enemy.pos));
  // Resolve every attacker's facing before any simultaneous hit checks the defender.
  for (const {u,enemy} of strikes) {
    u.facing = adjacent[u.pos].indexOf(enemy.pos);
    u.ap -= unitTypes[u.type].attackCost;
  }
  const damage = new Map();
  for (const {u,enemy} of strikes) {
    const hit = attackDamage(u,enemy,game.terrain[enemy.pos],random,adjacent);
    damage.set(enemy, (damage.get(enemy) || 0) + hit);
  }
  const attrition = Number(game.turn >= ATTRITION_START);
  for (const u of units) u.hp -= (damage.get(u) ?? 0) + attrition;
  game.units = units.filter(u => u.hp > 0);
  for (const u of game.units) {
    const tile=tiles[game.terrain[u.pos]];
    if (tile.healInterval && game.turn%tile.healInterval===0)
      u.hp=Math.min(unitTypes[u.type].maxHP,u.hp+tile.healAmount);
  }
  const alive = new Set(game.units.map(u => u.team));
  if (alive.size < 2) game.winner = alive.size ? [...alive][0] : -1;
}
