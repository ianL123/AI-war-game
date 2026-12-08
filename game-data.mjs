// Fixed rules from 游戏数据.xlsx. Movement costs are indexed by occupied enemy flanks (0, 1, 2).
export const units = {
  infantry: {name:'列兵', badge:'双折线', maxAP:15, maxHP:10, attackCost:6, power:2, attack:'软攻', movement:'普通', defense:'普通'},
  elite: {name:'精锐部队', badge:'五角星', maxAP:18, maxHP:12, attackCost:6, power:3, attack:'软攻', movement:'普通', defense:'普通'},
  tank: {name:'坦克', badge:'坦克图标', maxAP:10, maxHP:12, attackCost:8, power:4, attack:'硬攻', movement:'履带', defense:'装甲'}
};

export const tiles = {
  plain: {name:'平原', color:'#94a981', 普通:[8,12,16], 履带:[3,4,4]},
  mountain: {name:'山地', color:'#415e47', 普通:[10,15,25], 履带:[12,15,18]},
  forest: {name:'林地', color:'#98b48a', 普通:[10,15,20], 履带:[6,9,10], missChance:0.15},
  road: {name:'公路', color:'#55595a', 普通:[6,10,12], 履带:[2,3,3]},
  city: {name:'城市', color:'#b39a63', 普通:[8,12,16], 履带:[8,12,16], healInterval:4, healAmount:1}
};
