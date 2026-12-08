import {COLS, SIZE, neighbors, route} from '../game.mjs';
import {units as STATS} from '../game-data.mjs';

const dist = Array.from({length:SIZE}, (_, a) => {
  const ar = Math.floor(a / COLS), aq = a % COLS - Math.floor(ar / 2);
  return Array.from({length:SIZE}, (_, b) => {
    const br = Math.floor(b / COLS), bq = b % COLS - Math.floor(br / 2);
    const dq = aq - bq, dr = ar - br;
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
  });
});
const ATTR = 301;
const adj = (a, b) => neighbors[a].includes(b);

// Turns a unit survives after attrition starts, roughly.
function survival(u, onCity) { return onCity ? u.hp * 4 / 3 : u.hp; }

let mem = null;
function init(state) {
  mem = {lastContact: 0, keepers: new Map(), stage: new Map()};
}

export default function decide(state) {
  if (state.turn === 0 || !mem) init(state);
  const {team, terrain, turn} = state;
  const allies = state.units.filter(u => u.team === team);
  const enemies = state.units.filter(u => u.team !== team);
  if (!enemies.length || !allies.length) return [];
  const occ = new Map(state.units.map(u => [u.pos, u]));
  const cities = terrain.map((t, i) => t === 'city' ? i : -1).filter(i => i >= 0);
  const orders = [];
  const claimed = new Set();
  const set = (u, target) => {
    if (target !== null) claimed.add(target);
    // A unit with full AP that still has a plan is blocked: force a re-route.
    if (target !== null && target === u.target && target !== u.pos && u.ap >= STATS[u.type].maxAP && turn % 5 === 0) {
      orders.push({unit: u.id, target});
      return;
    }
    if (target === u.pos) target = null;
    if (target !== u.target) orders.push({unit: u.id, target});
  };
  const inContact = u => enemies.some(e => adj(u.pos, e.pos));
  if (allies.some(inContact)) mem.lastContact = turn;

  // ---- keepers: hold cities with the sturdiest units ----
  for (const [id, c] of [...mem.keepers]) {
    const u = allies.find(a => a.id === id);
    const o = occ.get(c);
    if (!u || (o && o.team !== team)) mem.keepers.delete(id);
  }
  const keptCities = new Set(mem.keepers.values());
  const wantKeepers = Math.min(cities.length, Math.max(1, Math.floor(allies.length / 2)));
  const cityScore = c => {
    const me = Math.min(...allies.map(a => dist[a.pos][c]));
    const them = Math.min(...enemies.map(e => dist[e.pos][c]));
    return them - me;
  };
  const freeCities = cities.filter(c => !keptCities.has(c) && !(occ.get(c)?.team === 1 - team))
    .sort((a, b) => cityScore(b) - cityScore(a));
  for (const c of freeCities) {
    if (mem.keepers.size >= wantKeepers) break;
    if (cityScore(c) < 0 && (mem.keepers.size > 0 || turn < 120)) continue;
    let best = null, bs = -Infinity;
    for (const u of allies) {
      if (mem.keepers.has(u.id)) continue;
      if (u.pos !== c && !route(state, u, c).length) continue;
      const s = STATS[u.type].maxHP * 6 + u.hp * 2 - dist[u.pos][c];
      if (s > bs) { bs = s; best = u; }
    }
    if (best) { mem.keepers.set(best.id, c); keptCities.add(c); }
  }
  for (const [id, c] of mem.keepers) {
    const u = allies.find(a => a.id === id);
    claimed.add(c);
    if (u.pos === c || inContact(u)) set(u, null); else set(u, c);
  }

  const field = allies.filter(u => !mem.keepers.has(u.id));

  // ---- attrition race estimate ----
  const ourBest = Math.max(...allies.map(u => survival(u, mem.keepers.get(u.id) === u.pos || terrain[u.pos] === 'city')));
  const theirBest = Math.max(...enemies.map(e => survival(e, terrain[e.pos] === 'city')));
  const winningRace = ourBest > theirBest + 0.5;

  // ---- choose a focus target ----
  const anchor = (() => {
    const k = [...mem.keepers.values()];
    return k.length ? k[0] : allies[0].pos;
  })();
  const passive = turn - mem.lastContact > 40;
  const assault = !winningRace && ((passive && turn > 60) || turn > 180);
  const lateGame = turn > 200;

  const score = e => {
    const near = field.map(u => dist[u.pos][e.pos]).sort((a, b) => a - b);
    const helpers = enemies.filter(o => o !== e && dist[o.pos][e.pos] <= 2).length;
    const engaged = allies.filter(a => adj(a.pos, e.pos)).length;
    return (near[0] ?? 9) + (near[1] ?? 9) * 0.5 + e.hp / 3 + helpers * 2 - engaged * 4
      + (terrain[e.pos] === 'city' ? 2 : 0) + (terrain[e.pos] === 'forest' ? 1 : 0)
      - (assault && survival(e, terrain[e.pos] === 'city') >= theirBest - 0.5 ? 8 : 0);
  };
  const ranked = [...enemies].sort((a, b) => score(a) - score(b));
  // the enemy a unit standing on cell c would auto-attack (lowest creation order)
  const autoTarget = c => state.units.find(v => v.team !== team && adj(c, v.pos));

  function attackCell(u, e) {
    let best = null, bs = -Infinity;
    for (const c of neighbors[e.pos]) {
      if (c < 0 || (occ.has(c) && c !== u.pos) || claimed.has(c)) continue;
      const foesAround = neighbors[c].filter(n => occ.get(n)?.team === 1 - team).length;
      const hits = autoTarget(c) === e;
      const s = -dist[u.pos][c] * 3 - foesAround * 3 + (hits ? 6 : 0) + (terrain[c] === 'forest' ? 3 : 0)
        + (terrain[c] === 'city' ? 4 : 0) + (neighbors[e.pos][e.facing] === c ? -3 : 0)
        - (terrain[c] === 'mountain' ? 3 : 0);
      if (s > bs && (c === u.target || c === u.pos || route(state, u, c).length)) { bs = s; best = c; }
    }
    return best;
  }
  function stageCell(u, e) {
    let best = null, bs = -Infinity;
    for (let c = 0; c < SIZE; c++) {
      if ((occ.has(c) && c !== u.pos) || claimed.has(c)) continue;
      const de = dist[c][e.pos];
      if (de < 2) continue;
      if (enemies.some(o => adj(o.pos, c))) continue;
      const s = -dist[u.pos][c] * 1.5 - (de - 2) * 4 + (terrain[c] === 'forest' ? 3 : 0) + (terrain[c] === 'city' ? 3 : 0)
        - (terrain[c] === 'mountain' ? 2 : 0) + (c === u.pos ? 3 : 0);
      if (s > bs && (c === u.pos || c === u.target || route(state, u, c).length)) { bs = s; best = c; }
    }
    return best;
  }

  const focus = ranked[0];
  if (assault) {
    // All field units converge on the focus; strike together once staged and charged.
    const ready = u => dist[u.pos][focus.pos] <= 2 && u.ap >= STATS[u.type].maxAP - 1;
    const staged = field.filter(u => dist[u.pos][focus.pos] <= 2);
    const charged = u => inContact(u) || u.ap >= STATS[u.type].maxAP - 1;
    const GO = 292; // strike late so damage on their last survivor cannot heal back before attrition
    const go = (GO < 0 && field.every(charged) && field.some(u => dist[u.pos][focus.pos] <= 3))
      || turn > Math.abs(GO) || allies.some(a => adj(a.pos, focus.pos));
    for (const u of field) {
      if (inContact(u)) { set(u, null); continue; }
      let t = null;
      if (go && dist[u.pos][focus.pos] <= 3) t = attackCell(u, focus);
      if (t === null && go) {
        for (const e of ranked) if (dist[u.pos][e.pos] <= 3 && (t = attackCell(u, e)) !== null) break;
      }
      if (t === null) t = stageCell(u, focus);
      if (t === null) t = attackCell(u, focus);
      set(u, t ?? u.pos);
    }
    return orders;
  }

  for (const u of field) {
    if (inContact(u)) { set(u, null); continue; }
    const st = STATS[u.type];
    let target = null;
    for (const e of ranked) {
      const engaged = allies.some(a => adj(a.pos, e.pos));
      if (!engaged || dist[u.pos][e.pos] > 2) continue;
      const best = attackCell(u, e);
      if (best === null || dist[u.pos][best] > 1) continue;
      if (u.ap < st.maxAP - 1) { target = u.pos; break; }
      target = best; break;
    }
    if (target === null) {
      let best = u.pos, bs = -Infinity;
      for (let c = 0; c < SIZE; c++) {
        if ((occ.has(c) && c !== u.pos) || claimed.has(c)) continue;
        const d = dist[c][anchor];
        if (d > 2 || d === 0) continue;
        if (enemies.some(o => adj(o.pos, c))) continue;
        const s = -dist[u.pos][c] * 1.5 - d + (terrain[c] === 'forest' ? 3 : 0) + (terrain[c] === 'city' ? 4 : 0)
          - (terrain[c] === 'mountain' ? 1 : 0) + (c === u.pos ? 2 : 0);
        if (s > bs) { bs = s; best = c; }
      }
      if (best !== u.pos && best !== u.target && !route(state, u, best).length) best = u.pos;
      target = best;
    }
    set(u, target);
  }
  return orders;
}
