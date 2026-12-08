import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOrder,snapshot,COLS,SIZE,neighbors,newGame,moveCost,route,tick,attackDamage} from './game.mjs';
import {units as stats} from './game-data.mjs';

function unit(id,team,pos,path=[],type='infantry') {
  return {id,team,pos,path,type,ap:stats[type].maxAP,hp:stats[type].maxHP,facing:team === 0 ? 0 : 3};
}
function game(...units){return {turn:0,winner:null,units,terrain:Array(SIZE).fill('plain')}}
test('different board sizes keep independent geometry for routing and combat',()=>{
  const make = (cols,rows,pos) => newGame({
    terrain:Array(rows).fill('.'.repeat(cols)),
    units:[{team:0,type:'elite',pos},{team:1,type:'elite',pos:pos+cols}]
  });
  const narrow = make(4,11,3), wide = make(28,7,116);
  for (const g of [wide,narrow]) {
    const [a,b] = g.units, state = snapshot(g,0);
    assert.equal(state.cols * state.rows, g.terrain.length);
    assert.deepEqual(route(state,state.units[0],b.pos),[b.pos]);
    assert.equal(applyOrder(g,0,{unit:a.id,target:g.terrain.length}),'目标超出地图');
    assert.equal(g.neighbors[a.pos][1],b.pos);
    tick(g,()=>0);
    assert.equal(a.facing,1);
    assert.equal(b.facing,4);
    assert.ok(a.hp < stats.elite.maxHP && b.hp < stats.elite.maxHP);
  }
  assert.throws(()=>newGame({terrain:['..','.'],units:[]}),/terrain/);
});
test('map rows and deployment determine terrain, creation order and full starting stats',()=>{
  const map={terrain:Array(9).fill('.'.repeat(COLS)), units:[
    {team:1,type:'tank',pos:15},{team:0,type:'elite',pos:29}]};
  map.terrain[1]='MF=C...........';
  const g=newGame(map);
  assert.deepEqual(g.terrain.slice(15,19),['mountain','forest','road','city']);
  assert.deepEqual(g.units.map(u=>[u.id,u.pos,u.ap,u.hp,u.facing]),[[0,15,10,12,3],[1,29,18,12,0]]);
  assert.throws(()=>newGame({...map,terrain:['X'.repeat(COLS),...map.terrain.slice(1)]}));
  assert.throws(()=>newGame({...map,units:[map.units[0],map.units[0]]}));
});
test('orders use player ownership and routing, and private snapshots preserve enemy targets',()=>{
  const g=game(unit(0,0,0),unit(1,1,SIZE-1));
  assert.equal(applyOrder(g,0,{unit:0,target:4}),undefined);
  assert.deepEqual(g.units[0].path,[1,2,3,4]);
  assert.ok(applyOrder(g,1,{unit:0,target:null}));
  assert.ok(applyOrder(g,0,{unit:0,target:SIZE}));
  const state=snapshot(g,0);
  assert.equal(state.units[0].target,4);
  assert.equal(snapshot(g,1).units[0].target,null);
  state.terrain[0]='city'; state.units[0].hp=0;
  assert.equal(g.terrain[0],'plain'); assert.equal(g.units[0].hp,10);
  assert.equal(applyOrder(g,0,{unit:0,target:null}),undefined);
  assert.deepEqual(g.units[0].path,[]);
});
test('all spreadsheet terrain and movement cost combinations',()=>{
  const expected={plain:[[8,12,16],[3,4,4]],mountain:[[10,15,25],[12,15,18]],
    forest:[[10,15,20],[6,9,10]],road:[[6,10,12],[2,3,3]],city:[[8,12,16],[8,12,16]]};
  const g=game(),from=32,to=33,[a,b]=[neighbors[from][1],neighbors[from][5]];
  for(const [tile,tables] of Object.entries(expected)){
    g.terrain[to]=tile;
    for(const type of Object.keys(stats)){
      const u=unit(0,0,from,[],type);
      assert.deepEqual([[],[a],[a,b]].map(foes=>moveCost(g,u,from,to,new Set(foes))),tables[Number(type==='tank')]);
    }
  }
});
test('routing and execution respect vehicle movement and individual AP cap',()=>{
  const tank=unit(0,0,0,[],'tank'),g=game(tank,unit(1,1,SIZE-1));
  g.terrain[1]='mountain';
  assert.deepEqual(route(g,tank,1),[]);
  assert.ok(!route(g,tank,2).includes(1));
  g.terrain[1]='road';tank.path=route(g,tank,1);tick(g);
  assert.deepEqual([tank.pos,tank.ap],[1,8]);
  const elite=unit(0,0,32,[],'elite'),goal=33;
  const flankers=[neighbors[32][1],neighbors[32][5]].map((pos,i)=>unit(i+1,1,pos));
  const battle=game(elite,...flankers);
  elite.path=route(battle,elite,goal);assert.deepEqual(elite.path,[goal]);
  tick(battle);assert.deepEqual([elite.pos,elite.ap],[goal,2]);
});
test('attack matrix, critical tiers, zero damage and forest miss boundary',()=>{
  for(const [offense,defense,front,side] of [
    ['infantry','elite',1,2],['infantry','tank',0,0],['tank','infantry',4,4],['tank','tank',3,4]]){
    const a=unit(0,0,1,[],offense),b=unit(1,1,2,[],defense);
    assert.equal(attackDamage(a,b,'plain',()=>0),front);
    b.facing=0;assert.equal(attackDamage(a,b,'plain',()=>0),side);
  }
  const a=unit(0,0,1,[],'elite'),b=unit(1,1,2);
  b.facing=0;
  for(const [hp,bonus] of [[8,2],[7,1],[4,1],[3,0]]){
    a.hp=hp;assert.equal(attackDamage(a,b,'plain',()=>.999),3+bonus);
  }
  a.hp=12;
  assert.deepEqual([0,.33334,.66667].map(r=>attackDamage(a,b,'plain',()=>r)),[3,4,5]);
  assert.equal(attackDamage(a,b,'forest',()=>.1499),0);
  assert.equal(attackDamage(a,b,'forest',()=>.15),3);
});
test('tank pays 8 AP even on a forest miss; surviving city occupants heal on fourth turns',()=>{
  const tank=unit(0,0,1,[],'tank'),enemy=unit(1,1,2);
  tank.ap=7;enemy.ap=0;tank.hp=10;
  const g=game(tank,enemy);g.terrain[1]='city';g.terrain[2]='forest';
  tick(g,()=>0);assert.deepEqual([tank.ap,enemy.hp,tank.hp],[0,10,10]);
  enemy.pos=SIZE-1;
  for(let i=0;i<3;i++)tick(g);assert.equal(tank.hp,11);
  for(let i=0;i<8;i++)tick(g);assert.equal(tank.hp,12);
  tank.hp=1;enemy.pos=2;enemy.type='tank';enemy.ap=10;tank.ap=0;g.turn=3;
  tick(g,()=>0);assert.equal(g.units.includes(tank),false);
});
test('straight minimum-cost path and impassable two-flank entry',()=>{
  const u=unit(0,0,0),g=game(u,unit(1,1,SIZE-1));
  assert.deepEqual(route(g,u,4),[1,2,3,4]);
  const from=COLS*3+4,to=neighbors[from][0];u.pos=from;
  // Seal all other approaches to the destination.
  for(const p of neighbors[to])if(p!==from)g.units.push(unit(g.units.length,1,p));
  assert.deepEqual(route(g,u,to),[]);
});
test('simultaneous entry uses creation order, blocked friendly unit retains AP and order',()=>{
  const a=unit(0,0,0,[1]),b=unit(1,0,2,[1]),g=game(a,b,unit(2,1,134));
  tick(g);
  assert.deepEqual([a.pos,a.ap,a.path],[1,7,[]]);
  assert.deepEqual([b.pos,b.ap,b.path],[2,15,[1]]);
});
test('contact is evaluated after an attempted move, including blocked moves',()=>{
  const a=unit(0,0,1,[2,3]),b=unit(1,1,0);
  tick(game(a,b));assert.deepEqual(a.path,[3]);
  a.pos=1;a.ap=15;a.path=[2,3];b.pos=3;
  tick(game(a,b));assert.equal(a.pos,2);assert.deepEqual(a.path,[]);
  a.pos=1;a.ap=15;a.path=[2];b.pos=2;
  tick(game(a,b));assert.equal(a.pos,1);assert.deepEqual(a.path,[]);
});
test('unit saves AP for its order while adjacent, attack damage uses starting health',()=>{
  const a=unit(0,0,1,[2]),b=unit(1,1,0);
  a.ap=0;b.hp=6;tick(game(a,b),()=>.99);
  assert.deepEqual([a.ap,a.hp,b.ap,b.hp],[1,7,9,6]);
  for(const [hp,hit] of [[10,4],[7,4],[6,3],[4,3],[3,2]]){
    const x=unit(0,0,0),y=unit(1,1,1);x.hp=hp;y.ap=0;y.facing=0;
    tick(game(x,y),()=>.99);assert.equal(y.hp,10-hit);
  }
});
test('only the facing hex reduces damage, immediately and in all six directions',()=>{
  const center=4*COLS+7;
  for(let direction=0;direction<6;direction++) {
    const defender=unit(0,0,center);
    const front=unit(1,1,neighbors[center][direction]);
    const flank=unit(2,1,neighbors[center][(direction+1)%6]);
    defender.facing=direction;defender.ap=0;
    tick(game(defender,front,flank),()=>0);
    assert.equal(defender.hp,7);
    assert.equal(defender.facing,direction);
  }
});
test('both attackers turn before damage regardless of iteration order',()=>{
  for (const reversed of [false,true]) {
    const a=unit(0,0,1),b=unit(1,1,2);
    a.facing=3;b.facing=0;
    tick(reversed?game(b,a):game(a,b),()=>0);
    assert.deepEqual([a.facing,b.facing,a.hp,b.hp],[0,3,9,9]);
  }
});
test('successful step sets facing and an idle unit retains it',()=>{
  const center=4*COLS+7;
  for(let direction=0;direction<6;direction++) {
    const to=neighbors[center][direction],u=unit(0,0,center,[to]);
    const g=game(u,unit(1,1,0));u.ap=0;
    tick(g);assert.deepEqual([u.pos,u.facing],[center,0]);
    u.ap=15;tick(g);assert.deepEqual([u.pos,u.facing],[to,direction]);
    for(let t=0;t<8;t++) tick(g);
    assert.equal(u.facing,direction);
  }
});
test('interrupting contact overrides the step direction before incoming damage',()=>{
  const to=4*COLS+7, from=neighbors[to][3];
  const marcher=unit(0,0,from,[to,to+1]);
  const first=unit(1,1,neighbors[to][4]),second=unit(2,1,to+1);
  tick(game(marcher,first,second),()=>0);
  assert.deepEqual([marcher.pos,marcher.facing,marcher.path,marcher.hp],[to,4,[],9]);
});
test('blocked march only changes facing when contact interrupts the order',()=>{
  const from=4*COLS+7,to=from+1;
  const marcher=unit(0,0,from,[to]),blocker=unit(1,0,to),enemy=unit(2,1,0);
  marcher.facing=2;
  const g=game(marcher,blocker,enemy);tick(g);
  assert.deepEqual([marcher.pos,marcher.facing,marcher.path],[from,2,[to]]);
  enemy.pos=neighbors[from][5];tick(g,()=>0);
  assert.deepEqual([marcher.pos,marcher.facing,marcher.path,marcher.hp],[from,5,[],9]);
});
test('elimination and simultaneous final casualties end the match',()=>{
  for(const [hp,winner] of [[10,0],[1,-1]]){
    const a=unit(0,0,0),b=unit(1,1,1);a.hp=hp;b.hp=1;
    const g=game(a,b);tick(g,()=>0);assert.equal(g.winner,winner);
    const turn=g.turn;tick(g);assert.equal(g.turn,turn);
  }
});

test('every unit loses one HP each turn starting at 301, including idle units',()=>{
  const g=game(unit(0,0,0),unit(1,0,5),unit(2,1,134));
  g.turn=299;
  for (const hp of [10,9,8]) {
    tick(g);
    assert.deepEqual(g.units.map(u=>u.hp),[hp,hp,hp]);
    assert.equal(g.winner,null);
  }
});

test('combat and attrition share a casualty check before city healing',()=>{
  const a=unit(0,0,0), b=unit(1,1,1), c=unit(2,1,134);
  const g=game(a,b,c);
  g.turn=303; g.terrain[a.pos]='city'; g.terrain[c.pos]='city';
  a.hp=2; b.hp=2; c.hp=1;
  tick(g,()=>0);
  assert.deepEqual(g.units,[]);
  assert.equal(g.winner,-1);
});

test('surviving city occupants still heal and simultaneous attrition can decide a win',()=>{
  const a=unit(0,0,0), b=unit(1,1,134);
  const g=game(a,b);
  g.turn=303; g.terrain[a.pos]='city';
  a.hp=2; b.hp=1;
  tick(g);
  assert.deepEqual(g.units,[a]);
  assert.equal(a.hp,2);
  assert.equal(g.winner,0);
});
