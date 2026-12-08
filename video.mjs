import {createRequire} from 'node:module';
import {spawn, spawnSync} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join, parse} from 'node:path';
import {tiles, units as stats} from './game-data.mjs';

const width = 880, height = 544, radius = 29, spacing = Math.sqrt(3) * radius;
// WARGAME_VIDEO_SCALE=2 renders the same layout at 1760x1088 (sharper footage for editing).
const S = Math.max(1, Number(process.env.WARGAME_VIDEO_SCALE) || 1), pixelW = width * S, pixelH = height * S;
const colors = ['#d57439', '#478abe'];
const svg = content => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${pixelW}" height="${pixelH}" viewBox="0 0 ${width} ${height}" font-family="Microsoft YaHei, sans-serif">${content}</svg>`);
const hex = Array.from({length:6}, (_, i) => {
  const angle = i * Math.PI / 3 - Math.PI / 2;
  return [radius * Math.cos(angle), radius * Math.sin(angle)].join(',');
}).join(' ');
function center(i, cols) {
  const row = Math.floor(i / cols);
  return [spacing * (i % cols + (row % 2) / 2), row * 1.5 * radius];
}
function boardTransform(cols, rows) {
  const w = spacing * (cols + (rows > 1 ? 0.5 : 0));
  const h = radius * (2 + 1.5 * (rows - 1));
  const scale = Math.min(1, (width - 56) / w, 424 / h);
  const x = (width - (w - spacing) * scale) / 2;
  const y = 277 - (h / 2 - radius) * scale;
  return `translate(${x} ${y}) scale(${scale})`;
}
function label(x, y, value, size, color = '#edf3e7', anchor = 'start') {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" text-anchor="${anchor}">${value}</text>`;
}

function board({terrain, cols, rows, neighbors}) {
  const cells = terrain.map((tile, i) => {
    const [x,y] = center(i, cols);
    let detail = '';
    if (tile === 'forest') detail = '<path d="m-12 6 5-11 5 11z M1 2l5-11 5 11z" fill="#507551"/>';
    if (tile === 'mountain') detail = '<path d="m-14 8 10-15 5 7 5-9 11 17" fill="none" stroke="#9cae91" stroke-width="2"/>';
    if (tile === 'city' || tile === 'road') {
      for (const n of neighbors[i]) {
        if (terrain[n] !== 'city' && terrain[n] !== 'road') continue;
        const [nx,ny] = center(n, cols);
        detail += `<path d="M0 0 L${(nx-x)/2} ${(ny-y)/2}" stroke="#e4d1a6" stroke-width="2" stroke-dasharray="3 2"/>`;
      }
      if (tile === 'city') detail += '<path d="M-10 -7h8v12h-8z M1 -10h9v7H1z M2 1h9v7H2z" fill="#ebe1c5" stroke="#6a624b"/>';
    }
    return `<g transform="translate(${x} ${y})"><polygon points="${hex}" fill="${tiles[tile].color}" stroke="#b4c0a2"/>${detail}</g>`;
  });
  return svg('<rect width="100%" height="100%" fill="#29382e"/><path d="M24 53H856 M24 500H856" stroke="#596a5b"/>' +
    label(25,36,'兵棋对抗',24) + `<g transform="${boardTransform(cols, rows)}">${cells.join('')}</g>`);
}

const badges = {
  infantry:'<path d="m-6 0 6-4 6 4 M-6 5l6-4 6 4" fill="none" stroke="#202d29" stroke-width="2"/>',
  elite:'<path d="m0-8 2.3 5 5.7.8-4.2 4 1 5.7L0 4.8l-4.8 2.7 1-5.7-4.2-4 5.7-.8z"/>',
  tank:'<path d="M-8-7H6v3H-8z M-8 4H6v3H-8z M-6-3h9v6h-9z M2-1h8v2H2z"/>'
};
function marker(u, cols) {
  const [x,y] = center(u.pos, cols), data = stats[u.type];
  const level = 15 - 30 * u.hp / data.maxHP;
  return `<g transform="translate(${x} ${y})">
    <path transform="rotate(${u.facing*60})" d="M10 -13L22 0 10 13A16.4 16.4 0 1 1 10 -13Z" fill="white" stroke="#28332b" stroke-width="1.5"/>
    <circle r="15" fill="${u.team ? '#bfd9f0' : '#f9d3b2'}"/>
    <rect x="-15" y="${level}" width="30" height="${15-level}" fill="${colors[u.team]}" clip-path="url(#disc)"/>
    <g fill="#202d29">${badges[u.type]}</g>
    <rect x="-15" y="19" width="30" height="4" fill="#24382c"/>
    <rect x="-14" y="20" width="${28*u.ap/data.maxAP}" height="2" fill="#dfedbf"/></g>`;
}
const portraits = {
  my_strategy_opus: ['Opus','Claude_大_Opus.png', 833, 110],
  my_strategy_fable: ['Fable','Claude_特大_Fable.png', 838, 112],
  my_strategy_ds: ['Deepseek','DeepSeek_大.png', 830, 120],
  my_strategy_astra: ['Astra','GPT_大_Astra.png', 836, 112],
  my_strategy_sol: ['Sol','GPT_小_Sol.png', 834, 125]
};

async function portrait(sharp, script) {
  const key = parse(script).name, entry = portraits[key];
  if (!entry) return {name:key.replace(/[<>&]/g, '').slice(0,12)};
  const [name, file, x, y] = entry;
  const path = fileURLToPath(new URL('./characters/' + file, import.meta.url));
  const png = await sharp(path).extract({left:x-110, top:y-110, width:220, height:220}).resize(Math.min(220, 128 * S)).png().toBuffer();
  return {name, image:'data:image/png;base64,' + png.toString('base64')};
}

function contestant(player, team, x, y, r, status) {
  const tint = colors[team];
  const glow = status === '胜' ? '#ffd35c' : '#a5adb3';
  const ring = status ? `<circle r="${r+5}" fill="${glow}" opacity=".28"/><circle r="${r+2}" fill="${glow}"/>` : '';
  const face = player.image ? `<image x="${-r}" y="${-r}" width="${2*r}" height="${2*r}" href="${player.image}" xlink:href="${player.image}" clip-path="url(#face${r})"/>` : '';
  const badge = status ? `<g transform="translate(${r*.8} ${r*.65})"><circle r="9" fill="${glow}"/>${label(0,5,status,13,'#202820','middle')}</g>` : '';
  return `<g transform="translate(${x} ${y})">${ring}<circle r="${r}" fill="${tint}"/>${face}${badge}${label(r+10,r*.35,player.name,r,'#f6f6ee')}</g>`;
}

function overlay(game, mode, players, seed) {
  const status = team => mode === 'result' && [0,1].includes(game.winner) ? (team === game.winner ? '胜' : '负') : '';
  const pair = (left, middle, right, y, r) => contestant(players[0],0,left,y,r,status(0)) +
    label(middle,y+r*.35,'VS',r*.8,'#d6ceb1','middle') + contestant(players[1],1,right,y,r,status(1));
  return svg('<defs><clipPath id="disc"><circle r="15"/></clipPath>' +
    [18,36].map(r => `<clipPath id="face${r}"><circle r="${r}"/></clipPath>`).join('') + '</defs>' +
    label(160,35,'第 ' + game.turn + ' 回合',19) + pair(551,690,735,27,18) +
    label(25,528,'种子 ' + seed,16,'#c2ceb9') + `<g transform="${boardTransform(game.cols, game.rows)}">${game.units.map(u => marker(u, game.cols)).join('')}</g>` +
    (mode === 'result' && ![0,1].includes(game.winner) ? label(440,35,'平局',23,'#ffe094','middle') : '') +
    (mode === 'intro' ? '<rect x="0" y="215" width="880" height="114" fill="#19271f" opacity=".94"/>' +
      pair(200,440,520,272,36) : ''));
}

function loadSharp() {
  for (const base of [import.meta.url, process.execPath]) {
    const require = createRequire(base);
    try { return require('sharp'); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  }
  throw Error('当前 Node.js 运行时缺少 sharp，无法绘制视频');
}
async function findEncoder() {
  const candidates = process.env.FFMPEG_PATH ? [process.env.FFMPEG_PATH] : ['ffmpeg'];
  if (!process.env.FFMPEG_PATH && process.platform === 'win32' && process.env.ProgramFiles) {
    // 剪映也附带 FFmpeg，可直接调用，无需写入 PATH。
    const apps = join(process.env.ProgramFiles, 'JianyingPro', 'Apps');
    for (const version of (await readdir(apps).catch(() => [])).sort().reverse())
      candidates.push(join(apps, version, 'ffmpeg.exe'));
  }
  for (const file of candidates) {
    const probe = spawnSync(file, ['-hide_banner','-encoders'], {encoding:'utf8',windowsHide:true});
    if (probe.status !== 0) continue;
    if (/\blibx264\b/.test(probe.stdout)) return {file, options:['-c:v','libx264','-crf','20']};
    if (/\bh264_mf\b/.test(probe.stdout)) return {file, options:['-c:v','h264_mf','-b:v','4M']};
    return {file, options:['-c:v','mpeg4','-q:v','3']};
  }
  throw Error('找不到可用的 FFmpeg，可通过 FFMPEG_PATH 指定现有可执行文件');
}

export async function openVideo(path, game, scripts, seed) {
  const sharp = loadSharp(), encoder = await findEncoder();
  const players = await Promise.all(scripts.map(script => portrait(sharp, script)));
  const background = await sharp(board(game)).removeAlpha().raw().toBuffer();
  const raw = {width:pixelW, height:pixelH, channels:3};
  const proc = spawn(encoder.file, ['-nostdin','-v','error','-f','rawvideo','-pix_fmt','rgb24',
    '-s',pixelW+'x'+pixelH,'-framerate','5','-i','pipe:0','-vf','fps=30',
    ...encoder.options,'-pix_fmt','yuv420p','-movflags','+faststart','-f','mp4',path],
    {stdio:['pipe','ignore','pipe'],windowsHide:true});
  let diagnostic = '';
  proc.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
  proc.stdin.on('error', error => { diagnostic ||= error.message; });
  const closed = new Promise(resolve => {
    proc.once('error', error => { diagnostic = error.message; });
    proc.once('close', resolve);
  });
  return {
    async frame(game, mode, repeats = 1) {
      const pixels = await sharp(background,{raw}).composite([{input:overlay(game,mode,players,seed)}]).removeAlpha().raw().toBuffer();
      for (let i = 0; i < repeats; i++) await new Promise((resolve, reject) => proc.stdin.write(pixels, error =>
        error ? reject(Error(diagnostic || error.message)) : resolve()));
    },
    async finish() {
      proc.stdin.end();
      if (await closed !== 0) throw Error('视频编码失败：' + diagnostic);
    },
    async close() {
      if (proc.exitCode === null) proc.kill();
      await closed;
    }
  };
}
