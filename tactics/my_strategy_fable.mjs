// 自包含策略：守城保全 + 以逸待劳 + 终局突袭。不依赖其他文件。
const UT = {
  infantry:{maxAP:15,maxHP:10,ac:6,pw:2,soft:1,mv:0,armor:0},
  elite:{maxAP:18,maxHP:12,ac:6,pw:3,soft:1,mv:0,armor:0},
  tank:{maxAP:10,maxHP:12,ac:8,pw:4,soft:0,mv:1,armor:1}};
const TC = {plain:[[8,12,16],[3,4,4]], mountain:[[10,15,25],[12,15,18]], forest:[[10,15,20],[6,9,10]],
  road:[[6,10,12],[2,3,3]], city:[[8,12,16],[8,12,16]]};
let G = null;
const mem = {keeper:null, city:null, slots:null, slotKey:''};

function init(state) {
  const C = state.cols || 15, R = state.rows || 9, S = C * R;
  const axial = i => [i % C - Math.floor(Math.floor(i / C) / 2), Math.floor(i / C)];
  const dirs = [[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
  const nb = Array.from({length:S}, (_, i) => {
    const [q,r] = axial(i);
    return dirs.map(([dq,dr]) => { const y = r + dr, x = q + dq + Math.floor(y / 2);
      return y >= 0 && y < R && x >= 0 && x < C ? y * C + x : -1; });
  });
  const dist = Array.from({length:S}, (_, a) => { const [q,r] = axial(a);
    return Array.from({length:S}, (_, b) => { const [q2,r2] = axial(b); const dq = q2-q, dr = r2-r;
      return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq+dr)); }); });
  G = {C,R,S,nb,dist};
}
function stepCost(ter, type, from, to, foes) {
  const around = G.nb[from], d = around.indexOf(to);
  const sides = (foes.has(around[(d+5)%6]) ? 1 : 0) + (foes.has(around[(d+1)%6]) ? 1 : 0);
  return TC[ter[to]][UT[type].mv][sides];
}
// avoid 中的格子只能作为终点，不能穿过。
function dijkstra(ter, unit, occ, foes, avoid) {
  const S = G.S, cost = new Array(S).fill(Infinity), prev = new Array(S).fill(-1), done = new Array(S).fill(false);
  const maxAP = UT[unit.type].maxAP;
  cost[unit.pos] = 0;
  for (;;) {
    let i = -1;
    for (let k = 0; k < S; k++) if (!done[k] && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k;
    if (i < 0) break;
    done[i] = true;
    if (i !== unit.pos && avoid && avoid.has(i)) continue;
    for (const n of G.nb[i]) {
      if (n < 0 || occ.has(n)) continue;
      const c = stepCost(ter, unit.type, i, n, foes);
      if (c > maxAP) continue;
      if (cost[i] + c < cost[n]) { cost[n] = cost[i] + c; prev[n] = i; }
    }
  }
  return {cost, prev};
}
function firstStep(prev, from, to) {
  if (to === from || prev[to] < 0) return -1;
  let i = to;
  while (prev[i] !== from) i = prev[i];
  return i;
}
function deathTurn(u, turn, ter) {
  let hp = u.hp; const mx = UT[u.type].maxHP, city = ter[u.pos] === 'city';
  if (turn < 300) { if (city) hp = Math.min(mx, hp + Math.floor(300/4) - Math.floor(turn/4)); turn = 300; }
  for (let t = turn + 1; ; t++) { hp -= 1; if (hp <= 0) return t; if (city && t % 4 === 0) hp = Math.min(mx, hp + 1); }
}

function run(state) {
  if (!G) init(state);
  const me = state.team, ter = state.terrain, turn = state.turn;
  const my = state.units.filter(u => u.team === me), en = state.units.filter(u => u.team !== me);
  if (!my.length || !en.length) return [];
  const occ = new Set(state.units.map(u => u.pos)), foes = new Set(en.map(u => u.pos));
  const unitAt = new Map(state.units.map(u => [u.pos, u]));
  const adjEn = cell => { const out = []; for (const n of G.nb[cell]) { const v = n >= 0 && unitAt.get(n); if (v && v.team !== me) out.push(v); } return out; };
  const danger = new Set();
  for (const e of en) for (const n of G.nb[e.pos]) if (n >= 0) danger.add(n);
  const autoTarget = cell => adjEn(cell).reduce((a, b) => !a || b.id < a.id ? b : a, null);
  const dj = new Map();
  const paths = (u, avoid) => { const k = u.id + (avoid ? 'a' : 'n'); if (!dj.has(k)) dj.set(k, dijkstra(ter, u, occ, foes, avoid ? danger : null)); return dj.get(k); };
  const dest = new Map(); // id -> 目标格；null 表示原地作战
  const cities = []; for (let i = 0; i < G.S; i++) if (ter[i] === 'city') cities.push(i);

  // 1. 守城者：让一个满血的 12 血单位驻守城市，撑过后期掉血。
  let keeper = my.find(u => u.id === mem.keeper);
  const cityTaken = mem.city != null && unitAt.get(mem.city) && unitAt.get(mem.city).team !== me;
  if (!keeper || mem.city == null || cityTaken) {
    let best = null, bs = -Infinity;
    for (const c of cities) {
      const o = unitAt.get(c);
      if (o && o.team !== me) continue;
      const dE = Math.min(...en.map(e => G.dist[e.pos][c]));
      const open = G.nb[c].filter(n => n >= 0).length;
      for (const u of my) {
        if (o && o !== u) continue;
        const cost = u.pos === c ? 0 : paths(u, false).cost[c];
        if (cost === Infinity) continue;
        const s = UT[u.type].maxHP * 3 + u.hp + (u.type === 'elite' ? 2 : 0) - cost / 3 + Math.min(dE, 8) * 1.5 - open * 0.5;
        if (s > bs) { bs = s; best = {id:u.id, city:c}; }
      }
    }
    if (!best) { // 没有可用城市：把最健康的单位留在后方当“虚拟守城者”，其余单位围住它
      for (const u of my) {
        const dE = Math.min(...en.map(e => G.dist[e.pos][u.pos]));
        const open = G.nb[u.pos].filter(n => n >= 0).length;
        const s = UT[u.type].maxHP * 3 + u.hp * 2 + Math.min(dE, 10) * 1.5 - open * 0.7 - (u.type === 'tank' ? 3 : 0);
        if (s > bs) { bs = s; best = {id:u.id, city:u.pos}; }
      }
    }
    mem.keeper = best ? best.id : null; mem.city = best ? best.city : null; mem.slotKey = '';
    keeper = my.find(u => u.id === mem.keeper);
  }
  const field = my.filter(u => u !== keeper);
  if (keeper) dest.set(keeper.id, keeper.pos === mem.city ? null : mem.city);

  // 2. 阵型：先堵住城市周围的格子，其余单位贴在外圈。
  const ring1 = keeper ? G.nb[mem.city].filter(n => n >= 0) : [];
  const key = field.map(u => u.id).join(',') + '|' + mem.city;
  if (keeper && key !== mem.slotKey) {
    mem.slotKey = key;
    const slots = new Map(), used = new Set([mem.city]);
    const ec = en.reduce((a, e) => a + G.dist[e.pos][mem.city], 0);
    const cells = ring1.filter(c => !(unitAt.get(c) && unitAt.get(c).team !== me))
      .sort((a, b) => Math.min(...en.map(e => G.dist[e.pos][a])) - Math.min(...en.map(e => G.dist[e.pos][b])));
    const free = new Set(field.map(u => u.id));
    for (const c of cells) {
      let bu = null, bc = Infinity;
      for (const u of field) {
        if (!free.has(u.id) || (u.type === 'tank' && field.some(v => v.type !== 'tank'))) continue;
        let cost = u.pos === c ? 0 : paths(u, false).cost[c];
        if (unitAt.get(c) && unitAt.get(c) !== u && unitAt.get(c).team === me) cost = Math.min(cost, G.dist[u.pos][c] * 9);
        if (cost === Infinity) continue;
        cost += u.type === 'tank' ? 40 : 0;
        if (cost < bc) { bc = cost; bu = u; }
      }
      if (bu) { slots.set(bu.id, c); used.add(c); free.delete(bu.id); }
    }
    for (const u of field) {
      if (!free.has(u.id)) continue;
      let bcell = u.pos, bc = Infinity;
      for (let c = 0; c < G.S; c++) {
        if (used.has(c)) continue;
        const near = G.nb[c].some(n => n >= 0 && used.has(n) && n !== mem.city) || G.dist[c][mem.city] <= 2;
        if (!near) continue;
        const o = unitAt.get(c);
        if (o && o !== u) continue;
        let cost = u.pos === c ? 0 : paths(u, false).cost[c];
        if (cost === Infinity) continue;
        cost += (ter[c] === 'forest' ? -5 : 0) + G.dist[c][mem.city] * 2;
        if (cost < bc) { bc = cost; bcell = c; }
      }
      slots.set(u.id, bcell); used.add(bcell);
    }
    mem.slots = slots;
  }
  const inRing = u => keeper && mem.slots && ring1.includes(mem.slots.get(u.id));
  for (const u of field) {
    const slot = keeper && mem.slots ? mem.slots.get(u.id) : u.pos;
    if (adjEn(u.pos).length) dest.set(u.id, null);
    else dest.set(u.id, slot === u.pos || slot == null ? null : slot);
  }

  // 3. 支援：外圈空闲单位去夹击已经贴上来的敌人。
  const engaged = en.filter(e => G.nb[e.pos].some(n => n >= 0 && unitAt.get(n) && unitAt.get(n).team === me));
  const claimed = new Set();
  if (engaged.length) for (const u of field) {
    if (adjEn(u.pos).length || inRing(u)) continue;
    const p = paths(u, true);
    let bcell = -1, bs = -Infinity;
    for (const e of engaged) for (const c of G.nb[e.pos]) {
      if (c < 0 || occ.has(c) || claimed.has(c) || p.cost[c] > u.ap + 3) continue;
      const others = adjEn(c).length - 1;
      const s = 10 - p.cost[c] - 4 * others + (autoTarget(c) === e ? 2 : 0) + (ter[c] === 'forest' ? 3 : 0) - e.hp / 3;
      if (s > bs) { bs = s; bcell = c; }
    }
    if (bcell >= 0) { claimed.add(bcell); dest.set(u.id, bcell); }
  }

  // 4. 进攻：若对方也有守城者（会平局），机动单位只挑“划算”的格子去打，由外向内剥开敌阵；终局不计代价打守城者。
  const myBest = Math.max(...my.map(u => deathTurn(u, turn, ter)));
  let T = null, tb = -Infinity;
  for (const e of en) { const d = deathTurn(e, turn, ter) + (ter[e.pos] === 'city' ? 0.5 : 0); if (d > tb) { tb = d; T = e; } }
  const tie = T && Math.floor(tb) >= myBest;
  if (tie && turn >= 15) mem.offense = true;
  if (mem.offense && T) {
    const late = turn >= 245 && tie;
    const burst = (f, r) => avg(f, r, false) * Math.floor(UT[f.type].maxAP / UT[f.type].ac);
    const avg = (a, d, frontal) => { const A = UT[a.type], D = UT[d.type], h = a.hp / A.maxHP;
      const bonus = h > 0.66 ? 1 : h > 0.33 ? 0.5 : 0;
      const red = A.soft && D.armor ? 2 : (A.soft || D.armor) ? (frontal ? 1 : 0) : 0;
      return Math.max(0, A.pw + bonus - red); };
    const rate = (a, d, frontal) => avg(a, d, frontal) / UT[a.type].ac;
    const planned = new Map();
    for (const e of en) planned.set(e.id, G.nb[e.pos].filter(n => n >= 0 && unitAt.get(n) && unitAt.get(n).team === me).length);
    const homeThreat = keeper && en.some(e => G.dist[e.pos][mem.city] <= 3);
    const raiders = field.filter(u => !inRing(u)).sort((a, b) => (b.type === 'tank') - (a.type === 'tank'));
    const stageUsed = new Set(), plans = [];
    const evalCell = (r, a) => {
      const adj = adjEn(a), tgt = autoTarget(a);
      if (!tgt) return null;
      const gain = rate(r, tgt, planned.get(tgt.id) === 0) * (ter[tgt.pos] === 'forest' ? 0.85 : 1);
      let loss = 0;
      for (const f of adj) loss += rate(f, r, false) / (1 + planned.get(f.id)) * (ter[a] === 'forest' ? 0.85 : 1);
      return {gain, loss, tgt};
    };
    for (const r of raiders) {
      const ut = UT[r.type];
      if (adjEn(r.pos).length) {
        dest.set(r.id, null);
        if (late && autoTarget(r.pos) !== T && ter[T.pos] === 'city') {
          const a = G.nb[r.pos].find(c => c >= 0 && !occ.has(c) && !claimed.has(c) && G.dist[c][T.pos] === 1 && autoTarget(c) === T && stepCost(ter, r.type, r.pos, c, foes) <= ut.maxAP);
          if (a !== undefined) { claimed.add(a); dest.set(r.id, a); }
        } else if (!late) {
          const cur = evalCell(r, r.pos);
          if (cur && cur.loss > cur.gain * 1.4) {
            let bc = -1, bcost = Infinity;
            for (const c of G.nb[r.pos]) { if (c < 0 || occ.has(c) || danger.has(c)) continue;
              const sc = stepCost(ter, r.type, r.pos, c, foes); if (sc < bcost) { bcost = sc; bc = c; } }
            if (bc >= 0 && bcost <= ut.maxAP) dest.set(r.id, bc);
          }
        }
        continue;
      }
      const p = paths(r, true);
      let best = null, bs = -Infinity;
      for (const e of en) for (const a of G.nb[e.pos]) {
        if (a < 0 || occ.has(a) || claimed.has(a)) continue;
        const ev = evalCell(r, a);
        if (!ev) continue;
        const force = late && deathTurn(ev.tgt, turn, ter) >= myBest;
        if (!force) {
          if (ev.gain < ev.loss * 1.5) continue;
          let b = 0; for (const f of adjEn(a)) b += burst(f, r) / (1 + planned.get(f.id));
          const lastTank = raiders.filter(x => x.type === 'tank').length <= 1;
          if (r.hp - b < (lastTank ? 7 : 4)) continue;
        }
        let s = -1, c0 = Infinity;
        for (const c of [r.pos, ...G.nb[a]]) {
          if (c < 0 || (c !== r.pos && occ.has(c)) || stageUsed.has(c) || G.dist[c][a] !== 1) continue;
          if (danger.has(c) && !force) continue;
          const cc = (c === r.pos ? 0 : p.cost[c]) + (danger.has(c) ? 30 : 0);
          if (cc < c0 && stepCost(ter, r.type, c, a, foes) <= ut.maxAP) { c0 = cc; s = c; }
        }
        if (s < 0 || c0 === Infinity) continue;
        const sc = stepCost(ter, r.type, s, a, foes);
        const score = (ev.gain - ev.loss) * 10 + (force ? (ev.tgt === T ? 40 : 15) : 0) + (ev.tgt === T ? 2 : 0) + 4 / ev.tgt.hp
          + (planned.get(ev.tgt.id) > 0 ? 1.5 : 0) - (c0 + sc) * 0.03;
        if (score > bs) { bs = score; best = {r, a, s, sc, tgt:ev.tgt, c0, force}; }
      }
      if (!best) { dest.set(r.id, homeThreat ? dest.get(r.id) : null); continue; }
      claimed.add(best.a); stageUsed.add(best.s); planned.set(best.tgt.id, planned.get(best.tgt.id) + 1);
      plans.push(best);
    }
    for (const pl of plans) {
      const r = pl.r, ut = UT[r.type];
      if (r.pos !== pl.s) { dest.set(r.id, pl.s); continue; }
      const need = Math.min(ut.maxAP - 1, pl.sc + ut.ac - 1);
      const mates = plans.filter(q => q !== pl && q.tgt === pl.tgt);
      const matesReady = mates.every(q => (q.r.pos === q.s && q.r.ap >= Math.min(UT[q.r.type].maxAP - 1, q.sc + UT[q.r.type].ac - 1)) || q.c0 > 45);
      let go = r.ap >= need && matesReady;
      if (pl.force) go = ((turn >= 299 || ter[pl.tgt.pos] !== 'city') && r.ap >= need) || turn >= 305;
      dest.set(r.id, go ? pl.a : null);
    }
  }

  // 下达指令：每回合只给下一步，路线由自己规划（途中避开敌人身边的格子）。
  const orders = [];
  for (const u of my) {
    const d = dest.get(u.id);
    if (d == null || d === u.pos) { if (u.target !== null) orders.push({unit:u.id, target:null}); continue; }
    let step = firstStep(paths(u, true).prev, u.pos, d);
    if (step < 0) step = firstStep(paths(u, false).prev, u.pos, d);
    if (step < 0) { if (u.target !== null) orders.push({unit:u.id, target:null}); continue; }
    if (u.target !== step) orders.push({unit:u.id, target:step});
  }
  return orders;
}

export default function decide(state) {
  try { return run(state); } catch (e) { if (globalThis.process?.env?.WG_DEBUG) console.error(e); return []; }
}
