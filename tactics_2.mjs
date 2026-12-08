import {COLS, neighbors} from './game.mjs';

function distance(a, b) {
  const ar = Math.floor(a / COLS), br = Math.floor(b / COLS);
  const dq = (a % COLS - Math.floor(ar / 2)) - (b % COLS - Math.floor(br / 2));
  const dr = ar - br;
  return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
}

// 每回合接收己方视角。返回 [] 会保留已有路线，target: null 会取消路线。
export default function decide({team, units}) {
  const enemies = units.filter(u => u.team !== team);
  const orders = [];
  for (const u of units.filter(u => u.team === team)) {
    if (enemies.some(e => neighbors[u.pos].includes(e.pos))) {
      if (u.target !== null) orders.push({unit:u.id, target:null});
      continue;
    }
    const closest = enemies.reduce((a,b) => distance(u.pos,a.pos) <= distance(u.pos,b.pos) ? a : b);
    if (u.target !== closest.pos) orders.push({unit:u.id, target:closest.pos});
  }
  return orders;
}
