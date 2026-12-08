import {ATTRITION_START, neighbors, moveCost} from '../game.mjs';
import {tiles, units as types} from '../game-data.mjs';

const distance = neighbors.map((_, start) => {
  const result = new Int16Array(neighbors.length).fill(-1);
  const queue = [start];
  result[start] = 0;
  for (const pos of queue) {
    for (const next of neighbors[pos]) {
      if (next < 0 || result[next] >= 0) continue;
      result[next] = result[pos] + 1;
      queue.push(next);
    }
  }
  return result;
});

// One search supplies the first step and AP cost to every reachable destination.
function paths(state, unit, occupied, foes, exposure, avoidContact = false) {
  const size = state.terrain.length;
  const cost = new Float64Array(size).fill(Infinity);
  const first = new Int16Array(size).fill(-1);
  const closed = new Uint8Array(size);
  cost[unit.pos] = 0;
  for (;;) {
    let from = -1, least = Infinity;
    for (let p = 0; p < size; p++) {
      if (!closed[p] && cost[p] < least) { from = p; least = cost[p]; }
    }
    if (from < 0) break;
    closed[from] = 1;
    for (const next of neighbors[from]) {
      if (next < 0 || closed[next] || occupied.has(next) || (avoidContact && exposure[next])) continue;
      const step = moveCost(state, unit, from, next, foes);
      const throughContact = from === unit.pos ? 0 : exposure[from] * 4;
      const total = least + step + throughContact;
      if (step > types[unit.type].maxAP || total >= cost[next]) continue;
      cost[next] = total;
      first[next] = from === unit.pos ? next : first[from];
    }
  }
  return {cost, first};
}

function nearest(pos, units) {
  let best = Infinity;
  for (const u of units) best = Math.min(best, distance[pos][u.pos]);
  return best;
}

function chooseReserve(ctx, cities) {
  const {state, allies, enemies, occupied, foes, routes, exposure, memory} = ctx;
  const previous = memory.reserve, safeRoutes = new Map();
  let best, bestScore = -Infinity;
  for (const city of cities) {
    for (const unit of allies) {
      let path = routes.get(unit.id);
      if (!Number.isFinite(path.cost[city])) continue;
      const clearance = nearest(city, enemies);
      if (clearance >= 3 && exposure[path.first[city]]) {
        if (!safeRoutes.has(unit.id)) safeRoutes.set(unit.id, paths(state,unit,occupied,foes,exposure,true));
        const safe = safeRoutes.get(unit.id);
        if (Number.isFinite(safe.cost[city])) path = safe;
      }
      const travel = path.cost[city];
      const missing = types[unit.type].maxHP - unit.hp;
      const canHeal = clearance > 2 && travel < 30 && state.turn < 280;
      const score = Math.min(8, clearance) * 3 - travel * 0.55 +
        5 * (types[unit.type].maxHP - 10) + unit.hp * 0.3 +
        (city === unit.pos ? 11 : 0) + (unit.type === 'elite' ? 2 : 0) +
        (previous?.id === unit.id && previous.goal === city ? 4 : 0) -
        (clearance >= 3 && exposure[path.first[city]] ? 22 + 3 * missing : 0) +
        (canHeal ? 1.8 * missing : 0);
      if (score > bestScore) { bestScore = score; best = {unit, goal:city, path}; }
    }
  }
  if (best && enemies.some(e => state.terrain[e.pos] === 'city')) {
    const {unit, goal, path} = best, missing = types[unit.type].maxHP - unit.hp;
    const homeTime = path.cost[goal] + 4 * missing;
    const healthy = allies.filter(u => u.hp >= types[u.type].maxHP - 3);
    const expendable = state.turn < 140 || healthy.filter(u => types[u.type].maxHP >= 12).length >= 2;
    if (expendable && nearest(goal, enemies) >= 5 && healthy.length >= 2 &&
        (missing <= 1 || path.cost[goal] > 32) &&
        state.turn + homeTime + 55 < ATTRITION_START) return undefined;
  }
  return best;
}

const sessions = [];

function observe(state, enemies) {
  let memory = sessions[state.team];
  if (!memory || state.turn <= memory.turn) {
    memory = {foes:new Map(), turn:-1};
    sessions[state.team] = memory;
  }
  for (const e of enemies) {
    const old = memory.foes.get(e.id);
    if (old && e.hp < old.hp) memory.lastDamage = state.turn;
    const moved = old && old.pos !== e.pos;
    const closing = moved && memory.allies.some(pos => distance[e.pos][pos] < distance[old.pos][pos]);
    if (moved) {
      const oldRange = Math.min(...memory.allies.map(p => distance[old.pos][p]));
      const newRange = Math.min(...memory.allies.map(p => distance[e.pos][p]));
      if (oldRange === 1 || (oldRange === 2 && newRange > oldRange)) memory.lastEvasion = state.turn;
    }
    memory.foes.set(e.id, {
      pos:e.pos, hp:e.hp, lastMove:moved ? state.turn : old?.lastMove ?? -100,
      lastApproach:closing ? state.turn : old?.lastApproach ?? -100
    });
  }
  if (memory.enemyCount !== enemies.length) memory.lastDamage = state.turn;
  memory.enemyCount = enemies.length;
  memory.allies = state.units.filter(u => u.team === state.team).map(u => u.pos);
  memory.turn = state.turn;
  return memory;
}

// Exact last tick under attrition if the piece stays here. Healing happens
// only after the casualty check and is synchronized to the global turn.
function deathTurn(hp, maxHP, city, turn) {
  const peace = ATTRITION_START - 1;
  if (turn < peace) {
    if (city) hp = Math.min(maxHP, hp + Math.floor(peace / 4) - Math.floor(turn / 4));
    turn = peace;
  }
  while (hp > 0) {
    turn++;
    hp--;
    if (hp > 0 && city && turn % 4 === 0) hp++;
  }
  return turn;
}

// Multi-source travel times ignore blockers, so an escape route has to beat
// even an unobstructed opponent to the neighboring attack hexes.
function threatTimes(ctx) {
  const {state, enemies} = ctx, size = state.terrain.length;
  const threat = new Float64Array(size).fill(Infinity);
  for (const kind of ['infantry', 'tank']) {
    const tracked = kind === 'tank', stats = types[kind];
    const time = new Float64Array(size).fill(Infinity), done = new Uint8Array(size);
    for (const e of enemies) {
      if ((e.type === 'tank') === tracked) time[e.pos] = types[e.type].attackCost - e.ap;
    }
    for (;;) {
      let from = -1, least = Infinity;
      for (let p = 0; p < size; p++) if (!done[p] && time[p] < least) { least = time[p]; from = p; }
      if (from < 0) break;
      done[from] = 1;
      for (const next of neighbors[from]) {
        if (next < 0) continue;
        threat[next] = Math.min(threat[next], Math.max(1, least));
        const step = tiles[state.terrain[next]][stats.movement][0];
        if (step <= stats.maxAP) time[next] = Math.min(time[next], least + step);
      }
    }
  }
  return threat;
}

function chooseRefuge(ctx) {
  const {state, allies, enemies, routes, reserve} = ctx;
  const strength = group => group.reduce((v,u) => v + material(u,u.hp), 0);
  const outnumbered = allies.length <= 3 && strength(allies) < 0.72 * strength(enemies);
  if (!outnumbered && state.turn < 267) return;
  const enemyLast = Math.max(...enemies.map(e =>
    deathTurn(e.hp, types[e.type].maxHP, state.terrain[e.pos] === 'city', state.turn)));
  const danger = threatTimes(ctx);
  let best, bestScore = -Infinity;
  for (const u of allies) {
    const route = routes.get(u.id), maxHP = types[u.type].maxHP;
    for (let p = 0; p < danger.length; p++) {
      if (!Number.isFinite(route.cost[p])) continue;
      const travel = p === u.pos ? 0 : Math.max(1, route.cost[p] - u.ap + 1);
      const arrival = state.turn + travel, city = state.terrain[p] === 'city';
      const hp = u.hp - Math.max(0, arrival - Math.max(state.turn, ATTRITION_START - 1));
      if (hp <= 0) continue;
      const last = deathTurn(hp, maxHP, city, arrival);
      if (last < enemyLast && !city) continue;
      const clearance = Math.min(32, danger[p] - travel * 0.7);
      const safety = Math.max(-24, clearance);
      const score = Math.min(4, last - enemyLast) * 3.2 + safety * 0.65 - travel * 0.42 +
        (p === u.pos ? 1 : 0) + (city ? 1.8 : 0) +
        (reserve?.unit === u && reserve.goal === p ? 1.5 : 0);
      if (score > bestScore) { bestScore = score; best = {unit:u, goal:p, danger}; }
    }
  }
  return best;
}

function chooseFocus(ctx) {
  const {state, allies, enemies, reserve, memory} = ctx;
  const field = allies.filter(u => u !== reserve?.unit);
  const group = field.length ? field : allies;
  let best, bestScore = -Infinity;
  for (const e of enemies) {
    const reach = group.map(u => distance[u.pos][e.pos]).sort((a,b) => a-b);
    const help = enemies.reduce((n, other) => n + (other !== e && distance[e.pos][other.pos] <= 2), 0);
    const city = state.terrain[e.pos] === 'city';
    const entries = neighbors[e.pos].filter(p => p >= 0 && !ctx.foes.has(p) && ctx.firstEnemy[p] === e).length;
    const endurance = deathTurn(e.hp, types[e.type].maxHP, city, state.turn);
    const latePriority = Math.max(0, Math.min(1, (state.turn - 230) / 50));
    const score = -1.4 * reach[0] - reach[Math.floor(reach.length / 2)] - 2.6 * help -
      e.hp * 0.4 + (city ? 3 : 0) + (entries ? Math.min(3, entries) : -8) +
      latePriority * 3.5 * (endurance - ATTRITION_START) +
      (memory.focus === e.id ? 1.8 : 0);
    if (score > bestScore) { best = e; bestScore = score; }
  }
  return best;
}

function rallyPoint(ctx) {
  const {state, allies, enemies, memory, range} = ctx;
  const advancing = enemies.filter(e => state.turn - memory.foes.get(e.id).lastApproach <= 12);
  const closeOpening = state.turn < 3 && allies.some(u => range[u.pos] <= 5);
  const active = enemies.filter(e => state.turn - memory.foes.get(e.id).lastApproach < 70);
  const endurance = u => deathTurn(u.hp, types[u.type].maxHP, state.terrain[u.pos] === 'city', state.turn);
  const holdLead = state.turn > 12 && active.length >= Math.min(2,enemies.length) &&
    Math.max(...allies.map(endurance)) > Math.max(...enemies.map(endurance));
  if ((!closeOpening && !holdLead && advancing.length < Math.max(1, Math.ceil(enemies.length / 3))) ||
      state.turn >= 265) return;
  let best, bestScore = -Infinity;
  for (let p = 0; p < range.length; p++) {
    if (range[p] < 2) continue;
    const spread = allies.map(u => distance[u.pos][p]).sort((a,b) => a-b);
    const score = -2 * spread[Math.floor(spread.length / 2)] -
      spread.reduce((sum, d) => sum + d, 0) / allies.length -
      0.9 * Math.abs(range[p] - 4) + (state.terrain[p] === 'city' ? 2.5 : 0);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

function objectives(ctx) {
  const {state, allies, enemies, routes, reserve, focus, exposure} = ctx;
  const plans = new Map(), goals = new Set(), steps = new Set();
  const field = [...allies].sort((a,b) => distance[a.pos][focus.pos] - distance[b.pos][focus.pos]);
  function assign(u, goal, path = routes.get(u.id)) {
    const step = path.first[goal];
    plans.set(u.id, {goal, step:step < 0 ? u.pos : step});
    goals.add(goal);
    if (step >= 0) steps.add(step);
  }
  if (reserve) assign(reserve.unit, reserve.goal, reserve.path);
  for (const u of field) {
    if (u === reserve?.unit) continue;
    const route = routes.get(u.id), stats = types[u.type];
    let goal = u.pos, bestScore = -Infinity;
    for (let pos = 0; pos < state.terrain.length; pos++) {
      const travel = route.cost[pos];
      if (!Number.isFinite(travel) || pos === reserve?.goal) continue;
      const tile = state.terrain[pos];
      const toEnemy = ctx.range[pos], toFocus = distance[pos][focus.pos];
      const healing = tile === 'city' ? 9 + (stats.maxHP - u.hp) * 4 : 0;
      const formation = ctx.rally !== undefined && ctx.range[u.pos] >= 2;
      const objective = formation ? -11 * Math.max(0, distance[pos][ctx.rally] - 1) -
        2 * Math.abs(toEnemy - 2) : -11 * Math.max(0, toFocus - 1) - 15 * Math.max(0, toEnemy - 1);
      const score = -travel * 0.65 + objective - 6 * Math.max(0, exposure[pos] - 1) +
        healing + (tile === 'forest' ? 3 : 0) + (ctx.firstEnemy[pos] === focus ? 4.5 : 0) -
        (goals.has(pos) ? (ctx.siege ? 30 : 14) : 0) - (steps.has(route.first[pos]) ? 5 : 0) +
        (ctx.siege && exposure[pos] ? 30 : 0);
      if (score > bestScore) { bestScore = score; goal = pos; }
    }
    assign(u, goal);
  }
  return plans;
}

function context(state) {
  const allies = state.units.filter(u => u.team === state.team);
  const enemies = state.units.filter(u => u.team !== state.team);
  const occupied = new Set(state.units.map(u => u.pos));
  const foes = new Set(enemies.map(u => u.pos));
  const range = state.terrain.map((_, pos) => nearest(pos, enemies));
  const exposure = neighbors.map(ring => ring.filter(pos => foes.has(pos)).length);
  const firstEnemy = range.map((r, p) => r <= 1 ? enemies.find(e => distance[p][e.pos] === 1) : undefined);
  const routes = new Map(allies.map(u => [u.id, paths(state, u, occupied, foes, exposure)]));
  const cities = state.terrain.flatMap((t, p) => t === 'city' ? [p] : []);
  const memory = observe(state, enemies);
  const ctx = {state, allies, enemies, occupied, foes, routes, range, exposure, firstEnemy, memory};
  ctx.reserve = chooseReserve(ctx, cities);
  memory.reserve = ctx.reserve && {id:ctx.reserve.unit.id, goal:ctx.reserve.goal};
  ctx.reserve = chooseRefuge(ctx) ?? ctx.reserve;
  ctx.focus = chooseFocus(ctx);
  memory.focus = ctx.focus.id;
  ctx.rally = rallyPoint(ctx);
  ctx.siege = state.turn - memory.lastDamage > 16 && state.turn - memory.foes.get(ctx.focus.id).lastMove > 18 &&
    ctx.rally === undefined && allies.some(u => distance[u.pos][ctx.focus.pos] <= 4);
  ctx.plans = objectives(ctx);
  return ctx;
}

function material(unit, hp) {
  if (hp <= 0) return 0;
  const weight = unit.type === 'tank' ? 1.27 : unit.type === 'elite' ? 1.13 : 0.86;
  return weight * (hp + 3.5 * Math.min(1, hp / 3));
}

function fieldValue(ctx, hp, ap, cell, turn) {
  const {state, side, stats} = ctx, longest = [0, 0];
  let value = 0;
  for (let i = 0; i < hp.length; i++) {
    if (hp[i] <= 0) continue;
    const u = state.units[i], city = state.terrain[cell[i]] === 'city';
    value += side[i] * (material(u, hp[i]) + 0.11 * Math.min(ap[i], 2 * stats[i].attackCost));
    const last = turn >= 255 ? deathTurn(hp[i], stats[i].maxHP, city, turn) : 1;
    longest[u.team] = Math.max(longest[u.team], last);
  }
  const us = state.team, them = 1 - us;
  if (!longest[us] || !longest[them]) {
    return value + 70 * (Math.sign(longest[us]) - Math.sign(longest[them]));
  }
  if (turn >= 255) {
    const lead = longest[us] - longest[them];
    value += Math.min(1, (turn - 255) / 45) * (11 * Math.sign(lead) + 3 * lead);
  }
  return value;
}

function contacts(ctx, cell, hp, occupied, target) {
  target.fill(-1);
  for (let i = 0; i < cell.length; i++) {
    if (hp[i] <= 0) continue;
    for (const p of neighbors[cell[i]]) {
      if (p < 0) continue;
      const j = occupied[p];
      if (j >= 0 && ctx.side[j] !== ctx.side[i] && (target[i] < 0 || j < target[i])) target[i] = j;
    }
  }
}

function projectedCost(ctx, i, ring, direction, occupied) {
  const side = ctx.side[i];
  const left = occupied[ring[(direction + 5) % 6]], right = occupied[ring[(direction + 1) % 6]];
  const flanks = Number(left >= 0 && ctx.side[left] !== side) + Number(right >= 0 && ctx.side[right] !== side);
  return tiles[ctx.state.terrain[ring[direction]]][ctx.stats[i].movement][flanks];
}

function evade(ctx, i, cell, hp, ap, target, occupied, cost) {
  const ring = neighbors[cell[i]], enemy = target[i];
  if (ctx.side[i] < 0 && !ctx.evasive) return cell[i];
  if (ap[i] >= ctx.stats[i].attackCost && hp[enemy] <= ctx.stats[i].power - 1) return cell[i];
  let incoming = 0;
  for (const p of ring) {
    const j = occupied[p];
    if (j >= 0 && target[j] === i && ap[j] >= ctx.stats[j].attackCost) {
      incoming += ctx.stats[j].power + 0.5 -
        (ctx.state.units[j].type !== 'tank' && ctx.state.units[i].type === 'tank' ? 2 : 0);
    }
  }
  if (incoming < Math.max(2, hp[i] - 1)) return cell[i];
  let pick = cell[i], best = Infinity;
  for (let d = 0; d < 6; d++) {
    const p = ring[d];
    if (p < 0 || occupied[p] >= 0) continue;
    const step = projectedCost(ctx, i, ring, d, occupied);
    if (step > ap[i] || neighbors[p].some(a => occupied[a] >= 0 && ctx.side[occupied[a]] !== ctx.side[i])) continue;
    const score = step - (ctx.state.terrain[p] === 'city' ? 4 : 0);
    if (score < best) { best = score; pick = p; cost[i] = step; }
  }
  return pick;
}

// One continuation lets nearby pieces join an engagement as their AP refills.
// A second, stationary continuation covers opponents that keep waiting.
function followUp(ctx, i, cell, hp, ap, target, occupied, cost) {
  if (!ctx.mobile[i]) return cell[i];
  if (target[i] >= 0) return evade(ctx, i, cell, hp, ap, target, occupied, cost);
  let goal = -1, bestGoal = Infinity;
  for (let j = 0; j < cell.length; j++) {
    if (hp[j] <= 0 || ctx.side[j] === ctx.side[i]) continue;
    const d = distance[cell[i]][cell[j]];
    if (d > 3 || (ctx.side[i] > 0 && target[j] < 0)) continue;
    const score = 5 * d + hp[j] * 0.09 - (target[j] >= 0 ? 1.5 : 0);
    if (score < bestGoal) { bestGoal = score; goal = j; }
  }
  if (goal < 0) return cell[i];
  const ring = neighbors[cell[i]], range = distance[cell[i]][cell[goal]];
  let pick = cell[i], best = Infinity;
  for (let dir = 0; dir < 6; dir++) {
    const p = ring[dir];
    if (p < 0 || occupied[p] >= 0 || distance[p][cell[goal]] >= range) continue;
    const step = projectedCost(ctx, i, ring, dir, occupied);
    if (step > ap[i]) continue;
    if (ctx.side[i] > 0 && range === 2 && ap[i] < Math.min(ctx.stats[i].maxAP, step + ctx.stats[i].attackCost - 2)) continue;
    const score = step - (ctx.state.terrain[p] === 'city' ? 3 : 0);
    if (score < best) { best = score; pick = p; cost[i] = step; }
  }
  return pick;
}

// Resolve candidate orders simultaneously, including the engine's target order,
// AP thresholds, turning before strikes, casualty check and city healing.
function forecast(ctx, orders, horizon, mobile = false) {
  const {state, stats, side} = ctx, units = state.units, n = units.length;
  const cell = units.map(u => u.pos), hp = units.map(u => u.hp), ap = units.map(u => u.ap);
  const facing = units.map(u => neighbors[u.pos][u.facing]);
  const occupied = new Int16Array(state.terrain.length).fill(-1);
  for (let i = 0; i < n; i++) occupied[cell[i]] = i;
  const target = new Int16Array(ctx.startTargets), next = new Int16Array(n);
  const cost = new Int16Array(n), moving = new Uint8Array(n), strike = new Int16Array(n);
  const damage = new Float64Array(n), alive = [ctx.allies.length, ctx.enemies.length];
  let result = 0, sampled = 0;
  for (let t = 1; t <= horizon; t++) {
    if (t > 1) contacts(ctx, cell, hp, occupied, target);
    for (let i = 0; i < n; i++) {
      if (hp[i] > 0) ap[i] = Math.min(ap[i] + 1, stats[i].maxAP);
    }
    moving.fill(0);
    strike.fill(-1);
    damage.fill(0);
    for (let i = 0; i < n; i++) {
      next[i] = cell[i];
      if (hp[i] <= 0) continue;
      if (t === 1) {
        next[i] = orders[i];
        if (next[i] !== cell[i]) cost[i] = ctx.enterCost[i].get(next[i]);
      } else if (mobile) {
        next[i] = followUp(ctx, i, cell, hp, ap, target, occupied, cost);
      }
      if (next[i] !== cell[i]) moving[i] = 1;
      else if (target[i] >= 0 && ap[i] >= stats[i].attackCost) strike[i] = target[i];
    }
    let movement = false;
    for (let i = 0; i < n; i++) {
      if (!moving[i] || occupied[next[i]] >= 0) continue;
      // The origin stays blocked for the rest of this tick.
      occupied[next[i]] = i;
      ap[i] -= cost[i];
      facing[i] = neighbors[next[i]][neighbors[cell[i]].indexOf(next[i])];
      cell[i] = next[i];
      movement = true;
    }
    if (movement) {
      occupied.fill(-1);
      for (let i = 0; i < n; i++) if (hp[i] > 0) occupied[cell[i]] = i;
      contacts(ctx, cell, hp, occupied, target);
      for (let i = 0; i < n; i++) if (moving[i] && target[i] >= 0) facing[i] = cell[target[i]];
    }
    for (let i = 0; i < n; i++) {
      const e = strike[i];
      if (e < 0 || distance[cell[i]][cell[e]] !== 1) { strike[i] = -1; continue; }
      facing[i] = cell[e];
      ap[i] -= stats[i].attackCost;
    }
    for (let i = 0; i < n; i++) {
      const e = strike[i];
      if (e < 0) continue;
      const health = hp[i] / stats[i].maxHP;
      const bonus = health > 0.66 ? 1 : health > 0.33 ? 0.5 : 0;
      const soft = units[i].type !== 'tank', armor = units[e].type === 'tank';
      const reduction = soft && armor ? 2 : Number((soft || armor) && facing[e] === cell[i]);
      const chance = 1 - (tiles[state.terrain[cell[e]]].missChance ?? 0);
      damage[e] += (stats[i].power + bonus - reduction) * chance;
    }
    const turn = state.turn + t, attrition = Number(turn >= ATTRITION_START);
    for (let i = 0; i < n; i++) {
      if (hp[i] <= 0) continue;
      hp[i] -= damage[i] + attrition;
      if (hp[i] <= 0) { occupied[cell[i]] = -1; alive[Number(side[i] < 0)]--; }
      else if (turn % 4 === 0 && state.terrain[cell[i]] === 'city') hp[i] = Math.min(stats[i].maxHP, hp[i] + 1);
    }
    if (!alive[0] || !alive[1]) return result + (1 - sampled) * fieldValue(ctx, hp, ap, cell, turn);
    const weight = (t === 2 ? 0.26 : 0) + (t === 6 ? 0.32 : 0) + (t === horizon ? 0.42 : 0);
    if (weight) { result += weight * fieldValue(ctx, hp, ap, cell, turn); sampled += weight; }
  }
  return result;
}

function prepareMoves(ctx) {
  const {state, foes, allies, occupied} = ctx, units = state.units;
  const friends = new Set(allies.map(u => u.pos));
  ctx.stats = units.map(u => types[u.type]);
  ctx.side = units.map(u => u.team === state.team ? 1 : -1);
  ctx.startTargets = units.map(u => units.findIndex(e => e.team !== u.team && distance[u.pos][e.pos] === 1));
  ctx.enterCost = units.map(u => {
    const result = new Map();
    const available = Math.min(u.ap + 1, types[u.type].maxAP);
    for (const pos of neighbors[u.pos]) {
      if (pos < 0 || occupied.has(pos)) continue;
      const cost = moveCost(state, u, u.pos, pos, u.team === state.team ? foes : friends);
      if (cost <= available) result.set(pos, cost);
    }
    return result;
  });
  ctx.mobile = units.map(u => u.team === state.team ? u !== ctx.reserve?.unit :
    state.turn < 4 || state.turn - ctx.memory.foes.get(u.id).lastApproach <= 16);
  ctx.expected = units.map((u,i) => {
    if (u.team === state.team || ctx.startTargets[i] !== -1 || !ctx.mobile[i]) return u.pos;
    const range = nearest(u.pos, allies);
    if (range > 4) return u.pos;
    let step = u.pos, best = Infinity;
    for (const [p, cost] of ctx.enterCost[i]) {
      if (nearest(p, allies) >= range) continue;
      const score = cost + (state.terrain[p] === 'city' ? -2 : 0);
      if (score < best) { best = score; step = p; }
    }
    return step;
  });
}

function positionBonus(ctx, u, pos) {
  const {state, plans, range, reserve, focus} = ctx;
  const plan = plans.get(u.id);
  const healing = state.terrain[pos] === 'city';
  const guarding = u === reserve?.unit;
  const towardGoal = distance[u.pos][plan.goal] - distance[pos][plan.goal];
  let value = towardGoal * (guarding ? 2.4 : 0.85);
  if (pos === plan.step) value += guarding && pos !== u.pos ? 4.5 : 0.75;
  value += 0.45 * (distance[u.pos][focus.pos] - distance[pos][focus.pos]);
  if (healing) value += 1.2 + Math.min(3, (types[u.type].maxHP - u.hp) * 0.4);
  if (pos === reserve?.goal) value += guarding ? 3.5 : -2;
  if (guarding && reserve.danger) {
    value += 0.35 * Math.min(22, reserve.danger[pos]);
  }
  if (state.terrain[pos] === 'forest') value += 0.4;
  if (range[pos] <= 2) {
    let support = 0;
    for (const a of ctx.allies) if (a !== u && distance[a.pos][pos] <= 2) support++;
    value += 0.28 * Math.min(3,support);
    if (range[u.pos] > 1 && range[pos] === 1 && ctx.rally !== undefined && support < 2) value -= 1.8;
    if (range[u.pos] > 1 && range[pos] === 1 && u.ap < types[u.type].maxAP - 2) {
      value -= 0.17 * (types[u.type].maxAP - u.ap);
    }
  }
  return value;
}

// A piece that can survive only long enough for one strike should make that
// strike after the last pre-attrition heal. Both sides still strike on a
// simultaneous final casualty, even if our piece has only one HP left.
function lastStrike(ctx, i, options) {
  const {state, reserve, firstEnemy, range, enterCost} = ctx, u = state.units[i];
  if (state.turn < ATTRITION_START - 22 || state.turn > ATTRITION_START ||
      range[u.pos] !== 2 || !reserve || u === reserve.unit ||
      state.terrain[reserve.unit.pos] !== 'city' || range[reserve.unit.pos] < 3) return;
  const stats = types[u.type];
  const guardLast = deathTurn(reserve.unit.hp, types[reserve.unit.type].maxHP, true, state.turn);
  const adjustments = new Map();
  for (const p of options) {
    const e = firstEnemy[p];
    if (!e || p === u.pos || state.terrain[e.pos] !== 'city' || u.hp > types[e.type].power + 1) continue;
    const enemyLast = deathTurn(e.hp, types[e.type].maxHP, true, state.turn);
    if (enemyLast < guardLast || (u.type === 'infantry' && e.type === 'tank' && u.hp <= 3)) continue;
    const ap = Math.min(stats.maxAP, u.ap + 1) - enterCost[i].get(p);
    const delay = Math.max(1, stats.attackCost - ap);
    if (delay > 1 && e.ap >= types[e.type].attackCost - 2) continue;
    const strikeTurn = state.turn + 1 + delay;
    if (strikeTurn < ATTRITION_START) {
      adjustments.set(p, -18);
      adjustments.set(u.pos, 3);
    } else if (strikeTurn <= ATTRITION_START + 1) {
      adjustments.set(p, 26);
    }
  }
  return adjustments;
}

function opponentReply(ctx, march, waiting, limit) {
  const {state, enterCost, side, expected} = ctx;
  const units = state.units, reply = expected.slice();
  const relevant = units.map((u,i) => ({u,i,range:side[i] < 0 ? nearest(u.pos,ctx.allies) : Infinity}))
    .filter(item => item.range <= 2 && enterCost[item.i].size)
    .sort((a,b) => a.range - b.range).slice(0,limit);
  const identical = march.every((p,i) => p === waiting[i]);
  function score() {
    const projected = march.map((p,i) => side[i] > 0 ? p : reply[i]);
    let value = forecast(ctx, projected, 12);
    if (!identical) {
      for (let i = 0; i < projected.length; i++) if (side[i] > 0) projected[i] = waiting[i];
      value = 0.5 * (value + forecast(ctx, projected, 12));
    }
    for (const {u,i} of relevant) {
      if (reply[i] !== expected[i]) value += 0.65;
      if (state.terrain[reply[i]] === 'city') value -= 1.6;
      if (state.terrain[reply[i]] === 'forest') value -= 0.4;
      if (reply[i] !== u.pos) value += 0.04 * enterCost[i].get(reply[i]);
    }
    return value;
  }
  let best = score();
  for (const {u,i} of relevant) {
    let pick = reply[i];
    for (const p of [u.pos,...enterCost[i].keys()]) {
      if (reply.some((other,j) => j !== i && side[j] < 0 && other === p)) continue;
      reply[i] = p;
      const value = score();
      if (value < best - 0.001) { best = value; pick = p; }
    }
    reply[i] = pick;
  }
  return reply;
}

// Individual improvements can miss a favorable exchange that needs two
// arrivals on the same tick. Try those joint openings before refining moves.
function jointEntries(ctx, choices, waiting) {
  const {state, enemies, exposure, enterCost} = ctx, trials = [];
  for (const enemy of enemies) {
    const candidates = [];
    for (const {i, options} of choices) {
      const u = state.units[i];
      if (u === ctx.reserve?.unit || distance[u.pos][enemy.pos] !== 2) continue;
      const entries = options.filter(p => ctx.firstEnemy[p] === enemy);
      if (entries.length) candidates.push({i, entries});
    }
    if (candidates.length < 2) continue;
    candidates.sort((a,b) => a.entries.length - b.entries.length);
    const moves = waiting.slice(), assigned = new Set(moves);
    let count = 0;
    for (const {i, entries} of candidates) {
      let best = -1, bestCost = Infinity;
      for (const p of entries) {
        if (assigned.has(p)) continue;
        const cost = enterCost[i].get(p) + 3 * exposure[p] - (state.terrain[p] === 'city' ? 4 : 0);
        if (cost < bestCost) { best = p; bestCost = cost; }
      }
      if (best < 0) continue;
      assigned.add(best); moves[i] = best; count++;
    }
    if (count >= 2) trials.push(moves);
  }
  return trials;
}

function selectMoves(ctx) {
  prepareMoves(ctx);
  const {state, range, enterCost, plans} = ctx, units = state.units;
  const origin = units.map(u => u.pos), march = [...origin], waiting = [...origin];
  const claimed = new Set(), choices = [], bonus = new Map();
  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.team !== state.team) continue;
    const step = plans.get(u.id).step;
    if (enterCost[i].has(step) && !claimed.has(step)) { march[i] = step; claimed.add(step); }
    if (range[u.pos] > 2) { waiting[i] = march[i]; continue; }
    if (!enterCost[i].size) continue;
    const options = [u.pos, ...enterCost[i].keys()];
    choices.push({i, options});
    const timing = lastStrike(ctx, i, options);
    bonus.set(i, new Map(options.map(pos => [pos, positionBonus(ctx, u, pos) + (timing?.get(pos) ?? 0)])));
  }
  if (!choices.length) return march;
  const limit = Math.max(3, Math.floor(240 / units.length));
  choices.sort((a,b) => range[origin[a.i]] - range[origin[b.i]] || units[a.i].hp - units[b.i].hp);
  for (const {i} of choices.splice(limit)) waiting[i] = march[i];
  const nearby = ctx.enemies.filter(e => nearest(e.pos, ctx.allies) <= 3);
  const still = state.turn > 15 && nearby.every(e => state.turn - ctx.memory.foes.get(e.id).lastMove > 15);
  ctx.evasive = state.turn - (ctx.memory.lastEvasion ?? -200) < 70;
  const replyWeight = ctx.evasive ? 0.5 : still ? 0.07 : 0.27;
  const pursuitWeight = ctx.siege ? 0.39 : still ? 0.14 : ctx.evasive ? 0.23 : 0.42;
  const reply = opponentReply(ctx, march, waiting, limit);
  const replyDiffers = reply.some((p,i) => ctx.side[i] < 0 && p !== origin[i]);
  const cache = new Map();
  function evaluate(moves) {
    const key = choices.map(({i}) => moves[i]).join(',');
    if (cache.has(key)) return cache.get(key);
    if (new Set(moves).size !== moves.length) return -Infinity;
    const standing = forecast(ctx, moves, 15);
    const predicted = moves.map((pos,i) => ctx.side[i] < 0 ? ctx.expected[i] : pos);
    const pursuit = forecast(ctx, predicted, 12, true);
    let score = standing + pursuitWeight * (pursuit - standing);
    if (replyDiffers) {
      const response = moves.map((p,i) => ctx.side[i] < 0 ? reply[i] : p);
      score += replyWeight * (forecast(ctx, response, 15) - standing);
    }
    for (const {i} of choices) score += bonus.get(i).get(moves[i]);
    cache.set(key, score);
    return score;
  }
  const coordinated = jointEntries(ctx, choices, waiting).sort((a,b) => evaluate(b) - evaluate(a));
  let best = march, bestScore = -Infinity;
  for (const seed of [march, waiting, ...coordinated.slice(0,2)]) {
    const trial = [...seed];
    let score = evaluate(trial);
    for (let pass = 0; pass < 3; pass++) {
      let improved = false;
      for (const {i, options} of choices) {
        let pick = trial[i];
        for (const pos of options) {
          trial[i] = pos;
          const value = evaluate(trial);
          if (value > score + 0.001) { score = value; pick = pos; improved = true; }
        }
        trial[i] = pick;
      }
      if (!improved) break;
    }
    if (score > bestScore) { bestScore = score; best = trial; }
  }
  return best;
}

export default function decide(state) {
  if (!state.units.some(u => u.team === state.team) || !state.units.some(u => u.team !== state.team)) return [];
  const ctx = context(state);
  const moves = selectMoves(ctx), orders = [];
  for (let i = 0; i < state.units.length; i++) {
    const u = state.units[i];
    if (u.team === state.team) {
      const target = moves[i] === u.pos ? null : moves[i];
      if (target !== u.target) orders.push({unit:u.id, target});
    }
  }
  return orders;
}
