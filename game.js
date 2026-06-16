'use strict';
/* ============================================================
   佐伊的笔记本 —— 《双影奇境》同人复刻小游戏
   叙事驱动关卡：旁白一句句写出来，铅笔应剧情画路，
   橡皮擦反派追逐，蜡笔龙伙伴飞越裂谷。
   2D 涂鸦世界 × 3D 真实文具。
   ============================================================ */

const cvs = document.getElementById('game');
const ctx = cvs.getContext('2d');
const W = 960, H = 540;
// 高分屏：放大画布像素密度（封顶 2x，低端机不至于性能崩），逻辑坐标仍是 960×540
const DPR = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
cvs.width = W * DPR;
cvs.height = H * DPR;
const WORLD_W = 7400;
const GROUND_Y = 470;
const GRAVITY = 0.7;
// 手写感字体栈：苹果/Win 走涂鸦体，其余系统逐级回退到楷体，最后到无衬线
const FONT = '"Comic Sans MS","Chalkboard SE","Hannotate SC","Xingkai SC","STKaiti","KaiTi","PingFang SC","Microsoft YaHei",cursive';

let frame = 0, jitterPhase = 0;
let mode = 'menu';            // 'menu' | 'play' | 'win'
let paused = false;
let camX = 0;
let deaths = 0, gotStars = 0;
let startFrame = 0, winFrame = 0;
let players = [];
let particles = [];
let narration = null;         // {text, t0, played, layer}

/* ---------------- 进度存档（localStorage） ---------------- */
const SAVE_KEY = 'zoe_save';
function saveProgress(n, cpx) {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify({ n, cp: cpx, stars: gotStars, deaths })); } catch (e) {}
}
function loadProgress() {
  try { return JSON.parse(localStorage.getItem(SAVE_KEY)); } catch (e) { return null; }
}
function clearProgress() {
  try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
}
let savedGame = loadProgress();   // 封面读取上次进度

/* ---------------- 镜头与演出 ---------------- */
const cam = { cx: W / 2, cy: H / 2, zoom: 1 };
let cineQ = [], cine = null;  // 运镜队列：{x,y,zoom,dur,t,lock}
let letterbox = 0;            // 电影遮幅条高度
let slowmo = 0, hitStop = 0;  // 慢动作 / 打击卡帧（剩余帧数）
let flip = 0;                 // 翻页转场剩余帧数
const FLIP_MAX = 36;
function playCine(x, y, zoom, dur, lock) {
  cineQ.push({ x, y, zoom, dur, t: 0, lock: lock !== false });
}

/* ---------------- 伪随机（手绘抖动 “沸腾线条”） ---------------- */
function sr(n) {
  const x = Math.sin(n * 127.1 + jitterPhase * 311.7) * 43758.5453;
  return x - Math.floor(x);
}
const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
const easeInCubic = t => t * t * t;

/* ---------------- 简易音效 ---------------- */
let AC = null, master = null;
let muted = false;
try { muted = localStorage.getItem('zoe_muted') === '1'; } catch (e) {}
function ensureAudio() {
  if (!AC) {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    master = AC.createGain();
    master.gain.value = muted ? 0 : 1;
    master.connect(AC.destination);
  }
  return master;
}
function setMuted(m) {
  muted = m;
  try { localStorage.setItem('zoe_muted', m ? '1' : '0'); } catch (e) {}
  if (master) master.gain.value = m ? 0 : 1;
}
function beep(freq, dur, type, vol) {
  try {
    const out = ensureAudio();
    const o = AC.createOscillator(), g = AC.createGain();
    o.type = type || 'square';
    o.frequency.value = freq;
    g.gain.value = vol || 0.04;
    o.connect(g); g.connect(out);
    o.start();
    g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
    o.stop(AC.currentTime + dur);
  } catch (e) {}
}

/* ---------------- 程序化背景音乐 ----------------
   三套主题随剧情切换：calm 童话圆舞曲 / chase 追逐 / boss 重鼓 */
const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);
const music = { state: 'none', step: 0, nextT: 0 };
function setMusic(s) {
  if (music.state === s) return;
  music.state = s;
  music.step = 0;
}
// midi <= 127 视为音高，>127 视为原始频率(Hz)
function tone(t, midi, dur, type, vol, slideHz) {
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type;
  o.frequency.setValueAtTime(midi > 127 ? midi : NOTE(midi), t);
  if (slideHz) o.frequency.exponentialRampToValueAtTime(slideHz, t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
  o.connect(g); g.connect(master || AC.destination);
  o.start(t); o.stop(t + dur + 0.03);
}
const CALM_BASS = [48, 43, 45, 41];                                  // C G Am F
const CALM_CHORD = [[60, 64, 67], [59, 62, 67], [57, 60, 64], [57, 60, 65]];
const CALM_MEL = [
  72, 0, 76, 0, 79, 0, 76, 0, 72, 0, 74, 0,
  71, 0, 74, 0, 79, 0, 74, 0, 71, 0, 72, 0,
  69, 0, 72, 0, 76, 0, 81, 0, 79, 0, 76, 0,
  72, 0, 74, 0, 76, 0, 74, 0, 72, 0, 0, 0,
];
const CHASE_RIFF = [33, 33, 36, 33, 31, 31, 39, 38];                 // 小调低音
function scheduleStep(state, step, t) {
  if (state === 'calm') {
    const s12 = step % 12, bar = Math.floor(step / 12) % 4;
    if (s12 === 0) tone(t, CALM_BASS[bar] - 12, 0.4, 'triangle', 0.05);
    if (s12 === 4 || s12 === 8) {
      for (const n of CALM_CHORD[bar]) tone(t, n, 0.18, 'triangle', 0.016);
    }
    const m = CALM_MEL[step % CALM_MEL.length];
    if (m) tone(t, m, 0.3, 'sine', 0.035);
  } else if (state === 'chase') {
    const s8 = step % 8;
    tone(t, CHASE_RIFF[s8], 0.12, 'sawtooth', 0.04);
    tone(t, 7000, 0.03, 'square', 0.008);                            // 急促的“镲”
    if (s8 === 0 || s8 === 4) tone(t, 130, 0.12, 'sine', 0.09, 40);  // 鼓点
    if (s8 === 6) tone(t, 57, 0.1, 'square', 0.025);
    if (step % 32 >= 24 && step % 2 === 0) {
      tone(t, 69 + [0, 3, 7, 10][(step % 32 - 24) / 2], 0.1, 'square', 0.02);
    }
  } else if (state === 'boss') {
    const s12 = step % 12;
    if (s12 === 0 || s12 === 6) tone(t, 120, 0.18, 'sine', 0.11, 38); // 重踏
    if (s12 === 3 || s12 === 9) tone(t, 800, 0.06, 'square', 0.02, 200);
    if (s12 === 0) tone(t, 28, 0.8, 'sawtooth', 0.035);               // 低音轰鸣
    if (s12 === 6) for (const n of [50, 53, 56]) tone(t, n, 0.14, 'sawtooth', 0.014);
    if (s12 === 10 && Math.floor(step / 12) % 2) tone(t, 40, 0.3, 'sawtooth', 0.02);
  }
}
function updateMusic() {
  if (!AC || music.state === 'none') return;
  if (music.nextT < AC.currentTime - 0.25) music.nextT = AC.currentTime + 0.03;
  const stepDur = music.state === 'chase' ? 0.14 : music.state === 'boss' ? 0.2 : 0.23;
  while (music.nextT < AC.currentTime + 0.25) {
    scheduleStep(music.state, music.step, music.nextT);
    music.nextT += stepDur;
    music.step++;
  }
}

/* ---------------- 关卡数据 ---------------- */
// 实心地面块（erasable 的会被橡皮擦真正擦掉）
const solids = [
  { x: -60,  y: GROUND_Y, w: 1360, h: 90 },                 // 第1页
  { x: 1950, y: GROUND_Y, w: 550,  h: 90, erasable: true }, // 第2页 A
  { x: 2600, y: GROUND_Y, w: 250,  h: 90, erasable: true }, // 第2页 B
  { x: 2950, y: GROUND_Y, w: 300,  h: 90 },                 // 安全崖台
  { x: 4350, y: GROUND_Y, w: 190,  h: 90 },                 // 着陆台
  { x: 4540, y: GROUND_Y, w: 160,  h: 90, rewritable: true },// 会被佐伊改稿擦掉的一段
  { x: 4700, y: GROUND_Y, w: 540,  h: 90 },                 // 洞穴前半
  { x: 5420, y: GROUND_Y, w: 1980, h: 90 },                 // 洞穴后半 + 墨水怪物的战场
];
const oneways = [
  { x: 430, y: 370, w: 110 },
];
// 剧情触发后铅笔依次画出的路
const sketches = [
  { x: 1340, y: 430, w: 140, progress: 0, lift: 0 },
  { x: 1560, y: 360, w: 140, progress: 0, lift: 0 },
  { x: 1790, y: 420, w: 130, progress: 0, lift: 0 },
];
let sketchesArmed = false;
const springs = [
  { x: 840, y: GROUND_Y - 22, w: 50, h: 22, anim: 0 },
];
// 星星
const starList = [
  [480, 315], [700, 420], [880, 255], [1395, 380], [1625, 310],
  [1855, 370], [2300, 420], [2550, 400], [2900, 400],
  [3650, 295], [3900, 265], [4150, 295],
  [5110, 315], [5320, 375], [5640, 335], [5720, 410],
  [6150, 420], [6500, 400], [6850, 415],
].map(p => ({ x: p[0], y: p[1], got: false, ph: Math.random() * 6.28 }));
const TOTAL_STARS = starList.length;
const checkpoints = [
  { x: 1980, active: false },
  { x: 3180, active: false },
  { x: 4450, active: false },
  { x: 5470, active: false },
  { x: 6480, active: false },
];
const goal = { x: 7050, y: GROUND_Y - 130, w: 95, h: 130 };

/* ---------------- 黑蜡笔山洞：黑暗、追光、解谜 ---------------- */
const CAVE_X0 = 4700, CAVE_X1 = 5860;
const FF_WAY = [
  [4760, 370], [4900, 400], [5050, 330], [5110, 280], [5240, 380],
  [5330, 400], [5420, 400], [5560, 360], [5640, 310], [5760, 390], [5860, 410],
];
const firefly = { x: 4760, y: 370, on: false };
// 守门人猫头鹰与问答谜题
const owl = { x: 5690, y: GROUND_Y - 28, mood: 0 };  // mood>0 高兴 / <0 生气
/* 守门人题库：专挑玩家“刚刚亲历过”的事来问，正确选项是拐了个弯的那个。
   q 题目 / a 三个选项 / c 正确序号 / t 答错时猫头鹰的专属吐槽 / r 答对后的点评 / h 卡住时的提示 */
const QUIZ_POOL = [
  { q: '那块一路追你的大橡皮，它最想擦掉的，其实是——',
    a: ['你', '你脚下的路', '它自己'], c: 2,
    t: '「再想想。一个拼命逃跑的东西，最想抹掉的往往是它自己。」',
    r: '「擦着擦着，它把自己也擦没了。」' },
  { q: '刚才带你飞过断崖的小绿龙，是用什么变出来的？',
    a: ['魔法', '一颗龙蛋', '一支铅笔'], c: 2,
    t: '「这页纸上可没有魔法。再想想，是谁画了它？」',
    r: '「佐伊画了三笔，它就扑棱棱地飞起来了。」' },
  { q: '山洞里那只萤火虫，为什么肯替你提灯引路？',
    a: ['它怕黑', '你喂了它糖', '故事得有点光，才写得下去'], c: 2,
    t: '「它才不怕黑呢。再猜一次。」',
    r: '「黑乎乎的一页，总得给你留个亮儿。」' },
  { q: '佐伊明明画好了路，刚才为什么又擦掉重画？',
    a: ['她画错了', '她嫌太丑', '她嫌太顺，不够好玩'], c: 2,
    t: '「不是画错。想想她擦之前，嘟囔了句什么。」',
    r: '「太顺的故事，她可看不上眼。」' },
  { q: '我越用越短，故事却越写越长。猜猜我是谁？',
    a: ['你的耐心', '一根蜡烛', '铅笔'], c: 2,
    t: '「会写字的那个东西。再想想。」',
    r: '「写一行，矮一截——可故事，长高了。」' },
  { q: '说真的：是谁，让佐伊在这本本子里又跑又跳的？',
    a: ['佐伊自己', '她妈妈', '正端着屏幕的你'], c: 2,
    t: '「她可不会自己动。是谁的手指在按键？」',
    r: '「对，就是你。别躲，我看得见。」' },
  { q: '我守这道墨水门，守了多久了？',
    a: ['整整一百年', '从你踏进山洞那一刻', '守到你答对为止'], c: 1,
    t: '「我没那么老。想想我是什么时候睁开眼的？」',
    r: '「门一开，我也就该消失啦。」' },
  { q: '什么门，你越使劲推，它反而关得越紧？',
    a: ['生锈的铁门', '我背后这扇墨水门', '你心里那扇'], c: 2,
    t: '「蛮力推不开的那种。再想想。」',
    r: '「它认的是勇气，不是力气。」' },
];
/* 压轴题：c = -1 表示怎么选都算对（出其不意的反转），随机抽一道 */
const FINAL_QS = [
  { q: '最后一题——你，确定要回答这一题吗？',
    a: ['确定', '不确定', '你别问我啊'], c: -1,
    r: '「哈，其实你碰哪个我都放行——会犹豫的人，也配过门。」' },
  { q: '最后一题：下面哪个，才是正确答案？',
    a: ['左边这个', '中间这个', '右边这个'], c: -1,
    r: '「全对。能走到这儿的人，没有答错的资格。」' },
  { q: '最后一题：把手举起来，碰哪个都行。',
    a: ['碰这个', '要不这个', '随便啦——'], c: -1,
    r: '「看，勇敢其实很简单——碰下去，就好。」' },
];
// 动态题：守门人当场报出你这局的真实数字（被擦次数 / 摘星数），答案藏在左上角 HUD
function makeCountQuestion() {
  const useStars = Math.random() < 0.5;
  const n = useStars ? gotStars : deaths;
  const set = new Set([n]);
  while (set.size < 3) {
    let d = n + (Math.floor(Math.random() * 4) + 1) * (Math.random() < 0.5 ? -1 : 1);
    if (d < 0) d = n + set.size + 1;
    set.add(d);
  }
  const arr = [...set].sort(() => Math.random() - 0.5);
  const a = arr.map(v => v + (useStars ? ' 颗' : ' 次'));
  const c = arr.indexOf(n);
  if (useStars) return {
    q: '你一路上，顺手摘了几颗星星？', a, c,
    t: '「天上那点小事，我看得最清。别想蒙我。」',
    h: '「提示：屏幕左上角那颗星后面，明明白白写着呢。」',
    r: '「眼神不错，一颗都没数错。」',
  };
  return {
    q: '老实说——刚才你被橡皮擦掉、又重来了几次？', a, c,
    t: '「我一直数着呢，赖是赖不掉的。」',
    h: '「提示：左上角那个红色的 ✗ 后面，就是答案。」',
    r: n === 0 ? '「一次都没栽？……行吧，算你有两下子。」' : '「诚实。这一点，我喜欢。」',
  };
}
const BUBBLE_POS = [[5555, 335], [5648, 290], [5740, 335]];
const quiz = { started: false, active: false, qs: [], idx: 0, cool: 0, sel: -1, ok: false, miss: 0 };
// 只有被萤火虫照到才存在的平台
const cavePlats = [
  { x: 5270, y: 425, w: 110 },
  { x: 5060, y: 355, w: 100 },
  { x: 5590, y: 375, w: 100 },
];
const inkGate = { x: 5760, y: GROUND_Y - 170, w: 36, h: 170, open: false, anim: 0 };

/* ---------------- 终幕反转：橡皮擦的回归（已被用得只剩一小块） ---------------- */
const finale = { state: 'none', x: 6905, y: -240, vy: 0, t: 0, w: 52, h: 60 };

/* ---------------- 改稿时刻：佐伊嫌路太顺，当场擦掉重画 ---------------- */
const REWRITE_X0 = 4540, REWRITE_X1 = 4700;
const REWRITE_STONES = [
  { x: 4568, y: 432, w: 52 },
  { x: 4648, y: 398, w: 52 },
];
const rewrite = { state: 'none', t: 0, prog: 0 };  // none|think|erase|redraw|done
let darkness = 0;
const darkCvs = document.createElement('canvas');
darkCvs.width = W; darkCvs.height = H;
const dctx = darkCvs.getContext('2d');
function platLit(pl) {
  if (!firefly.on) return false;
  return Math.hypot(pl.x + pl.w / 2 - firefly.x, pl.y - firefly.y) < 185;
}

/* ---------------- 墨水怪物与蜡笔剑 ---------------- */
let monsters = [];
let swordItems = [];
let doorLocked = true;
let camShake = 0;
function spawnMonster(x, big) {
  monsters.push({
    x, big,
    w: big ? 92 : 44, h: big ? 84 : 40,
    y: big ? -320 : -220,
    vx: 0, vy: 0,
    hp: big ? 8 : 3, maxHp: big ? 8 : 3,
    hurtT: 0, hopT: 50, dead: false,
    seed: Math.random() * 100,
  });
}

/* ---------------- 剧情节拍（旁白 + 事件） ----------------
   双层叙事：story = 十岁佐伊写在笔记本里的故事（带「」）
             memory = 多年后回看这本笔记本的声音            */
const beats = [
  { x: 110,  ev: null, layer: 'memory', text: '这本笔记本，是佐伊十岁那年的。字迹歪歪扭扭，第一页写着——' },
  { x: 430,  ev: null, layer: 'story',  text: '「从前，有一个想去远方的小女孩。她的名字，也叫佐伊。」' },
  { x: 760,  ev: null, layer: 'memory', text: '写到这里，十岁的佐伊卡住了。她还没想好，路要通向哪里。' },
  { x: 1080, ev: 'drawPath', layer: 'story', text: '「没关系，」她在页边补了一句，「想不出来的路，就让铅笔先画着。」' },
  { x: 2050, ev: 'startChase', layer: 'story', text: '「可是有一天，橡皮擦闯进了故事——它想把一切都擦掉！快跑！」' },
  { x: 3060, ev: null, layer: 'memory', text: '佐伊后来才明白：把写坏的地方擦掉，并不会让故事变好，只会留下空白。' },
  { x: 3220, ev: 'spawnDragon', layer: 'story', text: '「别哭，」她翻开新的一页，画了一只会飞的朋友，「它会带你过去的。」' },
  { x: 4500, ev: 'startRewrite', layer: 'story', text: '「飞过断崖，前面就是山洞了。」可写到这里，佐伊忽然停住了笔——“这就走到了？也太顺利了吧。”' },
  { x: 4720, ev: 'enterCave', layer: 'story', text: '「重新画好的路，通进用黑蜡笔涂成的山洞。一只萤火虫提着灯，在前面等她。」' },
  { x: 4880, ev: null, layer: 'story', text: '「山洞的尽头坐着一位守门人。想要过去，就得答对它的三个问题。」' },
  { x: 5200, ev: null, layer: 'memory', text: '那几页，佐伊涂掉了整整一支黑蜡笔。妈妈还以为她在生气。' },
  { x: 5950, ev: 'spawnMonsters', layer: 'story', text: '「但每个故事的最后，总会有怪物。」十岁的佐伊对此非常确定。' },
  { x: 6100, ev: 'drawSwords', layer: 'story', text: '「所以勇敢的人，要有一把剑。」这一笔，她画得特别认真。' },
  { x: 6500, ev: 'spawnBoss', layer: 'story', text: '「最大的那团影子挡在结局前面。它的名字，叫做：不敢写完。」' },
  { x: 6890, ev: null, cond: 'unlocked', layer: 'memory', text: '最后一页写着：「每个故事的结尾，都是下一个故事的开头。」后来，佐伊真的成了作家。' },
];

/* ---------------- 橡皮擦追逐战 ---------------- */
const chase = {
  active: false, finished: false,
  x: 1830, y: -220, w: 118, h: 138,
  phase: 'drop', t: 0, sink: 0,
};
const CHASE_STOP = 2950;      // 橡皮擦止步的崖边
function erasedFront() {
  if (chase.finished) return CHASE_STOP - 6;
  if (chase.active) return Math.min(chase.x + chase.w * 0.55, CHASE_STOP - 6);
  return -9999;
}
function solidList() {
  const f = erasedFront();
  const list = solids.filter(s => !(s.erasable && s.x + s.w < f) &&
                                  !(s.rewritable && rewrite.prog >= 1));
  if (!inkGate.open) list.push(inkGate);   // 墨水之门未解开时是实体墙
  return list;
}

/* ---------------- 蜡笔龙伙伴 ---------------- */
const PERCH_X = 3290, PERCH_Y = 412;
const FLY_END_X = 4470, FLY_LEN = FLY_END_X - PERCH_X;
const dragon = {
  state: 'none',   // none | arriving | wait | fly | landed
  x: PERCH_X, y: PERCH_Y, t: 0, dx: 0, holdT: 0,
};
function dragonRect() {
  return { x: dragon.x + 15, y: dragon.y, w: 95, h: 16 };
}

/* ---------------- 输入 ---------------- */
const keys = {}, pressed = {};
// 屏幕空间点击区：绘制时登记，pointerdown 时派发（菜单/暂停/静音按钮）
let clickAreas = [];
function addClick(x, y, w, h, action) { clickAreas.push({ x, y, w, h, action }); }
function backToMenu() { mode = 'menu'; paused = false; savedGame = loadProgress(); }

addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (!e.repeat) pressed[e.code] = true;
  keys[e.code] = true;
  ensureAudio();   // 用首次按键手势初始化音频

  if (mode === 'menu') {
    if (e.code === 'Digit1' || e.code === 'Numpad1') startGame(1);
    if (e.code === 'Digit2' || e.code === 'Numpad2') startGame(2);
    if (e.code === 'KeyC' && savedGame) startGame(savedGame.n, savedGame.cp);
  } else if (mode === 'win') {
    if (e.code === 'KeyR' || e.code === 'Enter' || e.code === 'Space') startGame(players.length);
    if (e.code === 'Escape') backToMenu();
  } else {   // play
    if (e.code === 'KeyM') setMuted(!muted);
    if (e.code === 'KeyR') startGame(players.length);
    if (e.code === 'Escape' || e.code === 'KeyP') paused = !paused;
  }
});
addEventListener('keyup', e => { keys[e.code] = false; });

/* ---------------- 触屏输入（H5 移动端） ----------------
   虚拟按键直接模拟键盘 keys/pressed，游戏逻辑零改动 */
const TOUCH = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
const touchBtns = [
  { id: 'left',  x: 84,      y: H - 70, r: 46, code: 'ArrowLeft',  icon: '◀' },
  { id: 'right', x: 198,     y: H - 70, r: 46, code: 'ArrowRight', icon: '▶' },
  { id: 'atk',   x: W - 198, y: H - 70, r: 40, code: 'KeyJ',       icon: '⚔' },
  { id: 'jump',  x: W - 84,  y: H - 70, r: 50, code: 'Space',      icon: '跳' },
];
const MENU_BTNS = [
  { x: W / 2 - 250, y: 352, w: 230, h: 64, n: 1, label: '✎ 单人闯关' },
  { x: W / 2 + 20,  y: 352, w: 230, h: 64, n: 2, label: '✎✎ 双人合作' },
];
const touchPts = {}, touchKeys = {};
function canvasPos(e) {
  const r = cvs.getBoundingClientRect();
  // 竖屏时画布被 CSS 旋转了 90°（铺满屏幕），手指坐标要反向旋转回逻辑坐标
  if (r.height > r.width) {
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const dx = e.clientX - cx, dy = e.clientY - cy;
    const Wd = r.height, Hd = r.width;     // 旋转前的显示宽 / 高
    const lx = dy, ly = -dx;               // rotate(90°) 的逆变换
    return { x: (lx / Wd + 0.5) * W, y: (ly / Hd + 0.5) * H };
  }
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
function hitBtn(pt) {
  for (const b of touchBtns) {
    if ((pt.x - b.x) ** 2 + (pt.y - b.y) ** 2 < (b.r + 16) ** 2) return b.id;
  }
  return null;
}
function syncTouchKeys() {
  for (const b of touchBtns) {
    const down = Object.values(touchPts).includes(b.id);
    if (down && !touchKeys[b.code]) { keys[b.code] = true; pressed[b.code] = true; }
    if (!down && touchKeys[b.code]) keys[b.code] = false;
    touchKeys[b.code] = down;
  }
}
cvs.addEventListener('pointerdown', e => {
  e.preventDefault();
  ensureAudio();   // 用首次触摸手势解锁音频
  if (AC && AC.state === 'suspended') AC.resume();
  const pt = canvasPos(e);
  // 1) 先派发屏幕 UI 点击区（菜单按钮、暂停面板、暂停/静音图标）
  for (const a of clickAreas) {
    if (pt.x >= a.x && pt.x <= a.x + a.w && pt.y >= a.y && pt.y <= a.y + a.h) { a.action(); return; }
  }
  // 2) 结算页：点屏幕重读
  if (mode === 'win') { if (frame - winFrame > 60) startGame(players.length); return; }
  // 3) 游玩中且未暂停：虚拟摇杆
  if (mode === 'play' && !paused) {
    const id = hitBtn(pt);
    if (id) { touchPts[e.pointerId] = id; syncTouchKeys(); }
  }
});
cvs.addEventListener('pointermove', e => {
  if (touchPts[e.pointerId] !== undefined) {
    touchPts[e.pointerId] = hitBtn(canvasPos(e));   // 手指可在 ◀▶ 间滑动切换
    syncTouchKeys();
  }
});
for (const evName of ['pointerup', 'pointercancel']) {
  addEventListener(evName, e => {
    if (touchPts[e.pointerId] !== undefined) {
      delete touchPts[e.pointerId];
      syncTouchKeys();
    }
  });
}
cvs.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
cvs.addEventListener('touchmove', e => e.preventDefault(), { passive: false });

// 切到后台：游玩中自动暂停，并挂起音频；回到前台恢复音频
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (mode === 'play') paused = true;
    for (const k in keys) keys[k] = false;   // 别让按键卡在按下态
    if (AC) AC.suspend();
  } else if (AC && !muted) {
    AC.resume();
  }
});

/* ---------------- 玩家 ---------------- */
function makePlayer(name, colors, ctrl, x) {
  return {
    name, colors, ctrl,
    x, y: GROUND_Y - 48, w: 26, h: 46,
    vx: 0, vy: 0,
    onGround: false, onDragon: false, jumps: 0, coyote: 0,
    face: 1, anim: 0, dead: 0,
    hasSword: false, attackT: 0, attackCd: 0,
    inv: 0,
    spawnX: x, spawnY: GROUND_Y - 48,
    seed: Math.random() * 1000,
    atGoal: false,
  };
}

function startGame(n, resumeCp) {
  players = [];
  const zoe = { ink: '#7a4ccf', accent: '#3fae5a' };
  const mio = { ink: '#2a6fdb', accent: '#e0529c' };
  if (n === 1) {
    players.push(makePlayer('佐伊', zoe, {
      l: ['ArrowLeft', 'KeyA'], r: ['ArrowRight', 'KeyD'], j: ['Space', 'ArrowUp', 'KeyW'],
      a: ['KeyF', 'KeyJ', 'KeyX'],
    }, 100));
  } else {
    players.push(makePlayer('佐伊', zoe, {
      l: ['KeyA'], r: ['KeyD'], j: ['KeyW', 'Space'], a: ['KeyF', 'KeyG'],
    }, 110));
    players.push(makePlayer('米欧', mio, {
      l: ['ArrowLeft'], r: ['ArrowRight'], j: ['ArrowUp'], a: ['ArrowDown', 'Slash'],
    }, 60));
  }
  starList.forEach(s => s.got = false);
  for (let i = sketches.length - 1; i >= 0; i--) if (sketches[i].tmp) sketches.splice(i, 1);
  sketches.forEach(s => { s.progress = 0; s.lift = 0; });
  sketchesArmed = false;
  rewrite.state = 'none'; rewrite.t = 0; rewrite.prog = 0;
  checkpoints.forEach(c => c.active = false);
  beats.forEach(b => b.fired = false);
  narration = null;
  chase.active = false; chase.finished = false;
  chase.x = 1830; chase.y = -220; chase.phase = 'drop'; chase.t = 0; chase.sink = 0;
  dragon.state = 'none'; dragon.x = PERCH_X; dragon.y = PERCH_Y;
  dragon.t = 0; dragon.dx = 0; dragon.holdT = 0;
  monsters = []; swordItems = [];
  doorLocked = true; camShake = 0;
  firefly.on = false; firefly.x = 4760; firefly.y = 370;
  quiz.started = false; quiz.active = false;
  quiz.qs = []; quiz.idx = 0; quiz.cool = 0; quiz.sel = -1; quiz.ok = false; quiz.miss = 0;
  owl.mood = 0;
  finale.state = 'none'; finale.x = 6905; finale.y = -240; finale.vy = 0; finale.t = 0;
  inkGate.open = false; inkGate.anim = 0;
  darkness = 0;
  particles = [];
  gotStars = 0; deaths = 0;
  camX = 0;
  cam.cx = W / 2; cam.cy = H / 2; cam.zoom = 1;
  cineQ = []; cine = null; letterbox = 0;
  slowmo = 0; hitStop = 0;
  flip = FLIP_MAX;            // 翻开笔记本
  startFrame = frame;
  paused = false;
  mode = 'play';
  if (resumeCp) fastForwardTo(resumeCp);
  beep(520, 0.12, 'triangle', 0.05);
}

// 从存档点续读：把该点之前的剧情/序列直接推进到终态
function fastForwardTo(x) {
  beats.forEach(b => { if (b.x < x - 40) b.fired = true; });
  checkpoints.forEach(c => { if (c.x <= x) c.active = true; });
  if (x > 1300) {                                   // 铅笔画的路
    sketchesArmed = true;
    sketches.forEach(s => { if (!s.tmp) { s.progress = 1; s.lift = 1; } });
  }
  if (x > 3000) { chase.active = false; chase.finished = true; }   // 橡皮追逐已结束
  if (x > 4350) { dragon.state = 'landed'; dragon.x = FLY_END_X; dragon.y = PERCH_Y; }
  if (x > 4700) {                                   // 改稿：路已被擦掉重画
    rewrite.state = 'done'; rewrite.prog = 1;
    for (const st of REWRITE_STONES) {
      if (!sketches.some(s => s.tmp && s.x === st.x))
        sketches.push({ x: st.x, y: st.y, w: st.w, progress: 1, lift: 1, tmp: true });
    }
  }
  if (x > 4720) { firefly.on = true; firefly.x = Math.min(x, CAVE_X1); firefly.y = 370; }  // 山洞萤火虫挪到身边
  if (x > 5760) {                                   // 守门人问答已过、墨门已开
    quiz.started = true; quiz.active = false; inkGate.open = true; inkGate.anim = 1;
  }
  if (x > 6100) { /* 已画好剑 */ players.forEach(p => { p.hasSword = true; }); }
  players.forEach(p => { p.x = x; p.y = GROUND_Y - p.h; p.vx = 0; p.vy = 0; p.spawnX = x; p.spawnY = GROUND_Y - p.h; });
  camX = Math.max(0, Math.min(WORLD_W - W, x - W / 2));
  cam.cx = camX + W / 2; cam.cy = H / 2;
}

function anyKey(list) { return list.some(c => keys[c]); }
function anyPressed(list) { return list.some(c => pressed[c]); }
function overlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function kill(p, fromSeq) {
  if (p.dead > 0) return;
  p.dead = 45;
  deaths++;
  beep(140, 0.3, 'sawtooth', 0.06);
  for (let i = 0; i < 14; i++) {
    particles.push({
      x: p.x + p.w / 2, y: p.y + p.h / 2,
      vx: (Math.random() - 0.5) * 6, vy: (Math.random() - 0.7) * 6,
      life: 35, max: 35, r: 3 + Math.random() * 4, col: p.colors.ink,
    });
  }
  // 追逐 / 骑龙序列中有人倒下：全员回到检查点，序列重置
  const inSeq = chase.active || dragon.state === 'fly';
  if (inSeq && !fromSeq) {
    for (const q of players) if (q !== p) kill(q, true);
    if (chase.active) {
      chase.x = 1830; chase.y = -220; chase.phase = 'drop'; chase.t = 0;
    }
    if (dragon.state === 'fly') {
      dragon.state = 'wait'; dragon.x = PERCH_X; dragon.y = PERCH_Y;
      dragon.dx = 0; dragon.holdT = 0;
    }
  }
}

/* ---------------- 更新逻辑 ---------------- */
function fireEvent(ev) {
  if (ev === 'drawPath') {
    sketchesArmed = true;
    playCine(1490, 380, 1.3, 170);
  } else if (ev === 'startChase') {
    chase.active = true;
    chase.x = 1830; chase.y = -220; chase.phase = 'drop'; chase.t = 0;
    beep(90, 0.5, 'sawtooth', 0.07);
    playCine(1900, 340, 1.25, 85);
  } else if (ev === 'spawnDragon') {
    if (dragon.state === 'none') { dragon.state = 'arriving'; dragon.t = 0; }
    beep(740, 0.15, 'triangle', 0.05);
    playCine(3220, 420, 1.25, 150);
  } else if (ev === 'startRewrite') {
    rewrite.state = 'think'; rewrite.t = 0; rewrite.prog = 0;
    playCine(4620, 408, 1.2, 320, true);   // 看着作者把这段路改掉
  } else if (ev === 'enterCave') {
    firefly.on = true;
    firefly.x = 4760; firefly.y = 370;
    beep(1100, 0.12, 'sine', 0.04);
    setTimeout(() => beep(1450, 0.15, 'sine', 0.04), 120);
    playCine(4820, 380, 1.2, 110);
  } else if (ev === 'spawnMonsters') {
    spawnMonster(6320, false);
    spawnMonster(6420, false);
    beep(170, 0.4, 'sawtooth', 0.06);
    playCine(6380, 400, 1.15, 110);
  } else if (ev === 'drawSwords') {
    swordItems = players.map((p, i) => ({ x: 6140 + i * 70, progress: 0, lift: 0, taken: false }));
    playCine(6190, 410, 1.35, 150);
  } else if (ev === 'spawnBoss') {
    spawnMonster(6720, true);
    beep(80, 0.6, 'sawtooth', 0.08);
    playCine(6770, 360, 1.2, 120);
  }
}

function update() {
  // —— 剧情节拍 ——
  for (const b of beats) {
    if (b.cond === 'unlocked' && doorLocked) continue;
    if (!b.fired && players.some(p => p.dead === 0 && p.x + p.w / 2 > b.x)) {
      b.fired = true;
      narration = { text: b.text, t0: frame, played: 0, layer: b.layer };
      if (b.ev) fireEvent(b.ev);
    }
  }
  // 旁白打字音
  if (narration) {
    const shown = Math.min(narration.text.length, Math.floor((frame - narration.t0) / 2.2));
    if (shown > narration.played) {
      narration.played = shown;
      if (shown % 2 === 0 && narration.text[shown - 1] !== ' ') {
        beep(1350 + sr(shown) * 350, 0.012, 'triangle', 0.012);
      }
    }
  }

  // —— 铅笔依次画路 ——
  if (sketchesArmed) {
    for (let i = 0; i < sketches.length; i++) {
      const s = sketches[i];
      const prevDone = i === 0 || sketches[i - 1].progress >= 1;
      if (prevDone && s.progress < 1) {
        s.progress = Math.min(1, s.progress + 0.028);
        if (frame % 9 === 0) beep(900 + s.progress * 500, 0.03, 'sine', 0.02);
        break;
      }
    }
  }
  for (const s of sketches) {
    if (s.progress >= 1 && s.lift < 1) s.lift = Math.min(1, s.lift + 0.025);
  }

  // —— 橡皮擦追逐 ——
  if (chase.active) {
    const anyoneDead = players.some(p => p.dead > 0);
    if (chase.phase === 'drop') {
      chase.t++;
      const k = easeOutCubic(Math.min(1, chase.t / 32));
      chase.y = -220 + k * (GROUND_Y - chase.h + 220);
      if (chase.t >= 32) {
        chase.phase = 'run'; chase.y = GROUND_Y - chase.h;
        beep(60, 0.4, 'sawtooth', 0.08);
      }
    } else if (chase.phase === 'run') {
      if (!anyoneDead && !(cine && cine.lock)) {
        chase.x += 3.0;
        if (frame % 4 === 0) {
          particles.push({
            x: chase.x + chase.w * 0.6, y: GROUND_Y - 6,
            vx: -1 - Math.random(), vy: -Math.random() * 1.5,
            life: 28, max: 28, r: 2.5, col: '#d9d2bf',
          });
        }
        if (frame % 30 === 0) beep(55, 0.25, 'sawtooth', 0.05);
      }
      if (chase.x + chase.w >= CHASE_STOP) { chase.phase = 'pause'; chase.t = 0; }
      const kr = { x: chase.x + 10, y: chase.y + 10, w: chase.w - 20, h: chase.h - 12 };
      for (const p of players) if (p.dead === 0 && p.inv === 0 && overlap(p, kr)) kill(p);
    } else if (chase.phase === 'pause') {
      chase.t++;
      const kr = { x: chase.x + 10, y: chase.y + 10, w: chase.w - 20, h: chase.h - 12 };
      for (const p of players) if (p.dead === 0 && p.inv === 0 && overlap(p, kr)) kill(p);
      if (chase.t > 70) { chase.phase = 'sink'; chase.t = 0; }
    } else if (chase.phase === 'sink') {
      chase.sink += 3;
      if (chase.sink > 260) { chase.active = false; chase.finished = true; }
    }
  }

  // —— 蜡笔龙 ——
  dragon.dx = 0;
  if (dragon.state === 'arriving') {
    dragon.t++;
    const k = easeOutCubic(Math.min(1, dragon.t / 85));
    dragon.x = 3020 + (PERCH_X - 3020) * k;
    dragon.y = 610 + (PERCH_Y - 610) * k;
    if (dragon.t === 1 || dragon.t % 6 === 0) {
      particles.push({
        x: dragon.x + 60 + (Math.random() - 0.5) * 80,
        y: dragon.y + 10 + (Math.random() - 0.5) * 50,
        vx: (Math.random() - 0.5) * 2, vy: -Math.random() * 1.5,
        life: 30, max: 30, r: 2.5, col: '#e6a817',
      });
    }
    if (dragon.t >= 85) { dragon.state = 'wait'; beep(880, 0.12, 'triangle', 0.04); }
  } else if (dragon.state === 'wait') {
    dragon.y = PERCH_Y + Math.sin(frame * 0.08) * 4;
    const alive = players.filter(p => p.dead === 0);
    const riders = alive.filter(p => p.onDragon).length;
    if (alive.length > 0 && riders === alive.length) dragon.holdT++;
    else dragon.holdT = 0;
    if (dragon.holdT > 22) {
      dragon.state = 'fly'; dragon.holdT = 0;
      beep(660, 0.1, 'triangle', 0.05);
      setTimeout(() => beep(880, 0.15, 'triangle', 0.05), 110);
    }
  } else if (dragon.state === 'fly') {
    const prevX = dragon.x;
    dragon.x += 2.4;
    const pr = Math.min(1, (dragon.x - PERCH_X) / FLY_LEN);
    dragon.y = PERCH_Y - 135 * Math.sin(Math.PI * pr) + Math.sin(frame * 0.2) * 3;
    dragon.dx = dragon.x - prevX;
    if (pr >= 1) { dragon.state = 'landed'; dragon.y = GROUND_Y - 24; }
  } else if (dragon.state === 'landed') {
    dragon.y = GROUND_Y - 24 + Math.sin(frame * 0.08) * 2;
  }

  // —— 洞穴：萤火虫领路 ——
  if (firefly.on) {
    let leadX = -1e9;
    for (const p of players) if (p.dead === 0) leadX = Math.max(leadX, p.x);
    leadX = Math.max(CAVE_X0, Math.min(CAVE_X1, leadX));
    let wp = FF_WAY[FF_WAY.length - 1];
    for (const w of FF_WAY) { if (w[0] > leadX + 90) { wp = w; break; } }
    firefly.x += (wp[0] - firefly.x) * 0.035;
    firefly.y += (wp[1] - firefly.y) * 0.035 + Math.sin(frame * 0.15) * 0.6;
    if (darkness > 0.2 && frame % 4 === 0) {
      particles.push({
        x: firefly.x, y: firefly.y,
        vx: (Math.random() - 0.5) * 0.8, vy: (Math.random() - 0.3) * 0.8,
        life: 25, max: 25, r: 1.8, col: '#ffd966',
      });
    }
  }
  // —— 洞穴：守门人问答 ——
  if (!quiz.started && !inkGate.open &&
      players.some(p => p.dead === 0 && p.x > 5510)) {
    quiz.started = true; quiz.active = true;
    quiz.qs = [
      makeCountQuestion(),                                              // 1) 当场报你的真实数字
      QUIZ_POOL[Math.floor(Math.random() * QUIZ_POOL.length)],         // 2) 回放刚才的冒险
      FINAL_QS[Math.floor(Math.random() * FINAL_QS.length)],          // 3) 出其不意的反转
    ];
    quiz.idx = 0; quiz.cool = 0; quiz.sel = -1; quiz.ok = false; quiz.miss = 0;
    narration = { text: '「想过去？」守门的猫头鹰睁开了眼睛，「先答对我的三个问题。」', t0: frame, played: 0, layer: 'story' };
    beep(440, 0.15, 'triangle', 0.05);
    playCine(5680, 370, 1.3, 110);
  }
  if (quiz.active && quiz.cool === 0) {
    const q = quiz.qs[quiz.idx];
    outer:
    for (const p of players) {
      if (p.dead > 0) continue;
      for (let i = 0; i < 3; i++) {
        const bx = BUBBLE_POS[i][0], by = BUBBLE_POS[i][1];
        const dx = p.x + p.w / 2 - bx, dy = p.y + p.h / 2 - by;
        if (dx * dx + dy * dy < 42 * 42) {
          quiz.cool = 55; quiz.sel = i;
          const ok = q.c === -1 || i === q.c;
          quiz.ok = ok;
          owl.mood = ok ? 70 : -70;
          if (ok) {
            beep(880, 0.1, 'triangle', 0.05);
            setTimeout(() => beep(1320, 0.14, 'triangle', 0.05), 90);
          } else {
            beep(160, 0.25, 'sawtooth', 0.06);
            camShake = 6;
            p.vx = -7; p.vy = -4;   // 被守门人“哼”了一下
            quiz.miss++;            // 卡住次数，达 2 次给提示
          }
          for (let k = 0; k < 10; k++) {
            particles.push({
              x: bx, y: by,
              vx: (Math.random() - 0.5) * 4, vy: (Math.random() - 0.6) * 4,
              life: 24, max: 24, r: 2.2, col: ok ? '#e6a817' : '#2b2440',
            });
          }
          break outer;
        }
      }
    }
  } else if (quiz.active && quiz.cool > 0) {
    quiz.cool--;
    if (quiz.cool === 0) {
      if (quiz.ok) {
        quiz.idx++; quiz.miss = 0;
        if (quiz.idx >= 3) {
          quiz.active = false;
          inkGate.open = true;
          narration = { text: '「其实最后一题，怎么答都是对的。」猫头鹰让开了路，「敢回答的人，本来就能过去。」', t0: frame, played: 0, layer: 'story' };
          beep(520, 0.12, 'triangle', 0.05);
          setTimeout(() => beep(780, 0.18, 'triangle', 0.05), 140);
          playCine(inkGate.x + 20, 380, 1.25, 90);
          for (let i = 0; i < 24; i++) {
            particles.push({
              x: inkGate.x + inkGate.w / 2, y: inkGate.y + Math.random() * inkGate.h,
              vx: (Math.random() - 0.5) * 5, vy: (Math.random() - 0.6) * 5,
              life: 32, max: 32, r: 2 + Math.random() * 3.5, col: '#2b2440',
            });
          }
        }
      }
      quiz.sel = -1;
    }
  }
  if (owl.mood > 0) owl.mood--;
  else if (owl.mood < 0) owl.mood++;
  if (inkGate.open && inkGate.anim < 1) inkGate.anim = Math.min(1, inkGate.anim + 0.02);
  // —— 终幕反转：门前，橡皮擦最后一次落下 ——
  if (finale.state === 'none' && !doorLocked && !cine &&
      players.some(p => p.dead === 0 && p.x > 6760)) {
    finale.state = 'drop'; finale.vy = 0; finale.t = 0;
    narration = { text: '「就在门前——那团熟悉的影子，又一次从天上落了下来！」', t0: frame, played: 0, layer: 'story' };
    beep(110, 0.4, 'sawtooth', 0.06);
    playCine(finale.x + finale.w / 2, 380, 1.3, 175, true);
  } else if (finale.state === 'drop') {
    finale.vy += GRAVITY; finale.y += finale.vy;
    if (finale.y >= GROUND_Y - finale.h) {
      finale.y = GROUND_Y - finale.h;
      finale.state = 'stare'; finale.t = 0;
      camShake = 9; hitStop = Math.max(hitStop, 6);
      beep(70, 0.3, 'square', 0.07);
      for (let i = 0; i < 14; i++) {
        particles.push({
          x: finale.x + finale.w / 2, y: GROUND_Y - 4,
          vx: (Math.random() - 0.5) * 5, vy: -Math.random() * 3,
          life: 26, max: 26, r: 2 + Math.random() * 2, col: '#b9b2a0',
        });
      }
    }
  } else if (finale.state === 'stare') {
    finale.t++;
    if (finale.t === 50) {
      narration = { text: '「……咦？」', t0: frame, played: 0, layer: 'story' };
    }
    if (finale.t === 96) {
      narration = { text: '「它已经被用得只剩小小一块了。它狠狠瞪了一眼——然后一蹦一蹦地，离开了这个故事。」', t0: frame, played: 0, layer: 'story' };
    }
    if (finale.t >= 165) { finale.state = 'hop'; finale.t = 0; finale.vy = -7; }
  } else if (finale.state === 'hop') {
    finale.t++;
    finale.x -= 3.2;
    finale.vy += GRAVITY; finale.y += finale.vy;
    if (finale.y >= GROUND_Y - finale.h) {
      finale.y = GROUND_Y - finale.h; finale.vy = -7;
      beep(300 + Math.random() * 140, 0.06, 'square', 0.03);
      for (let i = 0; i < 4; i++) {
        particles.push({
          x: finale.x + finale.w / 2, y: GROUND_Y - 4,
          vx: (Math.random() - 0.5) * 3, vy: -Math.random() * 2,
          life: 20, max: 20, r: 1.8, col: '#b9b2a0',
        });
      }
    }
    if (finale.t === 75) {
      narration = { text: '多年后佐伊才明白：害怕不会消失。但每写完一个故事，它就会变小一点。', t0: frame, played: 0, layer: 'memory' };
    }
    if (finale.t > 300 || finale.x < 6360) finale.state = 'gone';
  }
  // —— 改稿时刻：擦掉一段路，当场重画成踏脚石 ——
  if (rewrite.state === 'think') {
    rewrite.t++;
    if (rewrite.t >= 80) {
      rewrite.state = 'erase'; rewrite.t = 0;
      narration = { text: '她把铅笔倒了过来，用笔尾的小橡皮，把刚画好的这段路擦掉了。', t0: frame, played: 0, layer: 'story' };
      beep(200, 0.2, 'sawtooth', 0.04);
    }
  } else if (rewrite.state === 'erase') {
    rewrite.t++;
    rewrite.prog = Math.min(1, rewrite.t / 100);
    // 别让看戏的人站在正被擦掉的路上
    for (const p of players) {
      if (p.dead === 0 && p.x + p.w > REWRITE_X0 - 8 && p.x < REWRITE_X1) {
        p.x = REWRITE_X0 - 8 - p.w; p.vx = 0;
      }
    }
    if (frame % 5 === 0) beep(140 + Math.random() * 70, 0.05, 'sawtooth', 0.022);  // 沙沙声
    if (frame % 3 === 0) {
      const ex = REWRITE_X0 + (REWRITE_X1 - REWRITE_X0) * rewrite.prog;
      particles.push({
        x: ex + (Math.random() - 0.5) * 34, y: GROUND_Y + Math.random() * 16,
        vx: (Math.random() - 0.5) * 2.5, vy: -Math.random() * 2.5,
        life: 30, max: 30, r: 1.6 + Math.random() * 1.8, col: '#cfc8b4',
      });
    }
    if (rewrite.t > 118) {
      rewrite.state = 'redraw'; rewrite.t = 0;
      narration = { text: '「改成踏脚石吧，」她重新落笔，「摇摇晃晃的——这才像冒险嘛。」', t0: frame, played: 0, layer: 'story' };
      for (const st of REWRITE_STONES) {
        sketches.push({ x: st.x, y: st.y, w: st.w, progress: 0, lift: 0, tmp: true });
      }
      beep(900, 0.08, 'sine', 0.03);
    }
  } else if (rewrite.state === 'redraw') {
    rewrite.t++;
    if (rewrite.t > 95 && sketches[sketches.length - 1].progress >= 1) {
      rewrite.state = 'done';
      narration = { text: '这一页被擦得起了毛边。多年后佐伊明白：好故事，都是改出来的。', t0: frame, played: 0, layer: 'memory' };
    }
  }
  // —— 洞穴：黑暗浓度随位置渐变 ——
  {
    const alive = players.filter(p => p.dead === 0);
    const px = (alive.length ? alive : players).reduce((s, p) => s + p.x, 0) / Math.max(1, players.length);
    const inAmt = Math.min((px - (CAVE_X0 - 160)) / 160, ((CAVE_X1 + 80) - px) / 160, 1);
    const dtarget = inAmt > 0 ? Math.min(1, inAmt) * 0.94 : 0;
    darkness += (dtarget - darkness) * 0.05;
  }

  // —— 蜡笔剑：铅笔依次画出 ——
  for (let i = 0; i < swordItems.length; i++) {
    const si = swordItems[i];
    const prevDone = i === 0 || swordItems[i - 1].progress >= 1;
    if (prevDone && si.progress < 1) {
      si.progress = Math.min(1, si.progress + 0.03);
      if (frame % 9 === 0) beep(950 + si.progress * 500, 0.03, 'sine', 0.02);
      break;
    }
  }
  for (const si of swordItems) {
    if (si.progress >= 1 && si.lift < 1) si.lift = Math.min(1, si.lift + 0.03);
  }

  // —— 墨水怪物 ——
  for (const m of monsters) {
    if (m.dead) continue;
    if (m.hurtT > 0) m.hurtT--;
    m.vy += GRAVITY;
    if (m.vy > 16) m.vy = 16;
    m.y += m.vy;
    m.x += m.vx;
    if (m.x < 5880) m.x = 5880;
    if (m.x + m.w > 7360) m.x = 7360 - m.w;
    if (m.y + m.h >= GROUND_Y) {
      if (m.big && m.vy > 5) { camShake = 12; beep(70, 0.15, 'sawtooth', 0.06); }
      m.y = GROUND_Y - m.h; m.vy = 0; m.vx *= 0.75;
      if (m.hopT > 0) m.hopT--;
      if (m.hopT <= 0) {
        let tgt = null, best = 1e9;
        for (const p of players) {
          if (p.dead > 0) continue;
          const d = Math.abs(p.x - m.x);
          if (d < best) { best = d; tgt = p; }
        }
        if (tgt && best < 560) {
          m.vx = Math.sign(tgt.x - m.x) * (m.big ? 2.6 : 2.1);
          m.vy = m.big ? -9.5 : -7.5;
        }
        m.hopT = (m.big ? 55 : 80) + Math.random() * 35;
      }
    }
    if (m.hurtT === 0) {
      const kr = { x: m.x + 6, y: m.y + 6, w: m.w - 12, h: m.h - 8 };
      for (const p of players) if (p.dead === 0 && p.inv === 0 && overlap(p, kr)) kill(p);
    }
  }
  if (camShake > 0) { camShake *= 0.85; if (camShake < 0.3) camShake = 0; }

  if (springs[0].anim > 0) springs[0].anim--;

  for (const p of players) updatePlayer(p);

  // —— 检查点 ——
  for (const cp of checkpoints) {
    for (const p of players) {
      if (p.dead === 0 && p.x + p.w / 2 > cp.x - 8) {
        if (!cp.active) {
          cp.active = true; beep(700, 0.1, 'triangle', 0.04);
          saveProgress(players.length, cp.x);   // 自动存档，关页重进可续
          savedGame = loadProgress();
        }
        players.forEach(q => {
          if (cp.x > q.spawnX) { q.spawnX = cp.x; q.spawnY = GROUND_Y - 48; }
        });
      }
    }
  }
  // —— 终点 ——
  players.forEach(p => { p.atGoal = p.dead === 0 && overlap(p, goal); });
  if (!doorLocked && players.length && players.every(p => p.atGoal)) {
    mode = 'win';
    winFrame = frame;
    clearProgress(); savedGame = null;   // 通关了，存档归零
    flip = FLIP_MAX;          // 翻到最后一页
    letterbox = 0;
    beep(660, 0.15, 'triangle', 0.06);
    setTimeout(() => beep(880, 0.2, 'triangle', 0.06), 150);
    setTimeout(() => beep(1100, 0.35, 'triangle', 0.06), 320);
  }
  // —— 粒子 ——
  for (let i = particles.length - 1; i >= 0; i--) {
    const q = particles[i];
    q.x += q.vx; q.y += q.vy; q.vy += 0.12; q.life--;
    if (q.life <= 0) particles.splice(i, 1);
  }
  // —— 镜头：运镜队列优先，否则跟随玩家 ——
  if (!cine && cineQ.length) cine = cineQ.shift();
  if (cine) { cine.t++; if (cine.t > cine.dur) cine = null; }
  let tx, ty, tz;
  if (cine) {
    tx = cine.x; ty = cine.y; tz = cine.zoom;
  } else {
    const alive = players.filter(p => p.dead === 0);
    const list = alive.length ? alive : players;
    const avg = list.reduce((s, p) => s + p.x + p.w / 2, 0) / list.length;
    const lead = list.reduce((s, p) => s + p.face, 0) / list.length * 55;
    tx = avg + lead + 40; ty = H / 2; tz = 1;
    if (dragon.state === 'fly') { ty = dragon.y - 20; tz = 1.12; }   // 飞行段跟随升空
  }
  letterbox += ((cine ? 46 : 0) - letterbox) * 0.12;
  cam.zoom += (tz - cam.zoom) * 0.06;
  const hw = W / 2 / cam.zoom, hh = H / 2 / cam.zoom;
  tx = Math.max(hw, Math.min(WORLD_W - hw, tx));
  ty = Math.max(hh, Math.min(H - hh + 60, ty));
  cam.cx += (tx - cam.cx) * (cine ? 0.07 : 0.1);
  cam.cy += (ty - cam.cy) * 0.07;
  camX = cam.cx - W / 2;   // 供背景视差与可见性剔除使用
}

function updatePlayer(p) {
  if (p.dead > 0) {
    p.dead--;
    if (p.dead === 0) {
      // 追逐结束后第2页地面已被擦掉，旧重生点不再安全
      if (chase.finished && p.spawnX < 2990) { p.spawnX = 2990; p.spawnY = GROUND_Y - 48; }
      p.x = p.spawnX; p.y = p.spawnY; p.vx = 0; p.vy = 0;
      p.inv = 110;   // 复活保护：闪烁期间怪物无法伤害
    }
    return;
  }
  p.onDragon = false;
  if (p.inv > 0) p.inv--;
  const locked = !!(cine && cine.lock);   // 运镜演出期间锁操作
  let dir = 0;
  if (!locked && anyKey(p.ctrl.l)) dir -= 1;
  if (!locked && anyKey(p.ctrl.r)) dir += 1;
  p.vx += (dir * 4.2 - p.vx) * 0.35;
  if (dir !== 0) p.face = dir;
  if (p.onGround && dir !== 0) p.anim += Math.abs(p.vx) * 0.055;

  if (p.onGround) { p.coyote = 6; p.jumps = 0; }
  else if (p.coyote > 0) p.coyote--;
  if (!locked && anyPressed(p.ctrl.j)) {
    if (p.onGround || p.coyote > 0) {
      p.vy = -13; p.jumps = 1; p.coyote = 0;
      beep(420, 0.08, 'square', 0.035);
    } else if (p.jumps < 2) {
      p.vy = -11.5; p.jumps = 2;
      beep(560, 0.08, 'square', 0.035);
      for (let i = 0; i < 6; i++) {
        particles.push({
          x: p.x + p.w / 2, y: p.y + p.h,
          vx: (Math.random() - 0.5) * 3, vy: Math.random() * 1.5,
          life: 18, max: 18, r: 2.5, col: '#999',
        });
      }
    }
  }
  p.vy += GRAVITY;
  if (p.vy > 16) p.vy = 16;

  // —— 水平移动 ——
  p.x += p.vx;
  for (const s of solidList()) {
    if (overlap(p, s)) {
      if (p.vx > 0) p.x = s.x - p.w;
      else if (p.vx < 0) p.x = s.x + s.w;
      p.vx = 0;
    }
  }
  if (p.x < 0) p.x = 0;
  if (p.x + p.w > WORLD_W) p.x = WORLD_W - p.w;

  // —— 垂直移动 ——
  const prevBottom = p.y + p.h;
  p.y += p.vy;
  p.onGround = false;
  for (const s of solidList()) {
    if (overlap(p, s)) {
      if (p.vy > 0 && prevBottom <= s.y + 8) {
        p.y = s.y - p.h; p.vy = 0; p.onGround = true;
      } else if (p.vy < 0) {
        p.y = s.y + s.h; p.vy = 0;
      }
    }
  }
  // 单向平台：悬浮台、画完的铅笔台、龙背
  const platRects = [];
  oneways.forEach(o => platRects.push({ x: o.x, y: o.y, w: o.w, h: 14, mv: 0, dragon: false }));
  sketches.forEach(s => {
    if (s.progress >= 1) platRects.push({ x: s.x, y: s.y, w: s.w, h: 14, mv: 0, dragon: false });
  });
  cavePlats.forEach(pl => {
    if (platLit(pl)) platRects.push({ x: pl.x, y: pl.y, w: pl.w, h: 14, mv: 0, dragon: false });
  });
  if (dragon.state === 'wait' || dragon.state === 'fly' || dragon.state === 'landed') {
    const dr = dragonRect();
    platRects.push({ x: dr.x, y: dr.y, w: dr.w, h: dr.h, mv: dragon.dx, dragon: true });
  }
  for (const o of platRects) {
    if (p.vy >= 0 && prevBottom <= o.y + 6 && overlap(p, o)) {
      p.y = o.y - p.h; p.vy = 0; p.onGround = true;
      p.x += o.mv;
      if (o.dragon) p.onDragon = true;
    }
  }
  // 弹簧
  for (const sp of springs) {
    if (p.vy > 0 && overlap(p, sp)) {
      p.y = sp.y - p.h; p.vy = -19; p.jumps = 1; sp.anim = 12;
      beep(300, 0.05, 'square', 0.04);
      setTimeout(() => beep(620, 0.12, 'square', 0.04), 50);
    }
  }
  // 坠落
  if (p.y > H + 120) kill(p);

  // —— 蜡笔剑：拾取 ——
  for (const si of swordItems) {
    if (!si.taken && si.progress >= 1 && !p.hasSword &&
        overlap(p, { x: si.x - 14, y: GROUND_Y - 48, w: 64, h: 48 })) {
      si.taken = true; p.hasSword = true;
      beep(700, 0.08, 'triangle', 0.05);
      setTimeout(() => beep(1050, 0.12, 'triangle', 0.05), 80);
      for (let i = 0; i < 10; i++) {
        particles.push({
          x: si.x + 18, y: GROUND_Y - 24,
          vx: (Math.random() - 0.5) * 4, vy: -Math.random() * 3,
          life: 24, max: 24, r: 2.5, col: '#e6a817',
        });
      }
    }
  }
  // —— 挥剑攻击 ——
  if (p.attackCd > 0) p.attackCd--;
  if (p.attackT > 0) p.attackT--;
  if (!locked && p.hasSword && p.attackCd === 0 && p.ctrl.a && anyPressed(p.ctrl.a)) {
    p.attackT = 14; p.attackCd = 26;
    beep(330, 0.05, 'square', 0.04);
    beep(520, 0.04, 'square', 0.03);
  }
  if (p.attackT > 5) {
    const hb = { x: p.face > 0 ? p.x + p.w - 2 : p.x - 36, y: p.y, w: 38, h: 46 };
    for (const m of monsters) {
      if (m.dead || m.hurtT > 0 || !overlap(hb, m)) continue;
      m.hp--; m.hurtT = 16;
      m.vx = p.face * (m.big ? 3 : 5.5); m.vy = -3.5;
      hitStop = 4;            // 命中卡帧
      beep(150, 0.1, 'square', 0.06);
      for (let i = 0; i < 8; i++) {
        particles.push({
          x: m.x + m.w / 2, y: m.y + m.h / 2,
          vx: (Math.random() - 0.5) * 5 + p.face * 2, vy: -Math.random() * 4,
          life: 26, max: 26, r: 2 + Math.random() * 3, col: '#2b2440',
        });
      }
      if (m.hp <= 0) {
        m.dead = true;
        beep(100, 0.3, 'sawtooth', 0.07);
        for (let i = 0; i < 22; i++) {
          particles.push({
            x: m.x + m.w / 2, y: m.y + m.h / 2,
            vx: (Math.random() - 0.5) * 8, vy: (Math.random() - 0.8) * 7,
            life: 35, max: 35, r: 2 + Math.random() * 4, col: '#2b2440',
          });
        }
        if (m.big) {
          doorLocked = false;
          narration = { text: '影子散开了。原来把故事写完，并没有想象中那么可怕。', t0: frame, played: 0, layer: 'memory' };
          beep(660, 0.15, 'triangle', 0.06);
          setTimeout(() => beep(990, 0.25, 'triangle', 0.06), 160);
          slowmo = 50;                                      // 慢动作定格
          playCine(m.x + m.w / 2, m.y + m.h / 2, 1.4, 60);  // Boss 特写
          playCine(goal.x + goal.w / 2, 390, 1.25, 95);     // 运镜到解印的门
        }
      }
    }
  }

  // 星星
  for (const st of starList) {
    if (!st.got) {
      const dx = p.x + p.w / 2 - st.x, dy = p.y + p.h / 2 - st.y;
      if (dx * dx + dy * dy < 30 * 30) {
        st.got = true; gotStars++;
        beep(980, 0.1, 'triangle', 0.05);
        setTimeout(() => beep(1320, 0.12, 'triangle', 0.05), 70);
        for (let i = 0; i < 8; i++) {
          particles.push({
            x: st.x, y: st.y,
            vx: Math.cos(i / 8 * 6.28) * 2.2, vy: Math.sin(i / 8 * 6.28) * 2.2 - 1,
            life: 22, max: 22, r: 2.5, col: '#e6a817',
          });
        }
      }
    }
  }
}

/* ---------------- 手绘风绘图工具 ---------------- */
function sketchSeg(x1, y1, x2, y2, seed, amp) {
  amp = amp === undefined ? 2.2 : amp;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const n = Math.max(2, Math.round(len / 22));
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const ox = (sr(seed + i * 7.3) - 0.5) * amp;
    const oy = (sr(seed + i * 13.7 + 99) - 0.5) * amp;
    const px = x1 + dx * t + ox, py = y1 + dy * t + oy;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();
}
function sketchLine(x1, y1, x2, y2, seed, passes, amp) {
  passes = passes || 2;
  for (let k = 0; k < passes; k++) sketchSeg(x1, y1, x2, y2, seed + k * 51.7, amp);
}
function sketchRect(x, y, w, h, seed) {
  sketchLine(x, y, x + w, y, seed);
  sketchLine(x + w, y, x + w, y + h, seed + 1);
  sketchLine(x + w, y + h, x, y + h, seed + 2);
  sketchLine(x, y + h, x, y, seed + 3);
}
function sketchCircle(cx, cy, r, seed, amp) {
  amp = amp === undefined ? 0.16 : amp;
  const n = 16;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = i / n * Math.PI * 2;
    const rr = r * (1 + (sr(seed + i * 3.1) - 0.5) * amp);
    const px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();
}
function hatch(x, y, w, h, seed, gap, alpha) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.globalAlpha = alpha === undefined ? 0.22 : alpha;
  for (let i = -h; i < w; i += (gap || 16)) {
    sketchSeg(x + i, y + h, x + i + h, y, seed + i, 1.5);
  }
  ctx.restore();
}
function star5(cx, cy, r, rot, seed) {
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    const a = rot + i / 10 * Math.PI * 2 - Math.PI / 2;
    const rr = (i % 2 === 0 ? r : r * 0.45) * (1 + (sr(seed + i * 5.3) - 0.5) * 0.15);
    const px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath();
}

/* ---------------- 3D 文具渲染 ---------------- */
// 笔尖位于原点，笔身沿 +x 延伸，整体旋转 tilt
function pencil3D(tilt, scale, alpha) {
  ctx.save();
  ctx.rotate(tilt);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  const hw = 9;
  const coneX = 8, bodyX = 30, bodyLen = 96;
  const ferruleX = bodyX + bodyLen, ferruleW = 14;
  const eraserX = ferruleX + ferruleW, eraserW = 13;
  ctx.fillStyle = '#3c3c3c';
  ctx.beginPath();
  ctx.moveTo(coneX, -2.8); ctx.lineTo(0, 0); ctx.lineTo(coneX, 2.8);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#f0d9b0';
  ctx.beginPath();
  ctx.moveTo(bodyX, -hw); ctx.lineTo(coneX * 0.55, -1.4); ctx.lineTo(coneX, 0);
  ctx.lineTo(bodyX, 0); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#c99a64';
  ctx.beginPath();
  ctx.moveTo(bodyX, hw); ctx.lineTo(coneX * 0.55, 1.4); ctx.lineTo(coneX, 0);
  ctx.lineTo(bodyX, 0); ctx.closePath(); ctx.fill();
  const facets = ['#fadf85', '#eeb53c', '#b9831e'];
  const ys = [-hw, -hw / 3, hw / 3, hw];
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = facets[i];
    ctx.fillRect(bodyX, ys[i], bodyLen, ys[i + 1] - ys[i] + 0.5);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.45)';
  ctx.fillRect(bodyX, -hw + 1.5, bodyLen, 2.4);
  const mg = ctx.createLinearGradient(0, -hw, 0, hw);
  mg.addColorStop(0, '#ececec'); mg.addColorStop(0.35, '#fafafa');
  mg.addColorStop(0.6, '#909090'); mg.addColorStop(1, '#c8c8c8');
  ctx.fillStyle = mg;
  ctx.fillRect(ferruleX, -hw - 0.5, ferruleW, hw * 2 + 1);
  ctx.strokeStyle = 'rgba(90,90,90,0.55)';
  ctx.lineWidth = 1;
  for (const fx of [ferruleX + 4, ferruleX + 9]) {
    ctx.beginPath(); ctx.moveTo(fx, -hw); ctx.lineTo(fx, hw); ctx.stroke();
  }
  const eg = ctx.createLinearGradient(0, -hw, 0, hw);
  eg.addColorStop(0, '#f6b6c2'); eg.addColorStop(0.5, '#ee98a9');
  eg.addColorStop(1, '#cf7488');
  ctx.fillStyle = eg;
  ctx.beginPath();
  ctx.moveTo(eraserX, -hw + 0.5);
  ctx.lineTo(eraserX + eraserW - 5, -hw + 0.5);
  ctx.quadraticCurveTo(eraserX + eraserW + 3, 0, eraserX + eraserW - 5, hw - 0.5);
  ctx.lineTo(eraserX, hw - 0.5);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(80,60,20,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(bodyX, -hw); ctx.lineTo(eraserX + eraserW - 3, -hw);
  ctx.moveTo(0, 0); ctx.lineTo(bodyX, hw); ctx.lineTo(eraserX + eraserW - 3, hw);
  ctx.stroke();
  ctx.restore();
}

// 3D 橡皮擦：前面 + 透视顶面 + 侧面 + 蓝色纸套
function drawEraser3D(e, alpha) {
  const d = Math.max(10, e.w * 0.12);
  ctx.save();
  ctx.globalAlpha = alpha === undefined ? 1 : alpha;
  ctx.fillStyle = 'rgba(60,60,60,0.18)';
  ctx.beginPath();
  ctx.ellipse(e.x + e.w / 2 + 6, e.y + e.h - 2, e.w * 0.62, 6, 0, 0, 6.28);
  ctx.fill();
  const rock = Math.sin(frame * 0.18) * 0.03;
  ctx.translate(e.x + e.w / 2, e.y + e.h);
  ctx.rotate(rock);
  ctx.translate(-e.w / 2, -e.h);
  const fg = ctx.createLinearGradient(0, 0, 0, e.h);
  fg.addColorStop(0, '#fdfcf6'); fg.addColorStop(0.7, '#ece6d6');
  fg.addColorStop(1, '#d4cdba');
  ctx.fillStyle = fg;
  ctx.fillRect(0, 0, e.w, e.h);
  ctx.fillStyle = '#fffef8';
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(e.w, 0);
  ctx.lineTo(e.w + d, -d); ctx.lineTo(d, -d);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#bfb7a2';
  ctx.beginPath();
  ctx.moveTo(e.w, 0); ctx.lineTo(e.w + d, -d);
  ctx.lineTo(e.w + d, e.h - d); ctx.lineTo(e.w, e.h);
  ctx.closePath(); ctx.fill();
  const sy = e.h * 0.30, sh = e.h * 0.42;
  const bg = ctx.createLinearGradient(0, sy, 0, sy + sh);
  bg.addColorStop(0, '#5a8ed0'); bg.addColorStop(0.5, '#3a6fb5');
  bg.addColorStop(1, '#2c578f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, sy, e.w, sh);
  ctx.fillStyle = '#6f9fda';
  ctx.beginPath();
  ctx.moveTo(e.w, sy); ctx.lineTo(e.w + d, sy - d);
  ctx.lineTo(e.w + d, sy + sh - d); ctx.lineTo(e.w, sy + sh);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = '700 ' + Math.round(e.h * 0.17) + 'px Helvetica,Arial';
  ctx.textAlign = 'center';
  ctx.fillText('ERASER', e.w / 2, sy + sh * 0.62);
  ctx.strokeStyle = 'rgba(110,104,88,0.5)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(0, 0, e.w, e.h);
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(d, -d); ctx.lineTo(e.w + d, -d);
  ctx.lineTo(e.w + d, e.h - d); ctx.lineTo(e.w, e.h);
  ctx.moveTo(e.w, 0); ctx.lineTo(e.w + d, -d);
  ctx.stroke();
  ctx.restore();
}

/* ---------------- 场景绘制 ---------------- */
function drawPaper() {
  ctx.fillStyle = '#fdfbf3';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120,160,220,0.45)';
  ctx.lineWidth = 1;
  for (let y = 60; y < H; y += 32) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  const PAGE = 1600;
  const first = Math.floor(camX / PAGE);
  for (let pg = first; pg <= first + 1; pg++) {
    const sx = pg * PAGE - camX;
    if (sx + 80 < 0 || sx > W) continue;
    ctx.strokeStyle = 'rgba(220,90,90,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(sx + 64, 0); ctx.lineTo(sx + 64, H); ctx.stroke();
    ctx.strokeStyle = 'rgba(120,120,120,0.5)';
    for (let y = 50; y < H; y += 110) {
      ctx.beginPath(); ctx.arc(sx + 28, y, 9, 0, 6.28); ctx.stroke();
      ctx.fillStyle = 'rgba(216,211,200,0.9)';
      ctx.beginPath(); ctx.arc(sx + 28, y, 8, 0, 6.28); ctx.fill();
    }
    ctx.fillStyle = 'rgba(100,100,100,0.6)';
    ctx.font = '16px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('- ' + (pg + 1) + ' -', sx + PAGE / 2, H - 12);
  }
}

// 游玩时的纸纹：画在世界坐标里，跟随镜头缩放
function drawPaperWorld() {
  const hw = W / 2 / cam.zoom, hh = H / 2 / cam.zoom;
  const x0 = cam.cx - hw - 12, x1 = cam.cx + hw + 12;
  const y0 = cam.cy - hh - 12, y1 = cam.cy + hh + 12;
  ctx.strokeStyle = 'rgba(120,160,220,0.45)';
  ctx.lineWidth = 1;
  for (let y = 60; y < H; y += 32) {
    if (y < y0 || y > y1) continue;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  }
  const PAGE = 1600;
  for (let pg = Math.floor(x0 / PAGE); pg <= Math.floor(x1 / PAGE); pg++) {
    if (pg < 0) continue;
    const px = pg * PAGE;
    ctx.strokeStyle = 'rgba(220,90,90,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px + 64, Math.max(0, y0)); ctx.lineTo(px + 64, Math.min(H, y1)); ctx.stroke();
    ctx.lineWidth = 1;
    for (let y = 50; y < H; y += 110) {
      if (y < y0 - 10 || y > y1 + 10) continue;
      ctx.strokeStyle = 'rgba(120,120,120,0.5)';
      ctx.beginPath(); ctx.arc(px + 28, y, 9, 0, 6.28); ctx.stroke();
      ctx.fillStyle = 'rgba(216,211,200,0.9)';
      ctx.beginPath(); ctx.arc(px + 28, y, 8, 0, 6.28); ctx.fill();
    }
    ctx.fillStyle = 'rgba(100,100,100,0.6)';
    ctx.font = '16px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('- ' + (pg + 1) + ' -', px + PAGE / 2, H - 12);
  }
}

function drawBackgroundDoodles() {
  ctx.save();
  ctx.translate(-camX * 0.6, 0);
  ctx.lineWidth = 2;
  // 太阳
  ctx.strokeStyle = 'rgba(230,160,40,0.55)';
  sketchCircle(330, 95, 28, 11);
  for (let i = 0; i < 8; i++) {
    const a = i / 8 * Math.PI * 2;
    sketchLine(330 + Math.cos(a) * 38, 95 + Math.sin(a) * 38,
               330 + Math.cos(a) * 52, 95 + Math.sin(a) * 52, 12 + i, 1);
  }
  // 云朵
  ctx.strokeStyle = 'rgba(110,140,180,0.45)';
  for (const c of [[900, 90], [2150, 130], [2900, 80], [3900, 110]]) {
    sketchCircle(c[0], c[1], 22, c[0]);
    sketchCircle(c[0] + 26, c[1] - 8, 18, c[0] + 1);
    sketchCircle(c[0] + 50, c[1] + 2, 20, c[0] + 2);
  }
  // 远方的城堡（故事的终点）
  ctx.strokeStyle = 'rgba(122,76,207,0.45)';
  ctx.save();
  ctx.translate(3120, 105);
  sketchRect(0, 0, 70, 55, 81);
  sketchRect(-18, 18, 22, 37, 82);
  sketchRect(66, 18, 22, 37, 83);
  sketchLine(-18, 18, -7, 2, 84, 1); sketchLine(-7, 2, 4, 18, 85, 1);
  sketchLine(66, 18, 77, 2, 86, 1); sketchLine(77, 2, 88, 18, 87, 1);
  sketchLine(35, 0, 35, -18, 88, 1);
  ctx.beginPath();
  ctx.moveTo(35, -18); ctx.lineTo(52, -13); ctx.lineTo(35, -8);
  ctx.closePath(); ctx.stroke();
  ctx.restore();
  ctx.restore();
}

function drawWorldLabels() {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.save();
  ctx.translate(150, 80); ctx.rotate(-0.05);
  ctx.fillStyle = 'rgba(90,90,90,0.75)';
  ctx.font = '700 30px ' + FONT;
  ctx.fillText("Zoe's Notebook ✎", 0, 0);
  ctx.font = '18px ' + FONT;
  ctx.fillStyle = 'rgba(120,120,120,0.7)';
  ctx.fillText('—— 佐伊的笔记本 ——', 4, 28);
  ctx.restore();
  ctx.font = '16px ' + FONT;
  ctx.fillStyle = 'rgba(120,120,120,0.6)';
  ctx.fillText('←→ 移动 · 空格跳跃 · 空中再按一次 = 二段跳', 130, 215);
  ctx.restore();
}

function drawGround() {
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#555';
  for (const s of solids) {
    if (s.x + s.w < camX - 40 || s.x > camX + W + 40) continue;
    if (s.rewritable && rewrite.prog >= 1) continue;   // 被佐伊擦掉的那段
    sketchRect(s.x, s.y, s.w, Math.min(s.h, H - s.y + 20), s.x * 0.13);
    ctx.strokeStyle = '#777';
    hatch(s.x, s.y, s.w, Math.min(s.h, H - s.y + 20), s.x * 0.31, 18);
    ctx.strokeStyle = '#555';
    sketchLine(s.x, s.y, s.x + s.w, s.y, s.x * 0.7, 2, 1.6);
    ctx.strokeStyle = '#3fae5a';
    ctx.lineWidth = 1.8;
    for (let gx = s.x + 30; gx < s.x + s.w - 20; gx += 95) {
      sketchLine(gx, s.y, gx - 4, s.y - 10, gx, 1);
      sketchLine(gx + 4, s.y, gx + 6, s.y - 12, gx + 1, 1);
      sketchLine(gx + 8, s.y, gx + 12, s.y - 8, gx + 2, 1);
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#555';
  }
}

function drawPlatforms() {
  ctx.lineWidth = 2.5;
  for (const o of oneways) {
    ctx.strokeStyle = '#555';
    sketchRect(o.x, o.y, o.w, 14, o.x * 0.17);
    ctx.strokeStyle = '#888';
    hatch(o.x, o.y, o.w, 14, o.x * 0.41, 10, 0.3);
  }
  // 铅笔现画平台
  for (const s of sketches) {
    if (s.progress > 0) {
      const drawnW = s.w * s.progress;
      ctx.strokeStyle = s.progress >= 1 ? '#555' : '#999';
      ctx.lineWidth = 2.5;
      sketchLine(s.x, s.y, s.x + drawnW, s.y, s.x * 0.19, 2);
      if (s.progress > 0.25) {
        sketchLine(s.x, s.y + 14, s.x + drawnW * Math.min(1, s.progress * 1.2), s.y + 14, s.x * 0.23, 1);
        sketchLine(s.x, s.y, s.x, s.y + 14, s.x * 0.29, 1);
      }
      if (s.progress >= 1) {
        sketchLine(s.x + s.w, s.y, s.x + s.w, s.y + 14, s.x * 0.37, 1);
        ctx.strokeStyle = '#888';
        hatch(s.x, s.y, s.w, 14, s.x * 0.43, 10, 0.25);
      }
    }
    // 3D 铅笔：落笔 → 涂画 → 抬笔飞走
    if (s.progress > 0 && s.lift < 1) {
      const drawnW = s.w * s.progress;
      const appear = Math.min(1, s.progress / 0.12);
      const drop = (1 - easeOutCubic(appear)) * -280;
      const liftY = easeInCubic(s.lift) * -380;
      const scribble = s.progress < 1 ? Math.sin(frame * 0.8) * 3 : 0;
      const tipX = s.x + drawnW + scribble;
      const alpha = (1 - s.lift) * (0.4 + 0.6 * appear);
      const air = Math.abs(drop + liftY);
      ctx.fillStyle = 'rgba(60,60,60,' + (0.18 * alpha * Math.max(0, 1 - air / 200)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.ellipse(tipX + 30, s.y + 17, 42, 5.5, 0, 0, 6.28);
      ctx.fill();
      ctx.save();
      ctx.translate(tipX, s.y + drop + liftY);
      const wobble = s.progress < 1 ? Math.sin(frame * 0.3) * 0.05 : 0;
      pencil3D(-1.05 + wobble, 1.3, alpha);
      ctx.restore();
    }
  }
  // 弹簧
  for (const sp of springs) {
    const squish = sp.anim > 0 ? 0.55 : 1;
    const hh = sp.h * squish;
    const topY = sp.y + sp.h - hh;
    ctx.strokeStyle = '#d9772b';
    ctx.lineWidth = 2.2;
    const coils = 4;
    for (let i = 0; i < coils; i++) {
      const y1 = topY + hh * (i / coils), y2 = topY + hh * ((i + 1) / coils);
      sketchLine(sp.x + 4, y1, sp.x + sp.w - 4, (y1 + y2) / 2, 401 + i, 1);
      sketchLine(sp.x + sp.w - 4, (y1 + y2) / 2, sp.x + 4, y2, 421 + i, 1);
    }
    ctx.strokeStyle = '#555';
    sketchLine(sp.x, topY, sp.x + sp.w, topY, 441, 2, 1.5);
  }
}

// 被橡皮擦擦掉的世界：覆盖白色，但保留纸的横格线
function drawErased() {
  const f = erasedFront();
  if (f < 0) return;
  const x0 = 1865, x1 = Math.min(f, CHASE_STOP - 6);
  if (x1 <= x0) return;
  ctx.fillStyle = 'rgba(253,251,243,0.97)';
  ctx.fillRect(x0, -10, x1 - x0, H + 20);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0, -10, x1 - x0, H + 20);
  ctx.clip();
  ctx.strokeStyle = 'rgba(120,160,220,0.4)';
  ctx.lineWidth = 1;
  for (let y = 60; y < H; y += 32) {
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  }
  ctx.restore();
}

// 改稿时刻：渐进的擦除留白 + 起毛边的纸 + 倒过来打磨的 3D 铅笔
function drawRewrite() {
  if (rewrite.state === 'none') return;
  const w = (REWRITE_X1 - REWRITE_X0) * rewrite.prog;
  if (w > 0) {
    // 擦掉的地面：覆白、补回横格线
    ctx.fillStyle = 'rgba(253,251,243,0.97)';
    ctx.fillRect(REWRITE_X0, GROUND_Y - 6, w, H - GROUND_Y + 30);
    ctx.save();
    ctx.beginPath();
    ctx.rect(REWRITE_X0, GROUND_Y - 6, w, H - GROUND_Y + 30);
    ctx.clip();
    ctx.strokeStyle = 'rgba(120,160,220,0.4)';
    ctx.lineWidth = 1;
    for (let y = 60; y < H; y += 32) {
      ctx.beginPath(); ctx.moveTo(REWRITE_X0, y); ctx.lineTo(REWRITE_X0 + w, y); ctx.stroke();
    }
    ctx.restore();
    // 起毛边：擦痕的灰色小卷
    ctx.strokeStyle = 'rgba(165,155,132,0.55)';
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 6; i++) {
      const mx = REWRITE_X0 + 12 + i * 26;
      if (mx > REWRITE_X0 + w - 8) break;
      sketchLine(mx, GROUND_Y - 2 + (i % 2) * 5, mx + 14, GROUND_Y + 2 + (i % 3) * 4, 950 + i, 1, 1.2);
    }
  }
  // 倒转的铅笔：笔尾粉色小橡皮贴着地面来回打磨
  if (rewrite.state === 'erase') {
    const ex = REWRITE_X0 + (REWRITE_X1 - REWRITE_X0) * rewrite.prog
             + Math.sin(rewrite.t * 0.55) * 13;
    const a = 1.25 + Math.sin(rewrite.t * 0.55) * 0.1;   // 笔尾朝下的倾角
    const L = 153 * 1.15;
    ctx.fillStyle = 'rgba(60,60,60,0.16)';
    ctx.beginPath();
    ctx.ellipse(ex, GROUND_Y + 2, 30, 5, 0, 0, 6.28);
    ctx.fill();
    ctx.save();
    ctx.translate(ex - Math.cos(a) * L, GROUND_Y - 4 - Math.sin(a) * L);
    pencil3D(a, 1.15, 1);
    ctx.restore();
  }
}

function drawChaseEraser() {
  if (!chase.active) return;
  const shakeX = chase.phase === 'pause' ? Math.sin(chase.t * 0.9) * 3 : 0;
  const e = {
    x: chase.x + shakeX,
    y: chase.y + (chase.phase === 'sink' ? chase.sink : 0),
    w: chase.w, h: chase.h,
  };
  const alpha = chase.phase === 'sink' ? Math.max(0, 1 - chase.sink / 240) : 1;
  drawEraser3D(e, alpha);
}

// 蜡笔龙（佐伊画的朋友）
function drawDragon() {
  if (dragon.state === 'none') return;
  const x = dragon.x, y = dragon.y;
  const flySpeed = dragon.state === 'fly' ? 0.38 : 0.12;
  const flap = Math.sin(frame * flySpeed) * (dragon.state === 'fly' ? 22 : 8);
  ctx.save();
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // 身体（淡绿蜡笔填色 + 涂鸦轮廓）
  ctx.fillStyle = 'rgba(63,174,90,0.22)';
  ctx.beginPath();
  ctx.ellipse(x + 62, y + 26, 48, 24, 0, 0, 6.28);
  ctx.fill();
  ctx.strokeStyle = '#2c8a4b';
  ctx.save();
  ctx.translate(x + 62, y + 26);
  ctx.scale(1.7, 1);
  sketchCircle(0, 0, 26, x * 0.07);
  ctx.restore();
  // 远侧翅膀
  ctx.strokeStyle = 'rgba(44,138,75,0.55)';
  ctx.beginPath();
  ctx.moveTo(x + 52, y + 10);
  ctx.quadraticCurveTo(x + 30, y - 28 - flap * 0.7, x + 14, y - 10 - flap * 0.7);
  ctx.quadraticCurveTo(x + 34, y + 4, x + 52, y + 10);
  ctx.stroke();
  // 脖子和头（朝右飞行）
  ctx.strokeStyle = '#2c8a4b';
  sketchLine(x + 100, y + 14, x + 122, y - 6, x * 0.11, 1, 1.5);
  sketchCircle(x + 130, y - 10, 12, x * 0.13);
  // 口鼻、眼睛、角
  sketchLine(x + 140, y - 8, x + 150, y - 5, x * 0.17, 1, 1);
  ctx.fillStyle = '#1d5c33';
  ctx.beginPath(); ctx.arc(x + 132, y - 14, 2.2, 0, 6.28); ctx.fill();
  sketchLine(x + 126, y - 20, x + 122, y - 28, x * 0.19, 1, 1);
  sketchLine(x + 133, y - 21, x + 132, y - 30, x * 0.21, 1, 1);
  // 近侧翅膀
  ctx.strokeStyle = '#2c8a4b';
  ctx.fillStyle = 'rgba(63,174,90,0.18)';
  ctx.beginPath();
  ctx.moveTo(x + 70, y + 8);
  ctx.quadraticCurveTo(x + 50, y - 34 - flap, x + 26, y - 14 - flap);
  ctx.quadraticCurveTo(x + 48, y + 6, x + 70, y + 8);
  ctx.fill(); ctx.stroke();
  // 尾巴
  ctx.beginPath();
  ctx.moveTo(x + 16, y + 28);
  ctx.quadraticCurveTo(x - 8, y + 34, x - 14, y + 18);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - 14, y + 18); ctx.lineTo(x - 22, y + 14);
  ctx.moveTo(x - 14, y + 18); ctx.lineTo(x - 20, y + 24);
  ctx.stroke();
  // 小短腿
  sketchLine(x + 44, y + 46, x + 42, y + 58, x * 0.23, 1, 1);
  sketchLine(x + 82, y + 46, x + 84, y + 58, x * 0.27, 1, 1);
  // 等待时的提示
  if (dragon.state === 'wait') {
    ctx.fillStyle = 'rgba(90,90,90,0.85)';
    ctx.font = '15px ' + FONT;
    ctx.textAlign = 'center';
    const who = players.length === 2 ? '两个人都站上来' : '站到它的背上';
    ctx.fillText(who + '，它就会起飞', x + 62, y - 48);
  }
  ctx.restore();
}

function drawHazardsErased() {
  drawErased();
  drawRewrite();
  drawChaseEraser();
  if (finale.state !== 'none' && finale.state !== 'gone') drawEraser3D(finale, 1);
}

// 黑蜡笔山洞：洞顶涂黑、钟乳石、光照平台、灯笼、墨水之门
// 镜头外剔除：x 区间完全不在可视范围就跳过绘制
function offCam(x0, x1) { return x1 < camX - 60 || x0 > camX + W + 60; }

function drawCave() {
  if (offCam(CAVE_X0 - 100, CAVE_X1 + 220)) return;   // 远离山洞时整段不绘制
  ctx.save();
  // 洞顶：黑蜡笔重涂
  ctx.strokeStyle = 'rgba(20,16,28,0.85)';
  ctx.lineWidth = 2.5;
  hatch(CAVE_X0, 0, CAVE_X1 - CAVE_X0, 150, 777, 9, 0.5);
  // 垂下的钟乳石涂鸦
  for (let i = 0; i < 7; i++) {
    const sx = CAVE_X0 + 120 + i * 160;
    const len = 40 + sr(i * 13) * 50;
    sketchLine(sx, 140, sx + 8, 140 + len, 778 + i, 1, 2);
    sketchLine(sx + 16, 140, sx + 8, 140 + len, 786 + i, 1, 2);
  }
  // 洞口拱
  ctx.strokeStyle = 'rgba(20,16,28,0.7)';
  for (const mx of [CAVE_X0, CAVE_X1]) {
    ctx.beginPath();
    for (let i = 0; i <= 10; i++) {
      const a = Math.PI + i / 10 * Math.PI;
      const px = mx + Math.cos(a) * 90 + (sr(794 + i) - 0.5) * 4;
      const py = GROUND_Y + Math.sin(a) * 320 + (sr(804 + i) - 0.5) * 4;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.stroke();
  }
  // 光照平台：被照亮时金色实体，余光中是若隐若现的灰影
  for (const pl of cavePlats) {
    const lit = platLit(pl);
    const near = firefly.on
      ? Math.hypot(pl.x + pl.w / 2 - firefly.x, pl.y - firefly.y) : 1e9;
    if (lit) {
      ctx.strokeStyle = '#e6c84a';
      ctx.lineWidth = 2.5;
      sketchRect(pl.x, pl.y, pl.w, 14, pl.x * 0.21);
      ctx.strokeStyle = 'rgba(230,200,74,0.5)';
      hatch(pl.x, pl.y, pl.w, 14, pl.x * 0.47, 10, 0.3);
    } else if (near < 320) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.05, 0.3 - near / 1100);
      ctx.strokeStyle = '#aaa';
      ctx.lineWidth = 2.5;
      sketchRect(pl.x, pl.y, pl.w, 14, pl.x * 0.21);
      ctx.restore();
    }
  }
  // 守门人猫头鹰
  drawOwl();
  // 答案泡泡
  if (quiz.active && quiz.cool === 0) {
    const q = quiz.qs[quiz.idx];
    for (let i = 0; i < 3; i++) {
      const bx = BUBBLE_POS[i][0];
      const by = BUBBLE_POS[i][1] + Math.sin(frame * 0.07 + i * 2.1) * 4;
      ctx.fillStyle = 'rgba(253,251,243,0.88)';
      ctx.beginPath(); ctx.arc(bx, by, 26, 0, 6.28); ctx.fill();
      ctx.strokeStyle = '#3a3152';
      ctx.lineWidth = 2.2;
      sketchCircle(bx, by, 27, bx);
      ctx.fillStyle = '#3a3152';
      ctx.font = '700 22px ' + FONT;
      ctx.textAlign = 'center';
      ctx.fillText('①②③'[i], bx, by + 8);
    }
  }
  // 墨水之门
  if (inkGate.anim < 1) {
    ctx.save();
    ctx.globalAlpha = 1 - inkGate.anim;
    ctx.fillStyle = 'rgba(25,18,40,0.92)';
    ctx.fillRect(inkGate.x, inkGate.y, inkGate.w, inkGate.h);
    ctx.strokeStyle = '#16101f';
    ctx.lineWidth = 2.5;
    sketchRect(inkGate.x, inkGate.y, inkGate.w, inkGate.h, 801);
    for (let i = 0; i < 4; i++) {
      sketchLine(inkGate.x + 6 + i * 8, inkGate.y + 8,
                 inkGate.x + 4 + i * 8, inkGate.y + inkGate.h - 6, 812 + i, 1, 3);
    }
    ctx.restore();
  }
  ctx.restore();
}

// 守门人猫头鹰：用墨水画的，会眨眼、会高兴也会生气
function drawOwl() {
  if (inkGate.anim >= 1) return;   // 门开后它隐入黑暗
  const x = owl.x, y = owl.y;
  const bob = Math.sin(frame * 0.05) * 1.5;
  ctx.save();
  ctx.globalAlpha = 1 - inkGate.anim;
  ctx.translate(x, y + bob);
  ctx.lineCap = 'round';
  // 身体
  ctx.fillStyle = 'rgba(58,49,82,0.85)';
  ctx.beginPath(); ctx.ellipse(0, 0, 20, 26, 0, 0, 6.28); ctx.fill();
  ctx.strokeStyle = '#241d38';
  ctx.lineWidth = 2.4;
  sketchCircle(0, -4, 21, 881);
  // 肚皮花纹
  ctx.strokeStyle = 'rgba(203,183,255,0.5)';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 3; i++) {
    sketchLine(-8, 6 + i * 6, 8, 6 + i * 6, 882 + i, 1, 1.5);
  }
  // 耳羽
  ctx.strokeStyle = '#241d38';
  ctx.lineWidth = 2.4;
  sketchLine(-12, -20, -17, -32, 885, 1);
  sketchLine(12, -20, 17, -32, 886, 1);
  // 眼睛：平时圆瞪，高兴眯成 ^^，生气压眉，每隔几秒眨一下
  const blink = frame % 220 < 8;
  ctx.fillStyle = '#fff';
  if (!blink && owl.mood >= 0) {
    ctx.beginPath(); ctx.arc(-8, -10, 7.5, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(8, -10, 7.5, 0, 6.28); ctx.fill();
  }
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2.2;
  if (owl.mood > 0) {        // 高兴 ^^
    ctx.fillStyle = 'rgba(58,49,82,1)';
    ctx.beginPath(); ctx.arc(-8, -10, 8, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(8, -10, 8, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(-8, -7, 6, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
    ctx.beginPath(); ctx.arc(8, -7, 6, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
  } else if (!blink) {
    // 瞳孔盯着最近的玩家
    let look = 0;
    let best = 1e9;
    for (const p of players) {
      if (p.dead > 0) continue;
      const d = p.x - owl.x;
      if (Math.abs(d) < best) { best = Math.abs(d); look = Math.max(-3, Math.min(3, d * 0.02)); }
    }
    ctx.fillStyle = '#16101f';
    ctx.beginPath(); ctx.arc(-8 + look, -10, 3.2, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(8 + look, -10, 3.2, 0, 6.28); ctx.fill();
    if (owl.mood < 0) {      // 怒眉
      ctx.strokeStyle = '#241d38';
      ctx.lineWidth = 3;
      sketchLine(-15, -20, -2, -15, 887, 1);
      sketchLine(15, -20, 2, -15, 888, 1);
    }
  }
  // 喙
  ctx.fillStyle = '#e6a817';
  ctx.beginPath();
  ctx.moveTo(-3, -4); ctx.lineTo(3, -4); ctx.lineTo(0, 2);
  ctx.closePath(); ctx.fill();
  // 小脚
  ctx.strokeStyle = '#241d38';
  ctx.lineWidth = 2;
  sketchLine(-7, 26, -7, 30, 889, 1);
  sketchLine(7, 26, 7, 30, 890, 1);
  ctx.restore();
}

// 萤火虫（提灯人）
function drawFirefly() {
  if (!firefly.on) return;
  ctx.save();
  ctx.fillStyle = '#ffe27a';
  ctx.beginPath(); ctx.arc(firefly.x, firefly.y, 4.5, 0, 6.28); ctx.fill();
  ctx.strokeStyle = 'rgba(255,226,122,0.85)';
  ctx.lineWidth = 1.6;
  const fl = Math.sin(frame * 0.5) * 4;
  sketchLine(firefly.x - 3, firefly.y - 4, firefly.x - 9, firefly.y - 9 - fl, 808, 1, 1);
  sketchLine(firefly.x + 3, firefly.y - 4, firefly.x + 9, firefly.y - 9 - fl, 809, 1, 1);
  ctx.restore();
}

// 黑暗层：离屏画黑幕，再用径向渐变在光源处“挖洞”
function drawDarkness() {
  if (darkness < 0.02) return;
  dctx.clearRect(0, 0, W, H);
  dctx.fillStyle = 'rgba(12,8,18,' + darkness.toFixed(3) + ')';
  dctx.fillRect(0, 0, W, H);
  dctx.globalCompositeOperation = 'destination-out';
  const punch = (wx, wy, r) => {
    const sx = (wx - cam.cx) * cam.zoom + W / 2;
    const sy = (wy - cam.cy) * cam.zoom + H / 2;
    const sr2 = r * cam.zoom;
    if (sx < -sr2 || sx > W + sr2) return;
    const g = dctx.createRadialGradient(sx, sy, sr2 * 0.25, sx, sy, sr2);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(0.55, 'rgba(0,0,0,0.85)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    dctx.fillStyle = g;
    dctx.beginPath(); dctx.arc(sx, sy, sr2, 0, 6.28); dctx.fill();
  };
  if (firefly.on) punch(firefly.x, firefly.y, 190 + Math.sin(frame * 0.1) * 12);
  for (const p of players) if (p.dead === 0) punch(p.x + p.w / 2, p.y + 20, 70);
  if (!inkGate.open) punch(owl.x, owl.y - 30, quiz.active ? 270 : 110);   // 守门人的光
  dctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(darkCvs, 0, 0);
}

// 插在地上的蜡笔剑（由 3D 铅笔现场画出）
function drawSwordItems() {
  for (let i = 0; i < swordItems.length; i++) {
    const si = swordItems[i];
    if (!si.taken && si.progress > 0) {
      const pr = si.progress;
      ctx.save();
      ctx.translate(si.x + 18, GROUND_Y);
      ctx.rotate(-0.14);
      ctx.lineCap = 'round';
      // 剑尖插在纸里，刃口向上长出来
      ctx.strokeStyle = '#5a7d9a';
      ctx.lineWidth = 3.2;
      const blade = 28 * Math.min(1, pr / 0.6);
      sketchLine(0, 0, 0, -blade, si.x, 2, 1.5);
      ctx.lineWidth = 1.6;
      sketchLine(-2.5, -3, -2.5, -blade + 3, si.x + 1, 1, 1.2);
      if (pr > 0.6) {
        ctx.strokeStyle = '#b9831e';
        ctx.lineWidth = 2.6;
        sketchLine(-9, -28, 9, -28, si.x + 2, 2, 1.4);
      }
      if (pr > 0.75) {
        ctx.strokeStyle = '#7a4ccf';
        ctx.lineWidth = 3;
        sketchLine(0, -28, 0, -28 - 11 * Math.min(1, (pr - 0.75) / 0.25), si.x + 3, 2, 1.4);
      }
      if (pr >= 1) {
        ctx.strokeStyle = '#b9831e';
        ctx.lineWidth = 2;
        sketchCircle(0, -42, 3.5, si.x + 4);
        // 微光
        ctx.strokeStyle = 'rgba(230,168,23,' + (0.4 + 0.3 * Math.sin(frame * 0.12)) + ')';
        star5(10, -38, 5, frame * 0.05, si.x + 5);
        ctx.stroke();
      }
      ctx.restore();
      if (pr >= 1 && i === 0) {
        ctx.fillStyle = 'rgba(90,90,90,0.85)';
        ctx.font = '15px ' + FONT;
        ctx.textAlign = 'center';
        const hint = players.length === 2 ? '走近拾取 · 佐伊 F 挥剑 / 米欧 ↓ 挥剑' : '走近拾取 · 按 F 挥剑';
        ctx.fillText(hint, si.x + 50, GROUND_Y - 76);
      }
    }
    // 3D 铅笔画剑动画
    if (!si.taken && si.progress > 0 && si.lift < 1) {
      const appear = Math.min(1, si.progress / 0.15);
      const drop = (1 - easeOutCubic(appear)) * -280;
      const liftY = easeInCubic(si.lift) * -380;
      const tipY = GROUND_Y - 44 * si.progress;
      const alpha = (1 - si.lift) * (0.4 + 0.6 * appear);
      ctx.save();
      ctx.translate(si.x + 18 + (si.progress < 1 ? Math.sin(frame * 0.8) * 2 : 0), tipY + drop + liftY);
      pencil3D(-1.05 + (si.progress < 1 ? Math.sin(frame * 0.3) * 0.05 : 0), 1.2, alpha);
      ctx.restore();
    }
  }
}

// 墨水怪物
function drawMonsters() {
  for (const m of monsters) {
    if (m.dead) continue;
    if (offCam(m.x - 40, m.x + m.w + 40)) continue;
    const flash = m.hurtT > 0 && frame % 4 < 2;
    const cx = m.x + m.w / 2, cy = m.y + m.h / 2;
    ctx.fillStyle = 'rgba(60,60,60,0.15)';
    ctx.beginPath();
    ctx.ellipse(cx, GROUND_Y - 2, m.w * 0.55, 5, 0, 0, 6.28);
    ctx.fill();
    // 墨团身体（不断蠕动的涂坏的形状）
    ctx.fillStyle = flash ? '#9a8fc4' : '#2b2440';
    ctx.strokeStyle = '#16101f';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    const N = 12;
    for (let i = 0; i <= N; i++) {
      const a = i / N * Math.PI * 2;
      const rr = 1 + (sr(m.seed + (i % N) * 3.7) - 0.5) * 0.3
               + Math.sin(frame * 0.12 + m.seed + i) * 0.05;
      const px = cx + Math.cos(a) * m.w * 0.5 * rr;
      const py = cy + Math.sin(a) * m.h * 0.52 * rr;
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    }
    ctx.closePath(); ctx.fill(); ctx.stroke();
    // 底部墨滴
    ctx.strokeStyle = '#2b2440';
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const dx2 = (i - 1) * m.w * 0.25;
      sketchLine(cx + dx2, m.y + m.h - 4, cx + dx2 + 2, m.y + m.h + 4 + sr(m.seed + i) * 5, m.seed + i * 7, 1, 1);
    }
    // 眼睛盯着最近的玩家
    let look = 0;
    {
      let best = 1e9;
      for (const p of players) {
        if (p.dead > 0) continue;
        const d = p.x - m.x;
        if (Math.abs(d) < best) { best = Math.abs(d); look = Math.sign(d) * 3; }
      }
    }
    const eyeR = m.big ? 9 : 5.5;
    const eyeY = cy - m.h * 0.14;
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx - m.w * 0.18 + look, eyeY, eyeR, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + m.w * 0.18 + look, eyeY, eyeR, 0, 6.28); ctx.fill();
    ctx.fillStyle = '#16101f';
    ctx.beginPath(); ctx.arc(cx - m.w * 0.18 + look * 1.6, eyeY + 1, eyeR * 0.42, 0, 6.28); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + m.w * 0.18 + look * 1.6, eyeY + 1, eyeR * 0.42, 0, 6.28); ctx.fill();
    // 怒眉
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.2;
    sketchLine(cx - m.w * 0.3 + look, eyeY - eyeR - 4, cx - m.w * 0.08 + look, eyeY - eyeR + 1, m.seed + 21, 1, 1);
    sketchLine(cx + m.w * 0.3 + look, eyeY - eyeR - 4, cx + m.w * 0.08 + look, eyeY - eyeR + 1, m.seed + 22, 1, 1);
    // Boss：白牙 + 血条
    if (m.big) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2;
      const my = cy + m.h * 0.2;
      ctx.beginPath();
      for (let i = 0; i <= 6; i++) {
        const px = cx - m.w * 0.24 + i * (m.w * 0.48 / 6);
        const py = my + (i % 2 === 0 ? 0 : 7);
        i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
      }
      ctx.stroke();
      const bw = 84;
      ctx.fillStyle = 'rgba(40,30,50,0.35)';
      ctx.fillRect(cx - bw / 2, m.y - 18, bw, 8);
      ctx.fillStyle = '#d9534f';
      ctx.fillRect(cx - bw / 2, m.y - 18, bw * (m.hp / m.maxHp), 8);
      ctx.strokeStyle = '#444';
      ctx.lineWidth = 1.4;
      sketchRect(cx - bw / 2, m.y - 18, bw, 8, m.seed + 31);
    }
  }
}

function drawCollectibles() {
  const f = erasedFront();
  for (const st of starList) {
    if (st.got) continue;
    if (st.x < f) continue;   // 被擦掉区域里的星星不再显示
    if (offCam(st.x - 20, st.x + 20)) continue;
    const bob = Math.sin(frame * 0.06 + st.ph) * 4;
    ctx.strokeStyle = '#e6a817';
    ctx.fillStyle = 'rgba(246,200,80,0.35)';
    ctx.lineWidth = 2.2;
    star5(st.x, st.y + bob, 12, Math.sin(frame * 0.03 + st.ph) * 0.25, st.x);
    ctx.fill(); ctx.stroke();
  }
}

function drawCheckpointsAndGoal() {
  ctx.lineWidth = 2.4;
  for (const cp of checkpoints) {
    ctx.strokeStyle = '#555';
    sketchLine(cp.x, GROUND_Y, cp.x, GROUND_Y - 62, cp.x, 2);
    const col = cp.active ? '#e2574c' : '#aaa';
    ctx.strokeStyle = col;
    ctx.fillStyle = cp.active ? 'rgba(226,87,76,0.3)' : 'rgba(170,170,170,0.2)';
    const wave = cp.active ? Math.sin(frame * 0.1) * 3 : 0;
    ctx.beginPath();
    ctx.moveTo(cp.x, GROUND_Y - 62);
    ctx.lineTo(cp.x + 34, GROUND_Y - 52 + wave);
    ctx.lineTo(cp.x, GROUND_Y - 42);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  }
  const g = goal;
  ctx.strokeStyle = '#7a4ccf';
  ctx.lineWidth = 3;
  sketchRect(g.x, g.y + 30, g.w, g.h - 30, 901);
  ctx.beginPath();
  const n = 12;
  for (let i = 0; i <= n; i++) {
    const a = Math.PI + i / n * Math.PI;
    const px = g.x + g.w / 2 + Math.cos(a) * (g.w / 2) + (sr(902 + i) - 0.5) * 2.5;
    const py = g.y + 30 + Math.sin(a) * 34 + (sr(912 + i) - 0.5) * 2.5;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();
  ctx.strokeStyle = 'rgba(122,76,207,0.4)';
  hatch(g.x, g.y + 10, g.w, g.h - 10, 903, 12, 0.18);
  ctx.strokeStyle = '#7a4ccf';
  sketchCircle(g.x + g.w - 20, g.y + 75, 5, 904);
  ctx.fillStyle = '#7a4ccf';
  ctx.font = '700 26px ' + FONT;
  ctx.textAlign = 'center';
  ctx.fillText('完', g.x + g.w / 2, g.y + 58);
  ctx.font = '15px ' + FONT;
  ctx.fillText('THE END', g.x + g.w / 2, g.y + 100);
  if (doorLocked) {
    // 被墨水封印的门
    ctx.strokeStyle = 'rgba(43,36,64,0.75)';
    ctx.lineWidth = 3.5;
    for (let i = 0; i < 5; i++) {
      sketchLine(g.x - 8, g.y + 14 + i * 24, g.x + g.w + 8, g.y + 26 + i * 22, 920 + i, 1, 5);
    }
    sketchLine(g.x - 2, g.y + 8, g.x + g.w + 2, g.y + g.h - 6, 930, 2, 3);
    sketchLine(g.x + g.w + 2, g.y + 8, g.x - 2, g.y + g.h - 6, 931, 2, 3);
    ctx.fillStyle = 'rgba(43,36,64,0.85)';
    ctx.font = '700 15px ' + FONT;
    ctx.textAlign = 'center';
    ctx.fillText('被墨水封住了…', g.x + g.w / 2, g.y - 14);
  } else {
    for (let i = 0; i < 4; i++) {
      const a = frame * 0.02 + i * 1.57;
      ctx.strokeStyle = 'rgba(230,168,23,0.8)';
      ctx.lineWidth = 1.8;
      star5(g.x + g.w / 2 + Math.cos(a) * 75, g.y + 50 + Math.sin(a) * 40, 6, a, 905 + i);
      ctx.stroke();
    }
  }
  if (mode === 'play' && players.length === 2) {
    const inside = players.filter(p => p.atGoal).length;
    if (inside === 1) {
      ctx.fillStyle = 'rgba(90,90,90,0.85)';
      ctx.font = '16px ' + FONT;
      ctx.fillText('等待另一位作者…', g.x + g.w / 2, g.y - 14);
    }
  }
}

function drawPlayerChar(p) {
  if (p.dead > 0) return;
  if (p.inv > 0 && frame % 8 < 3) return;   // 复活保护期闪烁
  const cx = p.x + p.w / 2;
  const headR = 9.5;
  const headY = p.y + headR + 1;
  const hipY = p.y + 31;
  const footY = p.y + p.h;
  const shoulderY = p.y + 21;
  const walk = p.onGround ? Math.sin(p.anim) : 0;
  const ink = p.colors.ink;

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = ink;
  sketchCircle(cx, headY, headR, p.seed);
  ctx.strokeStyle = p.colors.accent;
  ctx.lineWidth = 2.2;
  if (p.name === '佐伊') {
    sketchLine(cx - headR * 0.6, headY - headR * 0.8, cx - headR - 5, headY + 6, p.seed + 11, 1);
    sketchLine(cx, headY - headR, cx + 3 * p.face, headY - headR - 7, p.seed + 12, 1);
  } else {
    for (let i = -1; i <= 1; i++) {
      sketchLine(cx + i * 5, headY - headR + 1, cx + i * 7, headY - headR - 7, p.seed + 13 + i, 1);
    }
  }
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2.6;
  ctx.fillStyle = ink;
  ctx.beginPath(); ctx.arc(cx + 3 * p.face, headY - 2, 1.6, 0, 6.28); ctx.fill();
  ctx.beginPath(); ctx.arc(cx + 7 * p.face, headY - 2, 1.6, 0, 6.28); ctx.fill();
  ctx.beginPath();
  ctx.arc(cx + 4.5 * p.face, headY + 3, 3.5, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  sketchLine(cx, headY + headR, cx, hipY, p.seed + 1, 1, 1.5);
  if (!p.onGround) {
    sketchLine(cx, shoulderY, cx - 9, shoulderY - 9, p.seed + 2, 1, 1.5);
    sketchLine(cx, shoulderY, cx + 9, shoulderY - 9, p.seed + 3, 1, 1.5);
    sketchLine(cx, hipY, cx - 6, footY - 4, p.seed + 4, 1, 1.5);
    sketchLine(cx, hipY, cx + 7, footY - 7, p.seed + 5, 1, 1.5);
  } else {
    sketchLine(cx, shoulderY, cx - 8 * walk, shoulderY + 9, p.seed + 2, 1, 1.5);
    sketchLine(cx, shoulderY, cx + 8 * walk, shoulderY + 9, p.seed + 3, 1, 1.5);
    sketchLine(cx, hipY, cx + 7 * walk, footY, p.seed + 4, 1, 1.5);
    sketchLine(cx, hipY, cx - 7 * walk, footY, p.seed + 5, 1, 1.5);
  }
  // 手中的蜡笔剑
  if (p.hasSword) {
    const swing = p.attackT > 0 ? 1 - p.attackT / 14 : 0;
    const ang = -2.1 + swing * 2.5;          // 从背后扬起挥到身前
    const hx = cx + 8 * p.face, hy = shoulderY + 6;
    const ex = hx + Math.cos(ang) * 34 * p.face;
    const ey = hy + Math.sin(ang) * 34;
    if (p.attackT > 4) {
      ctx.save();
      ctx.translate(hx, hy);
      ctx.scale(p.face, 1);
      ctx.strokeStyle = 'rgba(90,125,154,0.35)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 30, -2.1, ang);
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = '#5a7d9a';
    ctx.lineWidth = 3;
    sketchLine(hx, hy, ex, ey, p.seed + 31, 2, 1.4);
    const gx1 = hx + Math.cos(ang) * 8 * p.face, gy1 = hy + Math.sin(ang) * 8;
    ctx.strokeStyle = '#b9831e';
    ctx.lineWidth = 2.2;
    sketchLine(gx1 + Math.sin(ang) * 5 * p.face, gy1 - Math.cos(ang) * 5,
               gx1 - Math.sin(ang) * 5 * p.face, gy1 + Math.cos(ang) * 5, p.seed + 32, 1, 1);
  }
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.75;
  ctx.font = '13px ' + FONT;
  ctx.textAlign = 'center';
  ctx.fillText(p.name, cx, p.y - 8);
  ctx.globalAlpha = 1;
}

function drawParticles() {
  for (const q of particles) {
    ctx.globalAlpha = q.life / q.max;
    ctx.strokeStyle = q.col;
    ctx.lineWidth = 1.6;
    sketchCircle(q.x, q.y, q.r, q.x + q.y, 0.5);
  }
  ctx.globalAlpha = 1;
}

/* ---------------- 旁白（手写打字机） ---------------- */
function drawNarration() {
  if (!narration) return;
  const len = narration.text.length;
  const age = frame - narration.t0;
  const shown = Math.min(len, Math.floor(age / 2.2));
  const fadeStart = len * 2.2 + 320;
  let a = 1;
  if (age > fadeStart) a = Math.max(0, 1 - (age - fadeStart) / 60);
  if (a <= 0) { narration = null; return; }
  ctx.save();
  ctx.globalAlpha = a;
  ctx.translate(W / 2, 92);
  ctx.rotate(-0.008);
  const isMem = narration.layer === 'memory';
  if (isMem) {
    // 回忆层：多年后的声音，淡紫色，前面有一支小钢笔标记
    ctx.fillStyle = '#7a63b8';
    ctx.font = '600 19px ' + FONT;
  } else {
    // 故事层：十岁佐伊写下的句子
    ctx.fillStyle = '#3f3f3f';
    ctx.font = '700 21px ' + FONT;
  }
  ctx.textAlign = 'center';
  const txt = narration.text.slice(0, shown);
  ctx.fillText((isMem ? '✎ ' : '') + txt + (shown < len && Math.floor(frame / 14) % 2 === 0 ? '▏' : ''), 0, 0);
  ctx.restore();
}

// 电影遮幅条
function drawLetterbox() {
  if (letterbox < 1) return;
  ctx.fillStyle = '#1c1724';
  ctx.fillRect(0, 0, W, letterbox);
  ctx.fillRect(0, H - letterbox, W, letterbox);
}

// 翻页转场：一页纸从右向左掠过
function drawFlip() {
  if (flip <= 0) return;
  flip--;
  const p = flip / FLIP_MAX;
  const edge = W * p * p * 1.1;
  if (edge <= 0) return;
  ctx.save();
  ctx.fillStyle = '#fbf8ee';
  ctx.fillRect(0, 0, edge, H);
  ctx.strokeStyle = 'rgba(120,160,220,0.35)';
  ctx.lineWidth = 1;
  for (let y = 60; y < H; y += 32) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(edge, y); ctx.stroke();
  }
  // 翻起的页边高光与投影
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillRect(Math.max(0, edge - 24), 0, 24, H);
  const g = ctx.createLinearGradient(edge, 0, Math.min(W, edge + 46), 0);
  g.addColorStop(0, 'rgba(110,100,80,0.38)');
  g.addColorStop(1, 'rgba(110,100,80,0)');
  ctx.fillStyle = g;
  ctx.fillRect(edge, 0, 46, H);
  ctx.restore();
}

// 守门人问答面板（屏幕空间）
function drawQuiz() {
  if (!quiz.active) return;
  const q = quiz.qs[quiz.idx];
  ctx.save();
  ctx.textAlign = 'center';
  // 手绘对话框
  ctx.fillStyle = 'rgba(253,251,243,0.92)';
  ctx.fillRect(W / 2 - 330, 110, 660, 92);
  ctx.strokeStyle = '#3a3152';
  ctx.lineWidth = 2.2;
  sketchRect(W / 2 - 330, 110, 660, 92, 870);
  ctx.fillStyle = '#3a3152';
  ctx.font = '700 20px ' + FONT;
  ctx.fillText('守门人：' + q.q, W / 2, 138);
  ctx.font = '700 16px ' + FONT;
  ctx.fillText(q.a.map((a, i) => '①②③'[i] + ' ' + a).join('　 '), W / 2, 164);
  ctx.font = '15px ' + FONT;
  if (quiz.miss >= 2 && q.h) {            // 卡住两次 → 守门人给提示
    ctx.fillStyle = '#cf8a2b';
    ctx.fillText(q.h, W / 2, 190);
  } else {
    ctx.fillStyle = '#8a7fae';
    ctx.fillText('跳起来碰你选的泡泡 · 第 ' + (quiz.idx + 1) + ' / 3 题', W / 2, 190);
  }
  if (quiz.cool > 0) {
    const ok = quiz.ok;
    ctx.font = '700 22px ' + FONT;
    ctx.fillStyle = ok ? '#3fae5a' : '#d9534f';
    const line = ok ? '答对了！ ' + (q.r || '')
                    : (q.t || '「哼，不对。」再想想……');
    ctx.fillText(line, W / 2, 224);
  }
  ctx.restore();
}

// 触屏虚拟按键（屏幕空间，手绘风）
function drawTouchUI() {
  ctx.save();
  ctx.textAlign = 'center';
  for (const b of touchBtns) {
    if (b.id === 'atk' && !players.some(p => p.hasSword)) continue;  // 拿到剑才出现
    const held = Object.values(touchPts).includes(b.id);
    ctx.globalAlpha = held ? 0.9 : 0.42;
    ctx.fillStyle = '#fdfbf3';
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, 6.28); ctx.fill();
    ctx.strokeStyle = held ? '#7a4ccf' : '#555';
    ctx.lineWidth = 2.6;
    sketchCircle(b.x, b.y, b.r, 700 + b.x);
    ctx.fillStyle = '#444';
    ctx.font = '700 28px ' + FONT;
    ctx.fillText(b.icon, b.x, b.y + 10);
  }
  ctx.restore();
}

// 圆形小图标按钮：画底 + 符号，并登记点击区
function iconBtn(cx, cy, r, kind, action) {
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = '#fdfbf3';
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.28); ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = '#666';
  ctx.lineWidth = 2;
  sketchCircle(cx, cy, r, cx + kind.length);
  ctx.strokeStyle = '#444';
  ctx.fillStyle = '#444';
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  if (kind === 'pause') {
    ctx.fillRect(cx - 5, cy - 6, 3.4, 12);
    ctx.fillRect(cx + 1.6, cy - 6, 3.4, 12);
  } else if (kind === 'play') {
    ctx.beginPath(); ctx.moveTo(cx - 4, cy - 6); ctx.lineTo(cx - 4, cy + 6); ctx.lineTo(cx + 7, cy); ctx.closePath(); ctx.fill();
  } else if (kind === 'sound' || kind === 'muted') {
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy - 3); ctx.lineTo(cx - 3, cy - 3); ctx.lineTo(cx + 1, cy - 7);
    ctx.lineTo(cx + 1, cy + 7); ctx.lineTo(cx - 3, cy + 3); ctx.lineTo(cx - 7, cy + 3);
    ctx.closePath(); ctx.fill();
    if (kind === 'sound') {
      ctx.beginPath(); ctx.arc(cx + 1, cy, 7, -0.8, 0.8); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + 1, cy, 11, -0.7, 0.7); ctx.stroke();
    } else {
      ctx.strokeStyle = '#c0392b';
      ctx.beginPath(); ctx.moveTo(cx + 4, cy - 5); ctx.lineTo(cx + 12, cy + 5); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + 12, cy - 5); ctx.lineTo(cx + 4, cy + 5); ctx.stroke();
    }
  }
  ctx.restore();
  addClick(cx - r, cy - r, r * 2, r * 2, action);
}

function drawHUD() {
  ctx.save();
  ctx.textAlign = 'left';
  ctx.strokeStyle = '#e6a817';
  ctx.fillStyle = 'rgba(246,200,80,0.4)';
  ctx.lineWidth = 2;
  star5(34, 32, 11, 0, 999);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#555';
  ctx.font = '700 20px ' + FONT;
  ctx.fillText(gotStars + ' / ' + TOTAL_STARS, 54, 39);
  ctx.fillStyle = '#b3475c';
  ctx.fillText('✗ ' + deaths, 160, 39);
  const t = Math.floor((frame - startFrame) / 60);
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  ctx.textAlign = 'right';
  ctx.fillStyle = '#777';
  ctx.fillText(mm + ':' + ss, W - 96, 39);
  ctx.restore();
  // 暂停 / 静音 图标按钮（仅游玩中）
  if (mode === 'play') {
    iconBtn(W - 64, 30, 17, paused ? 'play' : 'pause', () => { paused = !paused; });
    iconBtn(W - 26, 30, 17, muted ? 'muted' : 'sound', () => setMuted(!muted));
  }
}

// 暂停遮罩：继续 / 重新开始 / 回到封面
function drawPauseOverlay() {
  ctx.save();
  ctx.fillStyle = 'rgba(28,22,40,0.55)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fdfbf3';
  ctx.font = '700 40px ' + FONT;
  ctx.fillText('—— 暂停 ——', W / 2, 150);
  const items = [
    { label: '继续', act: () => { paused = false; } },
    { label: '重新开始', act: () => startGame(players.length) },
    { label: '回到封面', act: () => backToMenu() },
  ];
  const bw = 260, bh = 56, gap = 20;
  let y = 210;
  for (const it of items) {
    const x = W / 2 - bw / 2;
    ctx.fillStyle = 'rgba(253,251,243,0.95)';
    ctx.fillRect(x, y, bw, bh);
    ctx.strokeStyle = '#7a4ccf';
    ctx.lineWidth = 2.4;
    sketchRect(x, y, bw, bh, 770 + y);
    ctx.fillStyle = '#444';
    ctx.font = '700 24px ' + FONT;
    ctx.fillText(it.label, W / 2, y + 37);
    addClick(x, y, bw, bh, it.act);
    y += bh + gap;
  }
  ctx.restore();
}

/* ---------------- 菜单 / 结算 ---------------- */
function drawMenu() {
  camX = 0;
  drawPaper();
  drawBackgroundDoodles();

  ctx.textAlign = 'center';
  ctx.save();
  ctx.translate(W / 2, 150);
  ctx.rotate(-0.02);
  ctx.fillStyle = '#444';
  ctx.font = '700 56px ' + FONT;
  ctx.fillText('佐伊的笔记本', 0, 0);
  ctx.strokeStyle = '#7a4ccf';
  ctx.lineWidth = 3;
  sketchLine(-200, 16, 200, 16, 7, 2);
  ctx.font = '20px ' + FONT;
  ctx.fillStyle = '#888';
  ctx.fillText('—— 《双影奇境》同人复刻 ——', 0, 48);
  ctx.restore();

  const previews = [
    makePlayer('佐伊', { ink: '#7a4ccf', accent: '#3fae5a' }, {}, W / 2 - 90),
    makePlayer('米欧', { ink: '#2a6fdb', accent: '#e0529c' }, {}, W / 2 + 64),
  ];
  for (const pv of previews) {
    pv.y = 250; pv.onGround = true;
    pv.anim = frame * 0.12;
    pv.face = pv.name === '佐伊' ? 1 : -1;
    drawPlayerChar(pv);
  }

  // 封面上躺着一支 3D 铅笔
  ctx.fillStyle = 'rgba(60,60,60,0.14)';
  ctx.beginPath(); ctx.ellipse(800, 320, 112, 8, 0.06, 0, 6.28); ctx.fill();
  ctx.save();
  ctx.translate(692, 312);
  pencil3D(-0.1, 1.5, 1);
  ctx.restore();

  // 开始按钮（点击 / 触摸 / 键盘 1·2 均可）
  for (const b of MENU_BTNS) {
    ctx.fillStyle = 'rgba(253,251,243,0.9)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = b.n === 1 ? '#7a4ccf' : '#2a6fdb';
    ctx.lineWidth = 2.6;
    sketchRect(b.x, b.y, b.w, b.h, 660 + b.n);
    ctx.fillStyle = '#555';
    ctx.globalAlpha = Math.floor(frame / 35) % 2 === 0 ? 1 : 0.72;
    ctx.font = '700 26px ' + FONT;
    ctx.fillText(b.label, b.x + b.w / 2, b.y + 42);
    if (TOUCH && b.n === 2) {                       // 一台手机玩不了双人，弱化
      ctx.globalAlpha = 0.8;
      ctx.font = '12px ' + FONT;
      ctx.fillStyle = '#999';
      ctx.fillText('（建议用键盘）', b.x + b.w / 2, b.y + 58);
    }
    ctx.globalAlpha = 1;
    addClick(b.x, b.y, b.w, b.h, () => startGame(b.n));
  }
  // 继续上次（有存档时）
  if (savedGame) {
    const seg = checkpoints.findIndex(c => c.x === savedGame.cp) + 1;
    const cw = 380, cx = W / 2 - cw / 2, cy = 300;
    ctx.fillStyle = 'rgba(63,174,90,0.14)';
    ctx.fillRect(cx, cy, cw, 26);
    ctx.strokeStyle = '#3fae5a';
    ctx.lineWidth = 2.2;
    sketchRect(cx, cy, cw, 26, 645);
    ctx.fillStyle = '#2c8a4b';
    ctx.font = '700 17px ' + FONT;
    ctx.fillText('▸ 继续上次（第 ' + (seg > 0 ? seg : '?') + ' 个存档点 · ⭐' + savedGame.stars + '）', W / 2, cy + 19);
    addClick(cx, cy, cw, 26, () => startGame(savedGame.n, savedGame.cp));
  }
  ctx.font = '16px ' + FONT;
  ctx.fillStyle = '#888';
  if (TOUCH) {
    ctx.fillText('◀ ▶ 移动 · 「跳」可二段跳 · ⚔ 挥剑 · 右上角可暂停/静音', W / 2, 450);
  } else {
    ctx.fillText('单人：方向键 / WASD 移动，空格跳（可二段跳），F 挥剑', W / 2, 446);
    ctx.fillText('双人：佐伊 = WASD + F 挥剑     米欧 = 方向键 + ↓ 挥剑', W / 2, 468);
  }
  ctx.fillText('铅笔画路、橡皮追逐、骑龙渡崖、拔剑斩墨怪——走进这个写到一半的故事', W / 2, TOUCH ? 478 : 494);
  iconBtn(W - 30, 30, 17, muted ? 'muted' : 'sound', () => setMuted(!muted));   // 封面静音
}

function drawWin() {
  ctx.fillStyle = 'rgba(253,251,243,0.92)';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(120,160,220,0.35)';
  ctx.lineWidth = 1;
  for (let y = 60; y < H; y += 32) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#444';
  ctx.font = '700 52px ' + FONT;
  ctx.fillText('～ 故事，完 ～', W / 2, 170);
  ctx.strokeStyle = '#e6a817';
  ctx.fillStyle = 'rgba(246,200,80,0.4)';
  ctx.lineWidth = 2.4;
  for (let i = 0; i < 3; i++) {
    star5(W / 2 - 70 + i * 70, 220, 16, Math.sin(frame * 0.05 + i), 950 + i);
    ctx.fill(); ctx.stroke();
  }
  const t = Math.floor((winFrame - startFrame) / 60);
  const mm = String(Math.floor(t / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  ctx.fillStyle = '#666';
  ctx.font = '24px ' + FONT;
  ctx.fillText('星星：' + gotStars + ' / ' + TOTAL_STARS + '      被擦掉：' + deaths + ' 次      用时：' + mm + ':' + ss, W / 2, 290);
  ctx.font = '700 22px ' + FONT;
  ctx.fillStyle = '#7a4ccf';
  if (Math.floor(frame / 35) % 2 === 0) {
    ctx.fillText(TOUCH ? '点一下屏幕，再读一遍这个故事'
                       : '按 R 再读一遍这个故事 · 按 Esc 回到封面', W / 2, 380);
  }
  ctx.font = '16px ' + FONT;
  ctx.fillStyle = '#999';
  ctx.fillText('「每个故事的结尾，都是下一个故事的开头。」—— 十岁的佐伊，写在最后一页', W / 2, 440);
}

/* ---------------- 主循环：固定步长逻辑 + 按刷新率绘制 ----------------
   逻辑恒定 60Hz，不再被 90/120Hz 高刷屏带成 1.5~2 倍速 */
function tick() {
  frame++;
  jitterPhase = Math.floor(frame / 8);
  if (mode === 'play' && !paused) {
    if (hitStop > 0) hitStop--;                       // 命中卡帧：世界短暂凝固
    else if (slowmo > 0) { slowmo--; if (frame % 2 === 0) update(); }  // 慢动作
    else update();
  }
}

function render() {
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);   // 每帧重置成 DPR 基准变换（高清）
  clickAreas = [];

  // 背景音乐状态机
  let ms = 'none';
  if (mode === 'menu' || mode === 'play') ms = 'calm';
  if (mode === 'play' && !paused) {
    if (monsters.some(m => !m.dead)) ms = 'boss';
    if (chase.active) ms = 'chase';
  }
  setMusic(ms);
  updateMusic();

  if (mode === 'menu') {
    drawMenu();
    drawFlip();
  } else {
    const shX = camShake > 0 ? (Math.random() - 0.5) * camShake : 0;
    const shY = camShake > 0 ? (Math.random() - 0.5) * camShake : 0;
    const applyCam = () => {
      ctx.translate(W / 2 + shX, H / 2 + shY);
      ctx.scale(cam.zoom, cam.zoom);
      ctx.translate(-cam.cx, -cam.cy);
    };
    ctx.fillStyle = '#fdfbf3';
    ctx.fillRect(0, 0, W, H);
    ctx.save(); applyCam(); drawPaperWorld(); ctx.restore();
    drawBackgroundDoodles();
    ctx.save();
    applyCam();
    drawWorldLabels();
    drawGround();
    drawCave();
    drawPlatforms();
    drawCollectibles();
    drawCheckpointsAndGoal();
    drawSwordItems();
    drawHazardsErased();
    drawDragon();
    drawMonsters();
    for (const p of players) drawPlayerChar(p);
    drawFirefly();
    drawParticles();
    ctx.restore();
    drawDarkness();
    drawLetterbox();
    drawHUD();
    drawNarration();
    drawQuiz();
    if (TOUCH && mode === 'play' && !paused) drawTouchUI();
    if (paused && mode === 'play') drawPauseOverlay();
    if (mode === 'win') drawWin();
    drawFlip();
  }
}

const STEP = 1000 / 60;
let acc = 0, lastT = performance.now();
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  let dt = now - lastT;
  lastT = now;
  if (dt > 250) dt = 250;            // 切后台回来别狂补帧
  acc += dt;
  let n = 0;
  while (acc >= STEP && n < 5) {
    tick();
    for (const k in pressed) pressed[k] = false;   // 边缘触发只喂给一个逻辑帧
    acc -= STEP;
    n++;
  }
  if (n >= 5) acc = 0;               // 防补帧螺旋
  render();
}
requestAnimationFrame(frameLoop);
