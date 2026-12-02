'use strict';
// 本体页面：换图、播动作、命中检测（透明处让鼠标穿过去）、拖拽、点击、滚轮、提示音。
const api = window.niang;
const img = document.getElementById('body');
const mover = document.getElementById('mover');
const tilt = document.getElementById('tilt');

// 本体的每一帧。所有帧画布一样大、鞋底在同一高度，共用一个显示框（统一高度、底部居中），换帧时人不跳。
const SRC = {
  idle: 'assets/body/idle.png',
  working: 'assets/body/working.png',
  done: 'assets/body/done.png',
  sitdown1: 'assets/body/sitdown1.png', // 坐下过渡：屈膝下蹲
  sitdown2: 'assets/body/sitdown2.png', // 坐下过渡：即将坐稳
  doze: 'assets/body/doze.png',         // 坐稳打盹，停在这一帧
  stretch: 'assets/body/stretch.png',   // 伸懒腰
  dangle: 'assets/body/dangle.png',     // 被拎起来、在空中
  crouch: 'assets/body/crouch.png'      // 落地屈膝
};
const STATES = ['idle', 'working', 'done', 'doze'];
// 站着 → 坐下打盹：依次过这两张过渡帧（每张停多少毫秒），最后停在 doze
const SIT_DOWN = [['sitdown1', 100], ['sitdown2', 100]];
// 落地：屈膝一下再站好
const LAND = [['crouch', 220]];
// 有朝向的帧：原图朝右，主进程说朝左时左右镜像。其余帧都是正面，不翻（翻了发花会跑到另一边）
const TURNS = ['dangle'];

let state = 'idle'; // 主进程给的状态
let shown = 'idle'; // 正在显示的帧；过渡途中和 state 不一样，命中检测按它算
let held = false;   // 被拎着或在空中：一直显示悬空那张
let facing = 1;     // 悬空时朝哪边：1 右、-1 左（主进程按横着挪的方向定）
let playId = 0;     // 每播一串加一；换状态、被拎起来时没播完的那串发现编号变了就作废
let playTimer = null;

// 预载并解码所有帧，换帧时不闪；顺便备好每帧的像素透明度，用来判断鼠标是不是点在她身上
const hit = {};
const keep = []; // 留着引用，解码好的图一直在内存里
const ready = Promise.all(Object.entries(SRC).map(([k, src]) => new Promise(done => {
  const im = new Image();
  keep.push(im);
  im.onload = () => {
    const c = document.createElement('canvas');
    c.width = im.naturalWidth;
    c.height = im.naturalHeight;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0);
    hit[k] = { w: c.width, h: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
    im.decode().catch(() => {}).then(done);
  };
  im.onerror = () => done();
  im.src = src;
})));

function show(k) {
  if (shown === k || !SRC[k]) return;
  shown = k;
  img.src = SRC[k];
  mirror();
}

// 显示的是有朝向的帧、又该朝左，就左右镜像（换帧和转身时都要重算）
function mirror() {
  img.classList.toggle('flip', facing < 0 && TURNS.includes(shown));
}

function stopPlay() {
  playId++;
  clearTimeout(playTimer);
  playTimer = null;
}

// 播一串 [帧, 毫秒]，播完停在当前状态那张。中途换了状态或被拎起来，剩下的帧一张也不再播
// （别叫 play：下面播蹦跳动画的函数叫 play，同名的话后定义的会把这个盖掉）
function playFrames(seq) {
  stopPlay();
  if (!seq.length) return show(held ? 'dangle' : state);
  const id = playId;
  let i = 0;
  const next = () => {
    if (id !== playId || held) return;
    if (i < seq.length) {
      const [k, ms] = seq[i++];
      show(k);
      playTimer = setTimeout(next, ms);
    } else {
      playTimer = null;
      show(state);
    }
  };
  ready.then(next);
}

// 主进程给的状态：字符串，或者 { state, intro }（intro 是换过去之前先播的一串，比如被点醒先伸懒腰）
function setBody(m) {
  const s = typeof m === 'string' ? m : m && m.state;
  if (!STATES.includes(s) || s === state) return;
  const intro = m && Array.isArray(m.intro) ? m.intro.filter(([k]) => SRC[k]) : [];
  state = s;
  document.body.className = s;
  if (held) return stopPlay(); // 拎着的时候先不换，落地后站成新状态
  playFrames(s === 'doze' ? SIT_DOWN : intro);
}
api.onBody(setBody);

// 自己玩的小动作：主进程只在她闲着的时候发
api.onAct(m => {
  if (held || !m || !Array.isArray(m.seq)) return;
  playFrames(m.seq.filter(([k]) => SRC[k]));
});

// 被拎起来、在空中：换成悬空那张；落地：屈膝一下再站好
api.onHeld(v => {
  if (!!v === held) return;
  held = !!v;
  if (held) {
    stopPlay();
    show('dangle');
  } else {
    playFrames(state === 'doze' ? [] : LAND);
  }
});

// 悬空时转身：往左拖、往左飞朝左，往右朝右
api.onFace(d => {
  facing = d < 0 ? -1 : 1;
  mirror();
});

const ANIMS = ['hop', 'jump', 'shake', 'squash'];
function play(cls) {
  if (!ANIMS.includes(cls)) return;
  mover.classList.remove(...ANIMS);
  void mover.offsetWidth; // 重新触发同一个动画
  mover.classList.add(cls);
}
mover.addEventListener('animationend', () => mover.classList.remove(...ANIMS));
api.onAnim(play);

function opaqueAt(cx, cy) {
  const h = hit[shown];
  if (!h) return false;
  const r = img.getBoundingClientRect();
  const scale = Math.min(r.width / h.w, r.height / h.h);
  if (!scale) return false;
  const left = r.left + (r.width - h.w * scale) / 2;
  const top = r.bottom - h.h * scale;
  const u = (cx - left) / scale;
  const ix = Math.floor(img.classList.contains('flip') ? h.w - u : u); // 镜像着的时候从右往左数
  const iy = Math.floor((cy - top) / scale);
  // 周围几个像素有不透明就算点中，细描边的地方也好点
  for (let dy = -4; dy <= 4; dy += 4) {
    for (let dx = -4; dx <= 4; dx += 4) {
      const x = ix + dx;
      const y = iy + dy;
      if (x < 0 || y < 0 || x >= h.w || y >= h.h) continue;
      if (h.data[(y * h.w + x) * 4 + 3] > 40) return true;
    }
  }
  return false;
}

let ignoring = true;
let dragging = false;
let down = null;

function setIgnore(v) {
  if (v === ignoring) return;
  ignoring = v;
  api.ignore(v);
}

window.addEventListener('mousemove', e => {
  if (!down) setIgnore(!opaqueAt(e.clientX, e.clientY));
});
window.addEventListener('mouseleave', () => {
  if (!down) setIgnore(true);
});

window.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !opaqueAt(e.clientX, e.clientY)) return;
  setIgnore(false);
  down = { sx: e.screenX, sy: e.screenY, cx: e.clientX, cy: e.clientY, t: performance.now(), moved: false };
  try { document.documentElement.setPointerCapture(e.pointerId); } catch {}
});

window.addEventListener('pointermove', e => {
  if (!down) return;
  if (!down.moved) {
    if (Math.hypot(e.screenX - down.sx, e.screenY - down.sy) < 4) return;
    down.moved = true;
    dragging = true;
    api.dragStart({ ox: down.cx, oy: down.cy, sx: down.sx, sy: down.sy });
  }
  api.dragMove({ sx: e.screenX, sy: e.screenY });
});

function endPointer(e) {
  if (!down) return;
  if (down.moved) api.dragEnd({ sx: e.screenX, sy: e.screenY });
  else if (performance.now() - down.t < 500) api.click();
  down = null;
  dragging = false;
  setIgnore(!opaqueAt(e.clientX, e.clientY));
}
window.addEventListener('pointerup', endPointer);
window.addEventListener('pointercancel', endPointer);

// 滚轮调大小：触控板一滑会来一串事件，攒够了再发
let wheelAcc = 0;
let wheelAt = 0;
window.addEventListener('wheel', e => {
  if (!opaqueAt(e.clientX, e.clientY)) return;
  wheelAcc += e.deltaY;
  const now = performance.now();
  if (Math.abs(wheelAcc) >= 40 && now - wheelAt > 90) {
    api.wheel(wheelAcc);
    wheelAcc = 0;
    wheelAt = now;
  }
}, { passive: true });

// 拖着走的时候身子跟着晃
api.onTilt(vx => {
  if (!dragging) return;
  const deg = Math.max(-16, Math.min(16, vx / 90));
  tilt.style.transform = `rotate(${deg}deg)`;
});
api.onDragging(d => {
  if (!d) tilt.style.transform = '';
});

// 提示音：直接合成，不带音频文件
let ac = null;
function tone(freq, start, dur, type, vol) {
  const t0 = ac.currentTime + start;
  const o = ac.createOscillator();
  const g = ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(ac.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.05);
}
api.onSound(kind => {
  try {
    ac = ac || new AudioContext();
    if (ac.state === 'suspended') ac.resume();
    if (kind === 'done') {
      tone(1046.5, 0, 0.22, 'sine', 0.16);
      tone(1568, 0.12, 0.4, 'sine', 0.16);
    } else {
      tone(880, 0, 0.16, 'triangle', 0.12);
      tone(880, 0.22, 0.16, 'triangle', 0.12);
    }
  } catch {}
});
