import {COLS, SIZE, neighbors, route, moveCost} from './game.mjs';

// Hex distances depend only on the board geometry.
const distances = Array.from({length:SIZE}, (_, from) => {
  const r = Math.floor(from / COLS), q = from % COLS - Math.floor(r / 2);
  return Array.from({length:SIZE}, (_, to) => {
    const row = Math.floor(to / COLS), dr = row - r;
    const dq = to % COLS - Math.floor(row / 2) - q;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  });
});

// Keep one high-HP unit on a reachable healing tile for the late-game HP loss.
function chooseKeeper(state, allies, enemies) {
  let best, bestScore = -Infinity;
  for (const [city, terrain] of state.terrain.entries()) {
    if (terrain !== 'city') continue;
    const occupant = state.units.find(u => u.pos === city);
    const clearance = Math.min(...enemies.map(e => distances[city][e.pos]));
    for (const u of allies) {
      if (occupant && occupant !== u) continue;
      const score = Math.min(8,clearance) + u.hp - 2*distances[u.pos][city] +
        (u.pos === city ? 8 : 0) + Number(u.type === 'elite');
      if (score <= bestScore || (u.pos !== city && !route(state,u,city).length)) continue;
      best = {id:u.id, city};
      bestScore = score;
    }
  }
  return best;
}

// Rank the empty hexes around a shared target. A destination is assigned only once.
function approach(state, unit, focus, allies, enemies, blocked, claimed) {
  const foes = new Set(enemies.map(e => e.pos));
  let target = null, bestScore = -Infinity;
  for (const cell of neighbors[focus.pos]) {
    if (cell < 0 || blocked.has(cell) || claimed.has(cell)) continue;
    const path = route(state,unit,cell);
    if (!path.length) continue;
    let travel = 0, from = unit.pos;
    for (const to of path) {
      travel += moveCost(state,unit,from,to,foes);
      from = to;
    }
    const contacts = neighbors[cell].filter(n => foes.has(n)).length;
    const support = allies.filter(u => u !== unit && distances[cell][u.pos] <= 2).length;
    const terrain = state.terrain[cell];
    const score = -travel - 9*contacts + 3*support + (terrain === 'forest' ? 6 : 0) +
      (terrain === 'city' ? 14 : 0) + (cell === unit.target ? 4 : 0);
    if (score > bestScore) { target = cell; bestScore = score; }
  }
  return target;
}

let keeper, initialPositions, opponentMoved;
export default function decide(state) {
  const allies = state.units.filter(u => u.team === state.team);
  const enemies = state.units.filter(u => u.team !== state.team);
  if (state.turn === 0) {
    initialPositions = new Map(enemies.map(e => [e.id,e.pos]));
    opponentMoved = false;
  }
  opponentMoved ||= enemies.some(e => initialPositions.get(e.id) !== e.pos);
  if (state.turn === 0 || !allies.some(u => u.id === keeper?.id))
    keeper = chooseKeeper(state,allies,enemies);
  const blocked = new Set(state.units.map(u => u.pos));
  const claimed = new Set();
  const orders = [];
  function assign(u,target) {
    if (target !== null) claimed.add(target);
    if (target !== u.target) orders.push({unit:u.id,target});
  }
  const guard = allies.find(u => u.id === keeper?.id);
  if (guard) {
    claimed.add(keeper.city);
    assign(guard,guard.pos === keeper.city ? null : keeper.city);
  }
  const field = allies.filter(u => u !== guard);
  // Give a moving opponent time to enter contact while our units recharge.
  // If the other side stays still, send the remaining units to contest its hexes.
  if (guard && (state.turn < 12 || opponentMoved)) {
    for (const u of field) assign(u,null);
    return orders;
  }
  const priority = e => {
    const reach = field.map(u => distances[u.pos][e.pos]);
    const isolation = enemies.filter(other => other !== e && distances[e.pos][other.pos] <= 2).length;
    return Math.min(...reach)*2 + reach.reduce((a,b)=>a+b,0)/field.length +
      e.hp/4 + isolation - (guard && distances[guard.pos][e.pos] <= 3 ? 8 : 0);
  };
  if (!field.length) return orders;
  const targets = enemies.map(enemy => ({enemy, cost:priority(enemy)})).sort((a,b) => a.cost-b.cost);
  for (const u of field) {
    if (enemies.some(e => distances[u.pos][e.pos] === 1)) {
      assign(u,null);
      continue;
    }
    // Keep marching between planning turns. Replan immediately after reaching a hex.
    if (u.target !== null && state.turn % 6 !== 0 && !claimed.has(u.target)) {
      claimed.add(u.target);
      continue;
    }
    let target = null;
    for (const {enemy} of targets) {
      target = approach(state,u,enemy,allies,enemies,blocked,claimed);
      if (target !== null) break;
    }
    assign(u,target);
  }
  return orders;
}
