'use strict';
// Claude 娘桌宠 · 主进程
// 三个透明窗口：本体（可拖拽、甩出去会弹）、气泡（只显示，不挡鼠标）、身边的状态签（Claude 正在干什么、走到哪一步）。
// 本机端口收 Claude Code 钩子发来的事件，翻译成动作、气泡、状态签和提示音。
// 跟着 Claude 开关：Claude 开了她自己出来，Claude 都关了她下班（规则在 lib/life.cjs）；没活干时自己玩。
const { app, BrowserWindow, ipcMain, screen, Tray, Menu, nativeImage, powerMonitor, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { startServer } = require('./lib/server.cjs');
const { SessionTracker } = require('./lib/events.cjs');
const { step, throwVelocity, turn } = require('./lib/physics.cjs');
const { createStore, REMIND_CHOICES } = require('./lib/settings.cjs');
const { runDemo } = require('./lib/demo.cjs');
const { DOZE_AFTER_MS, shouldDoze, wakeBody } = require('./lib/doze.cjs');
const { QUIT_GRACE_MS, shouldQuit, launchScript } = require('./lib/life.cjs');
const lines = require('./lib/lines.cjs');

const PORT = Number(process.env.NIANG_PET_PORT) || 18631;
const DEBUG = process.env.NIANG_DEBUG === '1';
const IS_MAC = process.platform === 'darwin';
// 闲多久坐下打盹，默认 5 分钟；调试时可以用环境变量改短
const DOZE_MS = Number(process.env.NIANG_DOZE_AFTER_MS) || DOZE_AFTER_MS;
// Claude 都关了以后等多久下班，默认 15 秒；调试时可以改短
const QUIT_GRACE = Number(process.env.NIANG_QUIT_GRACE_MS) || QUIT_GRACE_MS;
// 闲着时每隔 14 到 38 秒随机做个小动作
const PLAY_MIN_MS = 14000;
const PLAY_MAX_MS = 38000;

// 本体素材 349x489；缩放 1 时人高 200 像素。四周留白给蹦跳和摇晃用。
const BODY_W = 349;
const BODY_H = 489;
const BASE_H = 200;
const PAD_X = 16;
const PAD_TOP = 36;
const DONE_HOLD_MS = 6000;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (a, b) => a + Math.random() * (b - a);

// 调试用：NIANG_TRACE=<文件> 时把启动的几个关键点记下来（查启动卡住用）
const trace = msg => { if (process.env.NIANG_TRACE) try { fs.appendFileSync(process.env.NIANG_TRACE, `${new Date().toISOString()} pid=${process.pid} ${msg}\n`); } catch {} };
trace('main.cjs 开始');

// 调试用：换一个用户数据目录（设置、单实例锁、launch.sh 都跟着换），和正在用的那只互不影响
if (process.env.NIANG_USER_DATA) app.setPath('userData', process.env.NIANG_USER_DATA);

// 保险：10 秒还没 ready 就退出，交给插件、客户端哨兵再叫一次（用 open 拉起时撞上正在退出的旧进程会卡在这里）
let readyFired = false;
app.once('ready', () => { readyFired = true; });
setTimeout(() => {
  if (readyFired) return;
  trace('10 秒还没 ready，退出');
  app.exit(1);
}, 10000);

const gotLock = app.requestSingleInstanceLock();
trace(`单实例锁：${gotLock}`);
if (!gotLock) {
  app.exit(0); // 已经有一只了：马上走（还没 ready 时 quit 可能退不干净）
} else {
  boot();
}

function boot() {
  let petWin = null;
  let bubbleWin = null;
  let tray = null;
  let store = null;
  let server = null;
  let serverOk = false;
  let lastHookAt = 0;

  let pos = { x: 0, y: 0, vx: 0, vy: 0 }; // 本体窗口左上角
  let mode = 'rest';                     // rest | drag | air
  let dragOffset = { x: 0, y: 0 };
  let dragSamples = [];
  let loopTimer = null;

  let body = 'idle';                     // idle | working | done | doze
  let doneTimer = null;
  let doneAt = 0;
  let lastActiveAt = Date.now();         // 上一次有动静（钩子、点她拖她、命令行、休息提醒），打盹从这里算
  let held = false;                      // 被拎着或在空中（本体显示悬空那张）
  const face = { dir: 1, far: 0, fresh: true }; // 悬空时朝哪边（1 右、-1 左），规则见 lib/physics.cjs 的 turn
  let playTimer = null;                  // 闲着时的下一个小动作
  let trick = null;                      // 正在演的小动作 { name, until }
  let walk = null;                       // 正在溜达

  const bubble = { w: 0, h: 0, ttl: 7000, visible: false, hideTimer: null, last: '' };
  let pendingBubble = null;              // 窗口还没出场时要说的话（被新会话叫起来那一刻的招呼），出场后补上
  let statusWin = null;
  const status = { w: 0, h: 0, visible: false, key: '', data: null };
  const anchors = new Map();             // Claude 客户端的开关哨兵（bin/anchor.cjs）：pid → 哪个端
  let everSeen = false;                  // 这次开起来以后见过 Claude 没有，没见过就不自己下班
  let emptySince = 0;                    // Claude 一个都不剩，从什么时候开始算
  let quitTimer = null;
  let quitting = false;
  const bootAt = Date.now();
  const tracker = new SessionTracker();
  let activeMinutes = 0;
  let demoRunning = false;

  const webPreferences = {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    backgroundThrottling: false,
    autoplayPolicy: 'no-user-gesture-required'
  };

  function log(msg) {
    if (DEBUG) console.log('[niang]', msg);
  }

  function size() {
    const h = Math.round(BASE_H * store.get().scale);
    const w = Math.round(h * BODY_W / BODY_H);
    return { w: w + PAD_X * 2, h: h + PAD_TOP };
  }

  function displayAt(x, y) {
    return screen.getDisplayNearestPoint({ x: Math.round(x), y: Math.round(y) });
  }

  function bounds() {
    const { w, h } = size();
    const d = displayAt(pos.x + w / 2, pos.y + h / 2);
    const wa = d.workArea;
    return { left: wa.x, right: wa.x + wa.width - w, top: wa.y, floor: wa.y + wa.height - h, display: d };
  }

  function sendPet(ch, m) {
    if (petWin && !petWin.isDestroyed()) petWin.webContents.send(ch, m);
  }

  function applyPos() {
    if (!petWin || petWin.isDestroyed()) return;
    const { w, h } = size();
    petWin.setBounds({ x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: h });
    if (bubble.visible) placeBubble(false);
    if (status.visible) placeStatus();
  }

  // ---------- 物理 ----------
  function startLoop() {
    if (loopTimer) return;
    let last = Date.now();
    loopTimer = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (mode !== 'air') return stopLoop();
      const b = bounds();
      const r = step(pos, b, dt);
      pos = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      applyPos();
      track(); // 甩出去撞墙弹回来，跟着转身
      if (r.events.includes('bounce') || r.events.includes('land')) sendPet('pet:anim', 'squash');
      if (r.settled) {
        mode = 'rest';
        stopLoop();
        savePos(b);
        setHeld(false);
      }
    }, 16);
  }

  function stopLoop() {
    clearInterval(loopTimer);
    loopTimer = null;
  }

  function fall() {
    if (mode === 'drag') return;
    if (pos.y < bounds().floor - 6) setHeld(true); // 真悬在半空才换成悬空那张，原地缩放不算
    mode = 'air';
    startLoop();
  }

  function savePos(b) {
    store.set({ x: Math.round(pos.x), y: Math.round(pos.y), displayId: (b || bounds()).display.id });
  }

  // 固定模式：原地不动，只把露出屏幕的部分推回来
  function pinInPlace() {
    stopLoop();
    mode = 'rest';
    const b = bounds();
    pos = { x: clamp(pos.x, b.left, b.right), y: clamp(pos.y, b.top, b.floor), vx: 0, vy: 0 };
    applyPos();
    savePos(b);
  }

  // 位置可能变了以后（缩放、换显示器）：固定模式原地待着，否则掉到底
  function settle() {
    if (mode === 'drag') return;
    if (store.get().pinned) pinInPlace();
    else fall();
  }

  // 松手：固定模式停在原地，否则带着甩出去的速度飞
  function release(vx, vy) {
    if (store.get().pinned) {
      pinInPlace();
      setHeld(false);
      sendPet('pet:anim', 'squash');
      return;
    }
    pos.vx = vx;
    pos.vy = vy;
    mode = 'air';
    startLoop(); // 还在空中，落地停稳时才放下
  }

  function setPinned(v) {
    store.set({ pinned: !!v });
    if (!v) fall();
    refreshTray();
  }

  function setScale(s) {
    const old = size();
    store.set({ scale: s });
    const now = size();
    pos.x += (old.w - now.w) / 2;
    pos.y += old.h - now.h;
    applyPos();
    settle();
    refreshTray();
  }

  // ---------- 状态与反应 ----------
  // intro：换过去之前先播的一串帧，比如被点醒先伸懒腰
  function setBody(next, intro) {
    if (body === next) return;
    body = next;
    if (next !== 'idle') stopWalk(true);
    sendPet('pet:body', intro ? { state: next, intro } : next);
    if (next === 'idle') schedulePlay();
  }

  // 被拎起来、在空中（true），落地（false）
  function setHeld(v) {
    if (held === !!v) return;
    held = !!v;
    if (held) { // 每次拎起来重新定朝向：先按上次的朝向，横着一挪就按挪的方向转
      face.far = pos.x;
      face.fresh = true;
    }
    sendPet('pet:held', held);
  }

  // 悬空时按横着挪的方向转身：往左拖、往左飞就朝左（页面把悬空图镜像），往右就朝右
  function track() {
    if (!held) return;
    const was = face.dir;
    if (turn(face, pos.x) !== was) sendPet('pet:face', face.dir);
  }

  function apply(r) {
    if (!r) return;
    lastActiveAt = Date.now();
    // 有话要说、有动作要做（点她、Claude 那边来了消息、休息提醒）：正在演的小动作先停下，眯着的先醒。
    // 要换状态的不用管，换状态本身就会打断。
    if (!r.body && (r.anim || r.bubble) && (walk || tricking())) interruptTrick();
    // 打盹优先级最低：先叫醒她，醒来直接是反应要的状态，没带状态就站起来
    const woke = wakeBody(body, r);
    if (woke) setBody(woke);
    if (r.body === 'done') {
      setBody('done');
      doneAt = Date.now();
      clearTimeout(doneTimer);
      doneTimer = setTimeout(() => {
        doneTimer = null;
        setBody(tracker.anyWorking() ? 'working' : 'idle');
        pushStatus();
      }, DONE_HOLD_MS);
    } else if (r.body) {
      // 欢呼至少保持 2.5 秒，免得刚举起书就被下一条事件打断
      const cheered = Date.now() - doneAt;
      if (doneTimer && cheered < 2500) {
        // 欢呼满 2.5 秒就按当前是否在干活切回去，不用等满 6 秒
        clearTimeout(doneTimer);
        doneTimer = setTimeout(() => {
          doneTimer = null;
          setBody(tracker.anyWorking() ? 'working' : 'idle');
          pushStatus();
        }, 2500 - cheered);
      } else {
        clearTimeout(doneTimer);
        doneTimer = null;
        setBody(r.body);
      }
    }
    if (r.anim) sendPet('pet:anim', r.anim);
    if (r.sound && store.get().sound) sendPet('pet:sound', r.sound);
    if (r.bubble) showBubble(r.bubble);
  }

  function sayRandom() {
    const l = lines.pick(lines.CLICK);
    if (body === 'doze') setBody('idle', [['stretch', 1000]]); // 被点醒：先伸个懒腰
    apply({ anim: 'hop', bubble: { pose: l.pose, text: l.text, sub: '', ttl: 5000 } });
  }

  // 闲够了就坐下打盹（主循环每 5 秒看一次）；坐下的过渡帧在本体页面里播
  const tricking = () => !!(trick && Date.now() < trick.until);

  function maybeDoze() {
    if (walk || tricking()) return; // 正在演小动作，演完再说
    const quietMs = Date.now() - lastActiveAt;
    if (shouldDoze({ body, holding: !!doneTimer, mode, working: tracker.anyWorking(), quietMs, afterMs: DOZE_MS })) setBody('doze');
  }

  // 命令行 react doze：不等 5 分钟，现在就坐下
  function dozeNow() {
    clearTimeout(doneTimer);
    doneTimer = null;
    setBody('doze');
  }

  // 拖她：醒过来站着被拎起
  function wakeByHand() {
    lastActiveAt = Date.now();
    if (body === 'doze') setBody('idle');
  }

  // ---------- 没活干的时候自己玩 ----------
  // 闲着（待机、没在欢呼、没被拎着、没有会话在干活）时，每隔 14 到 38 秒随机挑一个小动作。
  // 这些动作不算「有动静」，5 分钟没人理照样坐下打盹。
  const TRICKS = [['stretch', 3], ['read', 3], ['hop', 2], ['nap', 2], ['walk', 3], ['wiggle', 1], ['cheer', 1], ['say', 1]];

  function schedulePlay() {
    clearTimeout(playTimer);
    playTimer = setTimeout(() => {
      playTimer = null;
      if (body !== 'idle') return; // 不闲：等回到待机时 setBody 会重新排
      if (canPlay()) doTrick(pickTrick());
      schedulePlay();
    }, rand(PLAY_MIN_MS, PLAY_MAX_MS));
  }

  function canPlay() {
    return store.get().playful && body === 'idle' && !doneTimer && mode === 'rest' && !held && !walk && !quitTimer
      && !tricking() && petWin && petWin.isVisible() && !tracker.anyWorking();
  }

  function pickTrick() {
    const pool = TRICKS.filter(([n]) => n !== 'walk' || !store.get().pinned); // 固定了位置就不溜达
    let r = Math.random() * pool.reduce((t, [, w]) => t + w, 0);
    for (const [n, w] of pool) if ((r -= w) < 0) return n;
    return pool[0][0];
  }

  function act(name, seq) {
    trick = { name, until: Date.now() + seq.reduce((t, [, ms]) => t + ms, 0) };
    sendPet('pet:act', { seq });
  }

  // 你点她、跟她说话的时候：正在演的小动作停下；眯着的先伸个懒腰醒过来
  function interruptTrick() {
    stopWalk(true);
    if (!tricking()) return;
    if (trick.name === 'nap') act('stretch', [['stretch', 1000]]);
    else {
      trick = null;
      sendPet('pet:act', { seq: [] });
    }
  }

  function doTrick(name) {
    switch (name) {
      case 'stretch': return act(name, [['stretch', 1600]]);                             // 伸懒腰
      case 'read': return act(name, [['working', Math.round(rand(4000, 8000))]]);        // 随手翻翻书
      case 'nap': return act(name, [['sitdown1', 100], ['sitdown2', 110], ['doze', Math.round(rand(5000, 9000))], ['sitdown2', 110], ['sitdown1', 100]]); // 坐下眯一会儿
      case 'cheer': act(name, [['done', 1500]]); return sendPet('pet:anim', 'jump');   // 自己举书乐一下
      case 'hop': return sendPet('pet:anim', 'hop');
      case 'wiggle': return sendPet('pet:anim', 'shake');
      case 'walk': return startWalk();                                                   // 沿着屏幕底溜达几步
      case 'say': {
        const l = lines.pick(lines.CLICK);
        sendPet('pet:anim', 'hop');
        return showBubble({ pose: l.pose, text: l.text, sub: '', ttl: 4500 });
      }
      default: return null;
    }
  }

  function startWalk() {
    const b = bounds();
    const stride = Math.max(14, Math.round(size().w * 0.18));
    let dir = Math.random() < 0.5 ? -1 : 1;
    if (pos.x - b.left < stride * 3) dir = 1;
    if (b.right - pos.x < stride * 3) dir = -1;
    let hops = 3 + Math.floor(Math.random() * 3);
    walk = { iv: null, timer: null };
    const one = () => {
      if (!walk) return;
      if (hops-- <= 0 || body !== 'idle' || mode !== 'rest' || held) return stopWalk(true);
      const from = pos.x;
      const to = clamp(from + dir * stride, b.left, b.right);
      if (to === from) return stopWalk(true);
      sendPet('pet:anim', 'hop'); // 蹦一下挪一步
      const t0 = Date.now();
      walk.iv = setInterval(() => {
        if (!walk) return;
        const k = Math.min(1, (Date.now() - t0) / 420);
        pos.x = from + (to - from) * k;
        applyPos();
        if (k >= 1) {
          clearInterval(walk.iv);
          walk.iv = null;
          walk.timer = setTimeout(one, 160);
        }
      }, 16);
    };
    one();
  }

  function stopWalk(save) {
    if (!walk) return;
    clearInterval(walk.iv);
    clearTimeout(walk.timer);
    walk = null;
    if (save) savePos(bounds());
  }

  // ---------- 跟着 Claude 开关 ----------
  const launchFile = () => path.join(app.getPath('userData'), 'launch.sh');

  // 给插件和客户端哨兵用的启动脚本：Claude 开新会话、客户端启动时，桌宠没开着就用它叫起来
  function writeLaunch() {
    if (!IS_MAC) return;
    try {
      const appBundle = path.resolve(process.execPath, '../../..'); // …/Electron.app
      fs.writeFileSync(launchFile(), launchScript({ appBundle, appDir: app.getAppPath(), port: PORT }), { mode: 0o755 });
      if (DEBUG && process.env.NIANG_USER_DATA) { // 调试实例另写一份带调试环境的，测试用
        const extraEnv = { NIANG_DEBUG: '1', NIANG_USER_DATA: process.env.NIANG_USER_DATA };
        if (process.env.NIANG_TRACE) extraEnv.NIANG_TRACE = process.env.NIANG_TRACE;
        fs.writeFileSync(launchFile(), launchScript({ appBundle, appDir: app.getAppPath(), port: PORT, extraEnv }), { mode: 0o755 });
      }
    } catch (e) {
      log('写 launch.sh 失败：' + e.message);
    }
  }

  function setFollow(v) {
    store.set({ followClaude: !!v });
    if (v) writeLaunch();
    else try { fs.unlinkSync(launchFile()); } catch {}
    emptySince = 0;
    refreshTray();
  }

  function alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === 'EPERM';
    }
  }

  // 见到了 Claude：记下来；正在说再见的话就不走了
  function seen() {
    if (!tracker.liveCount() && !anchors.size) return;
    everSeen = true;
    emptySince = 0;
    if (quitTimer) {
      clearTimeout(quitTimer);
      quitTimer = null;
    }
  }

  // 每 5 秒看一眼：关掉的 Claude 从列表里去掉；一个都不剩、等满 15 秒就下班
  function checkLife() {
    if (tracker.prune(alive)) {
      if (body === 'working' && !tracker.anyWorking()) setBody('idle');
      pushStatus();
      refreshTray();
    }
    for (const pid of [...anchors.keys()]) if (!alive(pid)) anchors.delete(pid);
    const live = tracker.liveCount() + anchors.size;
    if (live) return seen();
    if (!emptySince) emptySince = Date.now();
    if (!quitTimer && shouldQuit({ follow: store.get().followClaude, everSeen, live, emptyMs: Date.now() - emptySince, graceMs: QUIT_GRACE })) goodbye();
  }

  function goodbye() {
    stopWalk(true);
    apply({ anim: 'hop', bubble: { pose: '01', text: 'Claude 都关了，我也下班啦', sub: '', ttl: 3000 } });
    quitTimer = setTimeout(() => app.quit(), 2200);
  }

  // ---------- 身边的状态签 ----------
  function createStatus() {
    statusWin = new BrowserWindow({
      width: 240, height: 80, transparent: true, frame: false, resizable: false, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, focusable: false, show: false,
      backgroundColor: '#00000000',
      ...(IS_MAC ? { type: 'panel' } : {}),
      webPreferences
    });
    statusWin.setIgnoreMouseEvents(true);
    statusWin.setAlwaysOnTop(true, 'floating', 1);
    statusWin.loadFile(path.join(__dirname, 'status.html'));
  }

  // 内容有变化才发；没东西可显示（没在干活、也不是刚干完）就收起来
  function pushStatus() {
    if (!statusWin || statusWin.isDestroyed()) return;
    const st = petWin && petWin.isVisible() ? tracker.status() : null;
    const key = st ? JSON.stringify(st) : '';
    if (key === status.key) return;
    status.key = key;
    status.data = st;
    if (st) {
      statusWin.webContents.send('status:show', st);
      return; // 页面量好尺寸回 status:size，再定位、显示
    }
    statusWin.webContents.send('status:hide');
    status.w = 0;
    if (status.visible) {
      statusWin.hide();
      status.visible = false;
    }
  }

  // 挂在她身边：她在屏幕左半边就挂右边，反之挂左边，高度在腰上
  function placeStatus() {
    if (!statusWin || statusWin.isDestroyed() || !status.w || !status.data) return;
    const { w: pw, h: ph } = size();
    const bw = pw - PAD_X * 2;
    const bh = ph - PAD_TOP;
    const wa = bounds().display.workArea;
    const right = pos.x + pw / 2 < wa.x + wa.width / 2;
    let x = right ? pos.x + PAD_X + bw * 0.88 : pos.x + PAD_X + bw * 0.04 - status.w;
    let y = pos.y + PAD_TOP + bh * 0.6 - status.h / 2;
    x = Math.round(clamp(x, wa.x + 2, wa.x + wa.width - status.w - 2));
    y = Math.round(clamp(y, wa.y + 2, wa.y + wa.height - status.h - 2));
    statusWin.setBounds({ x, y, width: status.w, height: status.h });
    if (!status.visible) {
      statusWin.showInactive();
      status.visible = true;
    }
  }

  // ---------- 气泡 ----------
  function showBubble(b) {
    if (!bubbleWin || bubbleWin.isDestroyed() || !petWin) return;
    if (!petWin.isVisible()) {
      if (store && !store.get().hidden) pendingBubble = b; // 还没出场：先记着；你藏起她的时候照旧不说
      return;
    }
    clearTimeout(bubble.hideTimer);
    bubble.ttl = b.ttl || 7000;
    bubble.last = b.text || ''; // 调试状态里看最后说了什么
    bubbleWin.webContents.send('bubble:show', { pose: lines.isPose(b.pose) ? b.pose : '01', text: b.text || '', sub: b.sub || '' });
    // 气泡页面量好尺寸后回 bubble:size，再定位、显示
  }

  function placeBubble(reveal) {
    if (!bubbleWin || bubbleWin.isDestroyed() || !bubble.w) return;
    const { w: pw, h: ph } = size();
    const wa = bounds().display.workArea;
    const bw = bubble.w;
    const bh = bubble.h;
    let side = 'above';
    let y = Math.round(pos.y + PAD_TOP - bh + 10);
    if (y < wa.y) {
      side = 'below';
      y = Math.round(pos.y + ph - 6);
    }
    const x = clamp(Math.round(pos.x + pw / 2 - bw / 2), wa.x + 4, wa.x + wa.width - bw - 4);
    const tailX = clamp(Math.round(pos.x + pw / 2 - x), 26, bw - 26);
    bubbleWin.setBounds({ x, y, width: bw, height: bh });
    if (reveal || side !== bubble.side || tailX !== bubble.tailX) {
      bubble.side = side;
      bubble.tailX = tailX;
      bubbleWin.webContents.send('bubble:place', { side, tailX, reveal: !!reveal });
    }
    if (reveal) {
      if (!bubble.visible) bubbleWin.showInactive();
      bubble.visible = true;
      clearTimeout(bubble.hideTimer);
      bubble.hideTimer = setTimeout(() => bubbleWin.webContents.send('bubble:hide'), bubble.ttl);
    }
  }

  // ---------- 窗口 ----------
  function createPet() {
    const st = store.get();
    const { w, h } = size();
    // 固定模式且记过位置：回到上次放的地方；否则从上面掉下来出场
    const restore = st.pinned && st.x != null && st.y != null;
    if (restore) {
      const wa = displayAt(st.x + w / 2, st.y + h / 2).workArea;
      pos = { x: clamp(st.x, wa.x, wa.x + wa.width - w), y: clamp(st.y, wa.y, wa.y + wa.height - h), vx: 0, vy: 0 };
    } else {
      const disp = screen.getAllDisplays().find(d => d.id === st.displayId) || screen.getPrimaryDisplay();
      const wa = disp.workArea;
      const x = st.x == null ? wa.x + wa.width - w - 60 : clamp(st.x, wa.x, wa.x + wa.width - w);
      pos = { x, y: Math.max(wa.y, wa.y + wa.height - h - 260), vx: 0, vy: 0 };
    }

    petWin = new BrowserWindow({
      x: Math.round(pos.x), y: Math.round(pos.y), width: w, height: h,
      transparent: true, frame: false, resizable: false, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
      minimizable: false, maximizable: false, show: false, acceptFirstMouse: true,
      backgroundColor: '#00000000',
      ...(IS_MAC ? { type: 'panel' } : { focusable: false }),
      webPreferences
    });
    petWin.setAlwaysOnTop(true, 'floating');
    petWin.setIgnoreMouseEvents(true, { forward: true });
    petWin.loadFile(path.join(__dirname, 'pet.html'));
    petWin.once('ready-to-show', () => {
      if (!store.get().hidden) petWin.showInactive();
      if (restore) pinInPlace(); else fall();
      setTimeout(() => {
        // 被 Claude 新会话叫起来的：补上那边的招呼（带着是哪个端、哪个项目），不再另说「掐咯～」
        if (pendingBubble) {
          const b = pendingBubble;
          pendingBubble = null;
          sendPet('pet:anim', 'hop');
          return showBubble(b);
        }
        if (bubble.last) return; // 已经说过话了
        apply({ anim: 'hop', bubble: { pose: '01', text: '掐咯～', sub: serverOk ? '我在这儿等 Claude 的消息' : '', ttl: 6000 } });
      }, 1200);
    });
  }

  function createBubble() {
    bubbleWin = new BrowserWindow({
      width: 320, height: 200, transparent: true, frame: false, resizable: false, hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, focusable: false, show: false,
      backgroundColor: '#00000000',
      ...(IS_MAC ? { type: 'panel' } : {}),
      webPreferences
    });
    bubbleWin.setIgnoreMouseEvents(true);
    bubbleWin.setAlwaysOnTop(true, 'floating', 1);
    bubbleWin.loadFile(path.join(__dirname, 'bubble.html'));
  }

  function toggleVisible() {
    if (petWin.isVisible()) {
      petWin.hide();
      bubbleWin.hide();
      bubble.visible = false;
      store.set({ hidden: true });
    } else {
      petWin.showInactive();
      store.set({ hidden: false });
      settle();
    }
    pushStatus();
    refreshTray();
  }

  function resetPosition() {
    const { w, h } = size();
    const wa = screen.getPrimaryDisplay().workArea;
    pos = { x: wa.x + wa.width - w - 60, y: Math.max(wa.y, wa.y + wa.height - h - 260), vx: 0, vy: 0 };
    if (!petWin.isVisible()) {
      petWin.showInactive();
      store.set({ hidden: false });
    }
    applyPos();
    fall();
    refreshTray();
  }

  // ---------- 托盘 ----------
  let trayTimer = null;
  function refreshTray() {
    if (trayTimer) return;
    trayTimer = setTimeout(() => {
      trayTimer = null;
      if (tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu());
    }, 300);
  }

  function buildMenu() {
    const st = store.get();
    const sum = tracker.summary();
    const clients = tracker.clients().map(c => `${c.client} ${c.sessions}`);
    if (anchors.size && !clients.some(c => c.startsWith('客户端'))) clients.push('客户端');
    const link = !serverOk
      ? `联动端口 ${PORT} 没开起来`
      : clients.length
        ? `已连上：${clients.join(' · ')}${sum.working ? `，${sum.working} 个在干活` : ''}`
        : '还没有 Claude 连上来';
    const now = tracker.status();
    const doing = now && now.kind !== 'done' && now.kind !== 'error'
      ? `正在${now.client ? `（${now.client}）` : ''}：${now.text}` : null;
    return Menu.buildFromTemplate([
      { label: link, enabled: false },
      ...(doing ? [{ label: doing, enabled: false }] : []),
      { type: 'separator' },
      { label: '让她说句话', click: sayRandom },
      { label: '演示一遍联动', enabled: !demoRunning, click: startDemo },
      {
        label: '大小',
        submenu: [['小', 0.75], ['中', 1], ['大', 1.3], ['特大', 1.7]].map(([label, v]) => ({
          label, type: 'radio', checked: Math.abs(st.scale - v) < 0.05, click: () => setScale(v)
        }))
      },
      {
        label: '休息提醒',
        submenu: REMIND_CHOICES.map(m => ({
          label: m ? `每 ${m} 分钟` : '关闭', type: 'radio', checked: st.remindMinutes === m,
          click: () => { store.set({ remindMinutes: m }); activeMinutes = 0; refreshTray(); }
        }))
      },
      { label: '跟着 Claude 开关', type: 'checkbox', checked: st.followClaude, click: mi => setFollow(mi.checked) },
      { label: '没事时自己玩', type: 'checkbox', checked: st.playful, click: mi => { store.set({ playful: mi.checked }); refreshTray(); } },
      { label: '固定在松手的位置', type: 'checkbox', checked: st.pinned, click: mi => setPinned(mi.checked) },
      { label: '提示音', type: 'checkbox', checked: st.sound, click: mi => store.set({ sound: mi.checked }) },
      { label: petWin && petWin.isVisible() ? '藏起来' : '叫她出来', click: toggleVisible },
      { label: '回到屏幕右下角', click: resetPosition },
      { type: 'separator' },
      { label: '使用说明', click: () => shell.openPath(path.join(__dirname, 'README.md')) },
      { label: '退出', click: () => app.quit() }
    ]);
  }

  function createTray() {
    const icon = nativeImage.createFromPath(path.join(__dirname, 'assets/icon/tray.png'));
    tray = new Tray(icon);
    tray.setToolTip('Claude 娘');
    tray.setContextMenu(buildMenu());
  }

  // ---------- 联动 ----------
  async function onHook(ev, meta) {
    lastHookAt = Date.now();
    lastActiveAt = lastHookAt;
    apply(tracker.handle(ev, lastHookAt, meta || {}));
    seen();
    pushStatus();
    refreshTray();
  }

  async function onCommand(c) {
    if (c.cmd === 'status') {
      return {
        app: 'Claude娘桌宠', version: app.getVersion(), port: PORT, body, sessions: tracker.summary(), lastHookAt,
        clients: tracker.clients(), anchors: anchors.size, now: tracker.status()
      };
    }
    if (c.cmd === 'anchor') {
      const pid = Number(c.pid);
      if (!Number.isInteger(pid) || pid <= 1) throw new Error('need pid');
      anchors.set(pid, String(c.client || '客户端').slice(0, 20));
      seen();
      refreshTray();
      return {};
    }
    if (c.cmd === 'say') {
      const text = String(c.text || '').slice(0, 60) || '掐咯～';
      apply({ anim: 'hop', bubble: { pose: lines.isPose(c.pose) ? String(c.pose) : '01', text, sub: String(c.sub || '').slice(0, 60), ttl: 7000 } });
      return {};
    }
    if (c.cmd === 'react') {
      const k = String(c.kind || '');
      if (k === 'done') apply({ body: 'done', anim: 'jump', sound: 'done', bubble: { pose: '01', text: '好啦，到你了', ttl: 6000 } });
      else if (k === 'help') apply({ anim: 'shake', sound: 'ping', bubble: { pose: '09', text: '允许我执行吗？', ttl: 8000 } });
      else if (k === 'working' || k === 'idle') apply({ body: k });
      else if (k === 'doze') dozeNow();
      else throw new Error('kind 只能是 done / help / working / idle / doze');
      return {};
    }
    throw new Error('unknown command');
  }

  function startDemo() {
    if (demoRunning) return;
    demoRunning = true;
    refreshTray();
    runDemo(async ev => onHook(ev)).finally(() => { demoRunning = false; refreshTray(); });
  }

  // 调试接口：只有设了 NIANG_DEBUG=1 才开，用来截图和测物理
  async function onDebug(p, q) {
    if (p === '/debug/state') {
      const b = bounds();
      return {
        pos, mode, body, held, face, walk: !!walk, trick, bubble: { visible: bubble.visible, last: bubble.last, bounds: bubbleWin.getBounds() }, pet: petWin.getBounds(), floor: b.floor, right: b.right,
        status: { visible: status.visible, data: status.data, bounds: statusWin.getBounds() }, anchors: [...anchors.keys()], everSeen, emptySince,
        sessions: [...tracker.sessions.values()].map(s => ({ id: s.id, pid: s.pid, client: s.client, working: s.working, demo: s.demo }))
      };
    }
    if (p === '/debug/capture') {
      const dir = q.get('dir');
      if (!dir) throw new Error('need dir');
      const delay = Math.min(5000, Number(q.get('delay') || 0));
      if (delay) await new Promise(r => setTimeout(r, delay));
      const a = await petWin.webContents.capturePage();
      fs.writeFileSync(path.join(dir, 'pet.png'), a.toPNG());
      if (bubble.visible) {
        const b = await bubbleWin.webContents.capturePage();
        fs.writeFileSync(path.join(dir, 'bubble.png'), b.toPNG());
      }
      if (status.visible) {
        const c = await statusWin.webContents.capturePage();
        fs.writeFileSync(path.join(dir, 'status.png'), c.toPNG());
      }
      return { saved: true, bubble: bubble.visible, status: status.visible, layout: { pet: petWin.getBounds(), bubble: bubble.visible ? bubbleWin.getBounds() : null, status: status.visible ? statusWin.getBounds() : null } };
    }
    if (p === '/debug/throw') {
      if (q.get('x')) pos.x = Number(q.get('x'));
      if (q.get('y')) pos.y = Number(q.get('y'));
      pos.vx = Number(q.get('vx') || 0);
      pos.vy = Number(q.get('vy') || 0);
      mode = 'air';
      startLoop();
      return {};
    }
    if (p === '/debug/drag') { // 模拟一次拖到 (x, y) 后带速度松手
      pos.x = Number(q.get('x') || pos.x);
      pos.y = Number(q.get('y') || pos.y);
      applyPos();
      release(Number(q.get('vx') || 0), Number(q.get('vy') || 0));
      return {};
    }
    if (p === '/debug/pinned') {
      setPinned(q.get('v') !== '0');
      return { pinned: store.get().pinned };
    }
    if (p === '/debug/burst') { // 连续截图 ms 毫秒，查换帧时有没有闪、鞋底有没有跳
      const dir = q.get('dir');
      if (!dir) throw new Error('need dir');
      const ms = Math.min(8000, Number(q.get('ms') || 600));
      const t0 = Date.now();
      const shots = [];
      while (Date.now() - t0 < ms) {
        const t = Date.now() - t0;
        const state = body;
        const a = await petWin.webContents.capturePage();
        shots.push({ t, body: state, png: a.toPNG() });
      }
      shots.forEach((s, i) => fs.writeFileSync(path.join(dir, `burst_${String(i).padStart(3, '0')}_${s.t}ms_${s.body}.png`), s.png));
      return { t0, shots: shots.map(s => ({ t: s.t, body: s.body })) };
    }
    if (p === '/debug/renderer') { // 看本体页面里的状态：显示哪帧、拎着没有、朝哪边、预载好了没有；带 x、y 顺便查那一点算不算点在她身上
      const hx = Number(q.get('x'));
      const hy = Number(q.get('y'));
      const probe = q.has('x') && Number.isFinite(hx) && Number.isFinite(hy) ? `opaqueAt(${hx}, ${hy})` : 'null';
      return await petWin.webContents.executeJavaScript(`(async () => ({
        state, shown, held, playId, frames: Object.keys(hit), facing, flip: img.classList.contains('flip'), hitAt: ${probe},
        ready: await Promise.race([ready.then(() => 'done'), new Promise(r => setTimeout(() => r('pending'), 300))])
      }))()`);
    }
    if (p === '/debug/trick') { // 马上演一个小动作
      doTrick(String(q.get('name') || ''));
      return { trick };
    }
    if (p === '/debug/life') { // 马上看一眼 Claude 还在不在
      checkLife();
      return { everSeen, emptySince, anchors: [...anchors.keys()], live: tracker.liveCount(), quitting: !!quitTimer };
    }
    if (p === '/debug/quit') {
      setTimeout(() => app.quit(), 50);
      return {};
    }
    if (p === '/debug/mouse') { // 往本体页面发真实的鼠标事件（窗口内坐标），走页面里的命中检测、点击和拖拽
      const x = Math.round(Number(q.get('x')));
      const y = Math.round(Number(q.get('y')));
      const type = q.get('type') || 'click';
      const b = petWin.getBounds();
      const ev = (t, dx = 0) => petWin.webContents.sendInputEvent({ type: t, x: x + dx, y, globalX: b.x + x + dx, globalY: b.y + y, button: 'left', clickCount: 1 });
      if (type === 'click') { ev('mouseDown'); ev('mouseUp'); }
      else if (type === 'down') ev('mouseDown');
      else if (type === 'move') ev('mouseMove', Number(q.get('dx') || 0));
      else if (type === 'up') ev('mouseUp', Number(q.get('dx') || 0));
      return {};
    }
    throw new Error('unknown debug path');
  }

  // ---------- 本体窗口发来的鼠标事件 ----------
  const fromPet = e => petWin && e.sender === petWin.webContents;

  ipcMain.on('pet:ignore', (e, v) => { if (fromPet(e)) petWin.setIgnoreMouseEvents(!!v, { forward: true }); });
  ipcMain.on('pet:click', e => { if (fromPet(e)) sayRandom(); });
  ipcMain.on('pet:wheel', (e, dy) => {
    if (!fromPet(e)) return;
    lastActiveAt = Date.now(); // 调大小不叫醒她，只重新计时
    setScale(store.get().scale * (dy > 0 ? 0.93 : 1.07));
  });
  ipcMain.on('pet:drag-start', (e, m) => {
    if (!fromPet(e)) return;
    stopWalk(false);
    setHeld(true); // 先换成悬空那张，再叫醒，免得闪一下站姿
    wakeByHand();
    mode = 'drag';
    stopLoop();
    dragOffset = { x: m.ox, y: m.oy };
    dragSamples = [{ t: Date.now(), x: m.sx, y: m.sy }];
    sendPet('pet:dragging', true);
  });
  ipcMain.on('pet:drag-move', (e, m) => {
    if (!fromPet(e) || mode !== 'drag') return;
    const now = Date.now();
    pos.x = m.sx - dragOffset.x;
    pos.y = m.sy - dragOffset.y;
    dragSamples.push({ t: now, x: m.sx, y: m.sy });
    if (dragSamples.length > 40) dragSamples.shift();
    applyPos();
    track();
    sendPet('pet:tilt', throwVelocity(dragSamples, now).vx);
  });
  ipcMain.on('pet:drag-end', (e, m) => {
    if (!fromPet(e) || mode !== 'drag') return;
    const now = Date.now();
    dragSamples.push({ t: now, x: m.sx, y: m.sy });
    const v = throwVelocity(dragSamples, now);
    lastActiveAt = now;
    sendPet('pet:dragging', false);
    release(v.vx, v.vy);
  });

  ipcMain.on('bubble:size', (e, s) => {
    if (!bubbleWin || e.sender !== bubbleWin.webContents) return;
    bubble.w = Math.max(80, Math.min(420, Math.ceil(s.w)));
    bubble.h = Math.max(40, Math.min(260, Math.ceil(s.h)));
    placeBubble(true);
  });
  ipcMain.on('status:size', (e, s) => {
    if (!statusWin || e.sender !== statusWin.webContents) return;
    status.w = clamp(Math.ceil(s.w), 60, 260);
    status.h = clamp(Math.ceil(s.h), 30, 100);
    placeStatus();
  });
  ipcMain.on('bubble:hidden', e => {
    if (!bubbleWin || e.sender !== bubbleWin.webContents) return;
    bubbleWin.hide();
    bubble.visible = false;
  });

  // ---------- 启动 ----------
  // 已经开着又启动一次：不挪位置（固定好的地方别弄丢），藏着就叫出来，蹦一下打个招呼
  app.on('second-instance', () => {
    if (quitting || !petWin || petWin.isDestroyed()) return; // 正在退出：别把窗口又拉回来，那样会把退出打断

    if (!petWin.isVisible()) {
      petWin.showInactive();
      store.set({ hidden: false });
      settle();
      refreshTray();
    }
    if (Date.now() - bootAt < 10000) return; // 刚开起来，几个会话或客户端哨兵同时叫她，不用每次都应
    apply({ anim: 'hop', bubble: { pose: '01', text: '我在这儿呢', sub: '', ttl: 4000 } });
  });
  app.on('window-all-closed', () => {}); // 托盘程序，窗口藏起来也不退出

  app.on('will-finish-launching', () => trace('will-finish-launching'));
  app.whenReady().then(() => {
    trace('ready');
    if (IS_MAC && app.dock) app.dock.hide();
    store = createStore(path.join(app.getPath('userData'), 'settings.json'));
    createBubble();
    createStatus();
    createPet();
    createTray();
    if (store.get().followClaude) writeLaunch();
    schedulePlay();

    server = startServer({
      port: PORT, onHook, onCommand, onDebug: DEBUG ? onDebug : null, log,
      onListening: () => { serverOk = true; trace('联动服务就绪'); refreshTray(); },
      onError: e => {
        serverOk = false;
        refreshTray();
        const busy = e && e.code === 'EADDRINUSE';
        setTimeout(() => apply({ anim: 'shake', bubble: { pose: '05', text: busy ? '联动端口被占了' : '联动服务没开起来', sub: busy ? `${PORT} 被别的程序用了` : '', ttl: 12000 } }), 2500);
      }
    });

    // 长时间干活冒泡、久没动静的会话收尾、闲够了坐下打盹；会话数变了才刷新托盘菜单
    let lastSig = '';
    setInterval(() => {
      for (const r of tracker.tick()) apply(r);
      checkLife();
      pushStatus();
      maybeDoze();
      const sig = JSON.stringify(tracker.summary());
      if (sig !== lastSig) { lastSig = sig; refreshTray(); }
    }, 5000);

    // 批准框弹出以后你动过电脑，就当已经处理了，签上换回那一步本来在干的事
    setInterval(() => {
      if (tracker.resolveWaits(Date.now(), powerMonitor.getSystemIdleTime())) {
        pushStatus();
        refreshTray();
      }
    }, 1000);

    // 休息提醒：只数你在电脑前的分钟数，离开超过 5 分钟就算休息过了，重新计时
    setInterval(() => {
      const mins = store.get().remindMinutes;
      if (!mins) { activeMinutes = 0; return; }
      if (powerMonitor.getSystemIdleTime() >= 300) { activeMinutes = 0; return; }
      activeMinutes += 1;
      if (activeMinutes >= mins) {
        activeMinutes = 0;
        const l = lines.pick(lines.REST);
        apply({ anim: 'hop', sound: 'ping', bubble: { pose: l.pose, text: l.text, sub: `已经连续坐了 ${mins} 分钟`, ttl: 12000 } });
      }
    }, 60 * 1000);

    screen.on('display-metrics-changed', () => settle());
    screen.on('display-removed', () => settle());
  });

  app.on('before-quit', () => {
    quitting = true;
    if (store) store.flush();
    if (server) server.close();
  });
}
