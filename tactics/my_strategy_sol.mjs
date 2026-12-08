import {ATTRITION_START, COLS, attackDamage, moveCost, neighbors, route} from '../game.mjs';
import {tiles, units as unitTypes} from '../game-data.mjs';

const SIZE = neighbors.length;
const NO_STEP = -1;
const UNREACHABLE = 32767;
const types = Object.keys(unitTypes);
const typeIndex = Object.fromEntries(types.map((type, index) => [type, index]));
const pieceValue = {infantry: 0.88, elite: 1.05, tank: 1.18};
const cells = neighbors.map(row => row.filter(cell => cell >= 0));
const distances = neighbors.map((_, from) => {
  const row = Math.floor(from / COLS), col = from % COLS - Math.floor(row / 2);
  return Uint8Array.from(neighbors, (_, to) => {
    const other = Math.floor(to / COLS), dy = other - row;
    const dx = to % COLS - Math.floor(other / 2) - col;
    return Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dx + dy));
  });
});

// Average the engine's critical-hit rolls. Forest cover is applied during the rollout.
const damage = types.map(type => types.map(defender => [0.25, 0.5, 1].map((health, tier) =>
  [0, 3].map(facing => {
    const attacker = {type, hp: unitTypes[type].maxHP * health, pos: 0};
    const target = {type: defender, pos: 1, facing};
    let total = 0;
    for (let roll = 0; roll <= tier; roll++) {
      total += attackDamage(attacker, target, 'plain', () => (roll + 0.5) / (tier + 1));
    }
    return total / (tier + 1);
  })
)));

const history = [null, null];

function makeFrame(state) {
  const {team, turn} = state;
  let memory = history[team];
  if (!memory || turn <= memory.turn) {
    memory = history[team] = {previous: new Map(), lastCombat: 0, enemyMove: 0, enemyManeuver: -100};
  }
  memory.turn = turn;

  const board = new Int16Array(SIZE).fill(-1);
  const priorFriends = new Set();
  for (const unit of memory.previous.values()) {
    if (unit.team === team) priorFriends.add(unit.pos);
  }
  const pieces = state.units.map((unit, index) => {
    board[unit.pos] = index;
    const before = memory.previous.get(unit.id);
    const moved = before && before.pos !== unit.pos;
    if (moved && unit.team !== team) {
      memory.enemyMove = turn;
      if (cells[before.pos].some(cell => priorFriends.has(cell))) memory.enemyManeuver = turn;
    }
    if (before && unit.hp < before.hp - Number(turn >= ATTRITION_START)) memory.lastCombat = turn;
    return {...unit, index, stats: unitTypes[unit.type], kind: typeIndex[unit.type],
      movedAt: moved ? turn : before?.movedAt ?? -100, from: moved ? before.pos : before?.from};
  });
  if (pieces.length < memory.previous.size) memory.lastCombat = turn;
  const sides = [0, 1].map(side => pieces.filter(unit => unit.team === side));
  const occupied = sides.map(side => new Set(side.map(unit => unit.pos)));
  const proximity = sides.map(side => {
    const result = new Uint8Array(SIZE).fill(99);
    for (const {pos} of side) {
      for (let cell = 0; cell < SIZE; cell++) result[cell] = Math.min(result[cell], distances[pos][cell]);
    }
    return result;
  });
  const costs = occupied.map((_, side) => ['infantry', 'tank'].map(type => {
    const result = new Uint8Array(SIZE * 6);
    for (let from = 0; from < SIZE; from++) {
      for (let direction = 0; direction < 6; direction++) {
        const to = neighbors[from][direction];
        if (to >= 0) result[from * 6 + direction] = moveCost(state, {type}, from, to, occupied[1 - side]);
      }
    }
    return result;
  }));
  const terrain = state.terrain.map(tile => tiles[tile]);
  return {state, team, turn, memory, board, pieces, sides, occupied, proximity, costs, terrain,
    allies: sides[team], enemies: sides[1 - team], danger: proximity[1 - team]};
}

function movement(frame, unit, from, direction) {
  return frame.costs[unit.team][Number(unit.type === 'tank')][from * 6 + direction];
}

// Propagate costs backward from useful destinations. Friendly occupation slows a route
// in the plan, and actual orders only enter cells that are currently empty.
function travelField(frame, type, seeds, shelter = false) {
  const edgeCosts = frame.costs[frame.team][Number(type === 'tank')];
  const maximum = unitTypes[type].maxAP;
  const allies = frame.occupied[frame.team], enemies = frame.occupied[1 - frame.team];
  const field = new Int16Array(SIZE).fill(UNREACHABLE);
  const buckets = [];
  function visit(cell, cost) {
    if (cost >= field[cell]) return;
    field[cell] = cost;
    (buckets[cost] ??= []).push(cell);
  }
  for (const [cell, cost] of seeds) visit(cell, cost);
  for (let cost = 0; cost < buckets.length; cost++) {
    if (!buckets[cost]) continue;
    for (const to of buckets[cost]) {
      if (field[to] !== cost) continue;
      const delay = (allies.has(to) ? 6 : 0) + (shelter ? Math.max(0, 3 - frame.danger[to]) * 7 : 0);
      for (let direction = 0; direction < 6; direction++) {
        const from = neighbors[to][direction];
        if (from < 0 || enemies.has(from)) continue;
        const step = edgeCosts[from * 6 + (direction + 3) % 6];
        if (step <= maximum) visit(from, cost + step + delay);
      }
    }
  }
  return field;
}

function attritionLife(hp, maxHP, tile, turn) {
  if (hp <= 0) return 0;
  if (!tile.healInterval) return Math.ceil(hp);
  const start = Math.max(turn, ATTRITION_START - 1);
  const charges = Math.floor(start / tile.healInterval) - Math.floor(turn / tile.healInterval);
  hp = Math.min(maxHP, hp + charges * tile.healAmount);
  for (let age = 1; ; age++) {
    if (--hp <= 0) return age;
    if ((start + age) % tile.healInterval === 0) hp = Math.min(maxHP, hp + tile.healAmount);
  }
}

function chooseReserve(frame) {
  const {memory, turn, allies, danger, board, pieces, terrain} = frame;
  const prior = memory.reserve;
  if (prior && turn % 10 !== 0 && allies.some(unit => unit.id === prior.id) &&
      (board[prior.cell] < 0 || pieces[board[prior.cell]].team === frame.team)) return prior;

  const candidates = [];
  for (let cell = 0; cell < SIZE; cell++) {
    if (!terrain[cell].healInterval || danger[cell] === 0) continue;
    const occupant = board[cell];
    for (const unit of allies) {
      if (occupant >= 0 && occupant !== unit.index) continue;
      const distance = distances[cell][unit.pos];
      if (distance > danger[cell] + 4) continue;
      const lifetime = attritionLife(unit.hp, unit.stats.maxHP, terrain[cell], turn + distance * 4);
      const score = lifetime * 2 + Math.min(danger[cell], 9) - 2.6 * distance
        - Math.max(0, 3 - danger[cell]) * 3 + (distance === 0 ? 6 : 0)
        + (prior?.id === unit.id && prior.cell === cell ? 3 : 0) - (unit.type === 'tank' ? 1.5 : 0);
      candidates.push({unit, cell, score});
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const {unit, cell} of candidates) {
    if (unit.pos !== cell && !route(frame.state, frame.state.units[unit.index], cell).length) continue;
    return memory.reserve = {id: unit.id, cell};
  }
  return memory.reserve = null;
}

function approachSeeds(frame, type) {
  const seeds = [];
  const friendlyDistance = frame.proximity[frame.team];
  for (let cell = 0; cell < SIZE; cell++) {
    if (frame.danger[cell] !== 1) continue;
    const contacts = cells[cell].map(to => frame.pieces[frame.board[to]])
      .filter(unit => unit && unit.team !== frame.team).sort((a, b) => a.index - b.index);
    const target = contacts[0];
    const armor = type === 'infantry' && target.type === 'tank' ? 7 : 0;
    const threat = target.type === 'tank' ? 4 : 0;
    const cover = frame.terrain[target.pos].missChance ? 2 : 0;
    const priority = frame.terrain[target.pos].healInterval ? Math.round(11 * frame.pressure) : 0;
    const price = 15 + Math.floor(target.hp / 3) + threat + armor + cover
      + Math.min(6, friendlyDistance[target.pos]) - priority;
    const protection = frame.terrain[cell].healInterval ? 6 : frame.terrain[cell].missChance ? 3 : 0;
    seeds.push([cell, price + 6 * (contacts.length - 1) - protection]);
  }
  return seeds;
}

function bestLifetime(frame, team) {
  let best = 0;
  for (const unit of frame.sides[team]) {
    best = Math.max(best, attritionLife(unit.hp, unit.stats.maxHP, frame.terrain[unit.pos], frame.turn));
  }
  return best;
}

function stagingValue(frame, unit, cell) {
  if (frame.danger[cell] !== 2) return 0;
  let best = 0;
  for (let direction = 0; direction < 6; direction++) {
    const to = neighbors[cell][direction];
    if (to < 0 || frame.danger[to] !== 1 || (frame.board[to] >= 0 && to !== unit.pos)) continue;
    const cost = movement(frame, unit, cell, direction);
    if (cost > unit.stats.maxAP) continue;
    const cover = frame.terrain[to].healInterval ? 0.44 : frame.terrain[to].missChance ? 0.25 : 0;
    best = Math.max(best, 0.10 * (unit.stats.maxAP - cost) + cover);
  }
  return best;
}

function stepOptions(frame, unit, field, reserve, escape) {
  const {pos, ap, stats, type, from, movedAt} = unit;
  const effectiveAP = Math.min(stats.maxAP, ap + 1);
  const options = [{to: NO_STEP, score: 0}];
  const staging = reserve ? 0 : stagingValue(frame, unit, pos);
  for (let direction = 0; direction < 6; direction++) {
    const to = neighbors[pos][direction];
    if (to < 0 || frame.board[to] >= 0) continue;
    const cost = movement(frame, unit, pos, direction);
    if (cost > effectiveAP) continue;
    // A tank can sometimes reach a flanked forest faster via two cheaper steps.
    if (type === 'tank' && cost >= 9 && frame.terrain[to].missChance &&
        route(frame.state, frame.state.units[unit.index], to)[0] !== to) continue;

    let progress = 0;
    if (field[pos] !== UNREACHABLE && field[to] !== UNREACHABLE) progress = field[pos] - field[to];
    else if (field[to] !== UNREACHABLE) progress = 10;
    const danger = frame.danger[to], near = Math.min(danger, frame.danger[pos]) < 5;
    const cover = cell => frame.terrain[cell].healInterval ? 0.95 : frame.terrain[cell].missChance ? 0.52 : 0;
    const cautious = near ? cover(to) - cover(pos) : 0;
    const directionWeight = reserve ? 1.45 : 0.76 + 0.32 * frame.pressure;
    let score = directionWeight * Math.max(-2.5, Math.min(2.5, progress / (type === 'tank' ? 5 : 8)))
      + cautious - 0.19 - 0.022 * cost - (from === to && frame.turn - movedAt <= 7 ? 1.08 : 0);
    if (!reserve) {
      score += 0.46 * (stagingValue(frame, unit, to) - staging);
      score += 0.92 * frame.pressure * (Number(danger === 1) - Number(frame.danger[pos] === 1));
    }
    if (reserve && pos === reserve.cell) score -= frame.turn >= ATTRITION_START - 25 ? 7 : 3;
    if (escape) score += 0.75 * (Math.min(5, danger) - Math.min(5, frame.danger[pos]));
    options.push({to, score});
  }
  return options.sort((a, b) => b.score - a.score || a.to - b.to);
}

function predictEnemy(frame) {
  const orders = new Int16Array(frame.pieces.length).fill(NO_STEP);
  const range = frame.proximity[frame.team];
  const claimed = new Set();
  let likelihood = 0;
  for (const unit of frame.enemies) {
    if (range[unit.pos] > 4) continue;
    const recentlyMoved = frame.turn - unit.movedAt < 9;
    const retreat = recentlyMoved && range[unit.pos] > range[unit.from] ||
      unit.hp <= 3 && !frame.terrain[unit.pos].healInterval && frame.turn < ATTRITION_START;
    if (range[unit.pos] === 1 && !retreat) continue;
    const ap = Math.min(unit.stats.maxAP, unit.ap + 1);
    let best = -Infinity, target = NO_STEP;
    for (let direction = 0; direction < 6; direction++) {
      const to = neighbors[unit.pos][direction];
      if (to < 0 || frame.board[to] >= 0 || claimed.has(to)) continue;
      const progress = (range[unit.pos] - range[to]) * (retreat ? -1 : 1);
      if (progress <= 0) continue;
      const cost = movement(frame, unit, unit.pos, direction);
      if (cost > ap) continue;
      const contacts = cells[to].filter(cell => frame.occupied[frame.team].has(cell)).length;
      const value = 3 * progress - 0.19 * cost - 0.5 * contacts
        + (frame.terrain[to].healInterval ? 1.5 : frame.terrain[to].missChance ? 0.6 : 0)
        + (direction === unit.facing ? 0.35 : 0);
      if (value <= best) continue;
      best = value;
      target = to;
    }
    if (target === NO_STEP) continue;
    let probability = recentlyMoved ? 0.65 : retreat ? 0.32 : frame.turn < 10 ? 0.42 : 0.12;
    if (frame.terrain[unit.pos].healInterval) probability *= 0.5;
    likelihood = Math.max(likelihood, probability);
    claimed.add(target);
    orders[unit.index] = target;
  }
  return {orders, likelihood};
}

function firstContact(frame, board, unit, pos) {
  let first = -1;
  for (const to of cells[pos]) {
    const other = board[to];
    if (other >= 0 && frame.pieces[other].team !== unit.team && (first < 0 || other < first)) first = other;
  }
  return first;
}

// Compare joint actions under simultaneous moves and attacks, then allow the pieces
// in contact to trade attacks. Fractional HP models the average damage of each hit.
function simulate(frame, orders, enemyOrders, sample = -1) {
  const {pieces, team, terrain} = frame;
  const board = frame.board.slice();
  const hp = Float64Array.from(pieces, unit => unit.hp);
  const ap = Int16Array.from(pieces, unit => unit.ap);
  const pos = Int16Array.from(pieces, unit => unit.pos);
  const face = Int8Array.from(pieces, unit => unit.facing);
  const strikes = new Int16Array(pieces.length);
  const hits = new Float64Array(pieces.length);
  const movements = [];

  function evaluate(turn) {
    let total = 0;
    const count = [0, 0], lives = [0, 0];
    let staged = 0;
    for (const unit of pieces) {
      const {index, stats} = unit;
      if (hp[index] <= 0) continue;
      count[unit.team]++;
      const tile = terrain[pos[index]];
      const healing = tile.healInterval && turn < ATTRITION_START - 1
        ? Math.min(stats.maxHP - hp[index], tile.healAmount * (Math.floor((ATTRITION_START - 1) / tile.healInterval)
          - Math.floor(turn / tile.healInterval))) : 0;
      const value = frame.values[index] * (hp[index] + 0.42 * healing + 3.2 + 0.085 * ap[index]);
      total += unit.team === team ? value : -value;
      if (frame.cityTarget && unit.team === team && index !== frame.keeperIndex) {
        const range = distances[frame.cityTarget.pos][pos[index]];
        if (range <= 3) {
          const usable = damage[unit.kind][frame.cityTarget.kind][2][1] >= 1 &&
            !(unit.type === 'infantry' && frame.cityTarget.type === 'tank' && hp[index] < 7);
          const reach = range <= 2 ? 1 : 0.35;
          const readiness = 1 + hp[index] / stats.maxHP;
          staged = Math.max(staged, Number(usable) * reach * readiness);
        }
      }
      if (turn >= ATTRITION_START - 24) {
        lives[unit.team] = Math.max(lives[unit.team], attritionLife(hp[index], stats.maxHP, tile, turn));
      }
    }
    if (!count[team] || !count[1 - team]) return count[team] ? total + 25 : count[1 - team] ? total - 25 : 0;
    if (frame.cityTarget && hp[frame.cityTarget.index] > 0 && turn < ATTRITION_START) total += 2.5 * staged;
    const difference = lives[team] - lives[1 - team];
    const endgame = turn >= ATTRITION_START ? 7.5 * Math.sign(difference) : 0;
    return total + 2.2 * difference + endgame;
  }

  let early = 0;
  for (let tick = 1; tick <= 8; tick++) {
    const turn = frame.turn + tick;
    strikes.fill(-1);
    hits.fill(0);
    for (const unit of pieces) {
      const {index, stats} = unit;
      if (hp[index] <= 0) continue;
      ap[index] = Math.min(stats.maxAP, ap[index] + 1);
      const to = tick === 1 ? (unit.team === team ? orders[index] : enemyOrders?.[index] ?? NO_STEP) : NO_STEP;
      if (to !== NO_STEP) {
        const direction = neighbors[pos[index]].indexOf(to);
        const cost = movement(frame, unit, pos[index], direction);
        if (cost <= ap[index] && frame.board[to] < 0) movements.push({unit, to, cost, direction});
      } else if (ap[index] >= stats.attackCost) {
        strikes[index] = firstContact(frame, board, unit, pos[index]);
      }
    }
    for (const {unit, to, cost, direction} of movements) {
      const i = unit.index;
      if (board[to] >= 0) continue;
      board[pos[i]] = -1;
      board[to] = i;
      pos[i] = to;
      face[i] = direction;
      ap[i] -= cost;
    }
    for (const {unit} of movements) {
      const i = unit.index, contact = firstContact(frame, board, unit, pos[i]);
      if (contact >= 0) face[i] = neighbors[pos[i]].indexOf(pos[contact]);
    }
    movements.length = 0;
    for (const unit of pieces) {
      const i = unit.index, j = strikes[i];
      if (j < 0) continue;
      const direction = neighbors[pos[i]].indexOf(pos[j]);
      if (direction < 0) {
        strikes[i] = -1;
      } else {
        face[i] = direction;
        ap[i] -= unit.stats.attackCost;
      }
    }
    for (const unit of pieces) {
      const i = unit.index, j = strikes[i];
      if (j < 0) continue;
      const ratio = hp[i] / unit.stats.maxHP;
      const tier = ratio > 0.66 ? 2 : ratio > 0.33 ? 1 : 0;
      const headOn = Number(neighbors[pos[j]][face[j]] === pos[i]);
      const average = damage[unit.kind][pieces[j].kind][tier][headOn];
      const miss = terrain[pos[j]].missChance ?? 0;
      if (sample < 0) {
        hits[j] += average * (1 - miss);
      } else {
        // Common rolls make close alternatives comparable, with four evenly spaced
        // outcomes per strike to account for misses and lethal damage thresholds.
        const key = Math.imul(turn + 1, 0x45d9f3b) ^ Math.imul(unit.id + 1, 0x27d4eb2d)
          ^ Math.imul(pieces[j].id + 1, 0x9e3779b1);
        const roll = Math.imul(key ^ key >>> 16, 0x85ebca6b);
        const cover = ((roll >>> 16) + sample * 16384) % 65536 / 65536;
        const critical = ((roll & 65535) + sample * 49152) % 65536 / 65536;
        if (cover >= miss) hits[j] += average - tier / 2 + Math.floor(critical * (tier + 1));
      }
    }
    let survivingTeams = 0;
    for (const unit of pieces) {
      const i = unit.index;
      if (hp[i] <= 0) continue;
      hp[i] -= hits[i] + Number(turn >= ATTRITION_START);
      const tile = terrain[pos[i]];
      if (hp[i] <= 0) board[pos[i]] = -1;
      else if (tile.healInterval && turn % tile.healInterval === 0) {
        hp[i] = Math.min(unit.stats.maxHP, hp[i] + tile.healAmount);
      }
      if (hp[i] > 0) survivingTeams |= 1 << unit.team;
    }
    if (survivingTeams !== 3) return evaluate(turn);
    if (tick === 3) early = evaluate(turn);
  }
  return 0.33 * early + 0.67 * evaluate(frame.turn + 8);
}

// If the opponent has already moved under pressure, allow for a tactical reply
// to the most likely advance as well as the ordinary movement forecast.
function counterOrders(frame, orders) {
  if (frame.turn - frame.memory.enemyManeuver > 32) return null;
  const reply = new Int16Array(frame.pieces.length).fill(NO_STEP);
  const claimed = new Set();
  let best = simulate(frame, orders), checks = 0;
  for (const unit of frame.enemies) {
    if (frame.proximity[frame.team][unit.pos] > 2) continue;
    const ap = Math.min(unit.stats.maxAP, unit.ap + 1);
    let chosen = NO_STEP;
    for (let direction = 0; direction < 6 && checks < 32; direction++) {
      const to = neighbors[unit.pos][direction];
      if (to < 0 || frame.board[to] >= 0 || claimed.has(to) || movement(frame, unit, unit.pos, direction) > ap) continue;
      reply[unit.index] = to;
      const value = simulate(frame, orders, reply);
      checks++;
      if (value < best - 0.40) {
        best = value;
        chosen = to;
      }
    }
    reply[unit.index] = chosen;
    if (chosen >= 0) claimed.add(chosen);
    if (checks >= 32) break;
  }
  return claimed.size ? reply : null;
}

function chooseOrders(frame, plans) {
  const orders = new Int16Array(frame.pieces.length).fill(NO_STEP);
  const claimed = new Set();
  const local = [];
  function take(unit, options) {
    const {to} = options.find(option => !claimed.has(option.to));
    orders[unit.index] = to;
    if (to >= 0) claimed.add(to);
  }
  for (const plan of plans) {
    if (frame.danger[plan.unit.pos] <= 4 && plan.options.length > 1) local.push(plan);
    else take(plan.unit, plan.options);
  }
  if (!local.length) return orders;

  const {orders: enemy, likelihood} = predictEnemy(frame);
  function score(positionValue, sample = -1) {
    const stationary = simulate(frame, orders, undefined, sample);
    if (!likelihood) return stationary + positionValue;
    const advance = simulate(frame, orders, enemy, sample);
    return stationary * (1 - likelihood) + advance * likelihood + positionValue;
  }
  let positionValue = 0, current = score(0), selected = orders.slice();
  for (const charge of [false, true]) {
    let preference = 0;
    for (const {unit, options} of local) {
      const assault = charge && frame.danger[unit.pos] === 2 &&
        options.find(({to, score}) => to >= 0 && frame.danger[to] === 1 && score > -2 && !claimed.has(to));
      take(unit, assault ? [assault] : options);
      preference += options.find(option => option.to === orders[unit.index]).score;
    }
    const candidate = score(preference);
    if (candidate > current) {
      current = candidate;
      positionValue = preference;
      selected = orders.slice();
    }
    for (const {unit} of local) {
      claimed.delete(orders[unit.index]);
      orders[unit.index] = NO_STEP;
    }
    if (local.length === 1) break;
  }
  orders.set(selected);
  for (const {unit} of local) {
    if (orders[unit.index] >= 0) claimed.add(orders[unit.index]);
  }

  // Reconsider each move with the other selected moves already in place.
  let checks = 0;
  const limit = Math.max(55, Math.min(180, 920 / frame.pieces.length * 2));
  for (let pass = 0; pass < 2 && checks < limit; pass++) {
    let changed = false;
    const batch = pass === 0 ? local : [...local].reverse();
    for (const {unit, options} of batch) {
      const original = orders[unit.index];
      const rest = positionValue - options.find(option => option.to === original).score;
      claimed.delete(original);
      let choice = original, value = positionValue;
      for (const {to, score: preference} of options) {
        if (to === original || claimed.has(to)) continue;
        orders[unit.index] = to;
        const candidate = score(rest + preference);
        checks++;
        if (candidate <= current + 0.04) continue;
        choice = to;
        current = candidate;
        value = rest + preference;
      }
      orders[unit.index] = choice;
      if (choice >= 0) claimed.add(choice);
      positionValue = value;
      changed ||= choice !== original;
      if (checks >= limit) break;
    }
    if (!changed) break;
  }
  // A pair can share the defender's attention even when either move would lose on its own.
  if (local.length >= 2 && frame.turn % 3 === 0 && checks < limit) {
    const approaching = local.flatMap(({unit, options}) => {
      if (frame.danger[unit.pos] !== 2) return [];
      return options.filter(({to, score}) => to >= 0 && frame.danger[to] === 1 && score > -2 && !claimed.has(to))
        .slice(0, 2).map(option => ({unit, option, original: orders[unit.index],
          gain: option.score - options.find(move => move.to === orders[unit.index]).score}));
    });
    let pair;
    for (let i = 0; i < approaching.length && checks < limit; i++) {
      const a = approaching[i];
      for (const b of approaching.slice(i + 1)) {
        if (checks >= limit) break;
        if (a.unit === b.unit || a.option.to === b.option.to || distances[a.option.to][b.option.to] > 2) continue;
        orders[a.unit.index] = a.option.to;
        orders[b.unit.index] = b.option.to;
        const candidate = score(positionValue + a.gain + b.gain);
        checks++;
        if (candidate > current + 0.04) {
          current = candidate;
          pair = [a, b];
        }
        orders[a.unit.index] = a.original;
        orders[b.unit.index] = b.original;
      }
    }
    if (pair) {
      for (const {unit, option, gain, original} of pair) {
        orders[unit.index] = option.to;
        positionValue += gain;
        claimed.delete(original);
        claimed.add(option.to);
      }
    }
  }

  const inContact = local.filter(({unit, options}) => frame.danger[unit.pos] === 1 ||
    options.some(({to}) => to >= 0 && frame.danger[to] === 1));
  if (inContact.length && frame.pieces.length <= 28) {
    const counter = counterOrders(frame, orders);
    const finalist = [{moves: orders.slice(), mean: current, position: positionValue}];
    for (const {unit, options} of inContact.slice(0, 7)) {
      const original = orders[unit.index];
      const rest = positionValue - options.find(option => option.to === original).score;
      for (const option of options) {
        if (option.to === original || claimed.has(option.to)) continue;
        orders[unit.index] = option.to;
        const position = rest + option.score, mean = score(position);
        if (mean >= current - (counter ? 4 : 2.4)) finalist.push({moves: orders.slice(), mean, position});
      }
      orders[unit.index] = original;
    }
    finalist.sort((a, b) => b.mean - a.mean);
    let best = -Infinity;
    for (const choice of finalist.slice(0, 5)) {
      orders.set(choice.moves);
      let mean = 0;
      for (let sample = 0; sample < 4; sample++) mean += score(choice.position, sample) / 4;
      let estimate = 0.54 * choice.mean + 0.46 * mean;
      if (counter) estimate = 0.76 * estimate + 0.24 * (simulate(frame, orders, counter) + choice.position);
      if (estimate > best + 0.12) {
        best = estimate;
        selected = choice.moves;
      }
    }
    orders.set(selected);
  }
  return orders;
}

export default function decide(state) {
  const frame = makeFrame(state);
  if (!frame.allies.length || !frame.enemies.length) return [];
  const reserve = chooseReserve(frame);
  const nearAttrition = frame.turn >= ATTRITION_START - 36;
  const rivalLife = bestLifetime(frame, 1 - frame.team);
  const difference = bestLifetime(frame, frame.team) - rivalLife;
  const keeper = frame.allies.find(unit => unit.id === reserve?.id);
  const safeReserve = keeper && keeper.pos === reserve.cell && frame.danger[reserve.cell] >= 5;
  frame.keeperIndex = keeper?.index;
  const quietFor = frame.turn - frame.memory.enemyMove;
  const combatPause = frame.turn - frame.memory.lastCombat < 10 ? 0.82 : 1;
  const stalled = combatPause * Math.max(0, Math.min(1, (frame.turn - 38) / 112, (quietFor - 9) / 23));
  const deadline = Math.max(0, Math.min(1, (frame.turn - (ATTRITION_START - 53)) / 43));
  frame.pressure = difference <= 0 ? Math.max(stalled * (safeReserve ? 1 : 0.64), deadline) : 0;
  if (safeReserve && difference <= 0 && frame.turn >= 35) {
    frame.cityTarget = frame.enemies.filter(unit => frame.terrain[unit.pos].healInterval && frame.turn - unit.movedAt >= 10)
      .sort((a, b) => b.stats.maxHP - a.stats.maxHP || frame.proximity[frame.team][a.pos] - frame.proximity[frame.team][b.pos])[0];
  }
  frame.values = frame.pieces.map(unit => {
    const expendable = unit.team === frame.team && unit !== keeper ? (safeReserve ? 0.57 : 0.24) : 0;
    const priority = unit.team !== frame.team && frame.terrain[unit.pos].healInterval ? 0.34 : 0;
    return pieceValue[unit.type] * (1 + (priority - expendable) * frame.pressure);
  });
  const fields = new Map();
  const plans = frame.allies.map(unit => {
    const guard = reserve?.id === unit.id ? reserve : null;
    const key = guard ? 'reserve' : unit.type;
    if (!fields.has(key)) {
      const seeds = guard ? [[guard.cell, 0]] : approachSeeds(frame, unit.type);
      fields.set(key, travelField(frame, unit.type, seeds, Boolean(guard)));
    }
    const lifetime = attritionLife(unit.hp, unit.stats.maxHP, frame.terrain[unit.pos], frame.turn);
    const escape = nearAttrition && difference > 0 && (guard || (lifetime > rivalLife && !safeReserve));
    return {unit, options: stepOptions(frame, unit, fields.get(key), guard, escape)};
  }).sort((a, b) => Number(b.unit.id === reserve?.id) - Number(a.unit.id === reserve?.id)
    || frame.danger[a.unit.pos] - frame.danger[b.unit.pos] || a.unit.id - b.unit.id);
  const chosen = chooseOrders(frame, plans);

  frame.memory.previous = new Map(frame.pieces.map(unit => [unit.id, unit]));
  const result = [];
  for (const {unit} of plans) {
    const to = chosen[unit.index];
    const target = to === NO_STEP ? null : to;
    if (target !== unit.target) result.push({unit: unit.id, target});
  }
  return result;
}
