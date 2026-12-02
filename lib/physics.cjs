'use strict';
// 拖拽甩出去以后的运动：重力、落地弹两下、撞墙反弹、在地上滑一小段停住。
// 坐标是窗口左上角（屏幕逻辑像素），bounds 里的 right / floor 是窗口左上角能到的最大值。

const G = 2400;               // 重力，像素/秒²
const AIR = 0.35;             // 空中每秒保留的水平速度比例
const GROUND = 0.0005;        // 地面上每秒保留的水平速度比例（摩擦大，很快停）
const BOUNCE = 0.38;          // 落地反弹系数
const WALL = 0.5;             // 撞墙反弹系数
const MIN_BOUNCE_VY = 320;    // 落地速度低于这个就不再弹
const STOP_VX = 18;

function step(st, b, dt) {
  let { x, y, vx, vy } = st;
  const events = [];
  const onFloor = y >= b.floor - 0.5 && Math.abs(vy) < 1;
  if (onFloor) {
    vx *= Math.pow(GROUND, dt);
  } else {
    vy += G * dt;
    vx *= Math.pow(AIR, dt);
  }
  x += vx * dt;
  y += vy * dt;

  if (x < b.left) { x = b.left; vx = Math.abs(vx) * WALL; events.push('wall'); }
  else if (x > b.right) { x = b.right; vx = -Math.abs(vx) * WALL; events.push('wall'); }
  if (y < b.top) { y = b.top; vy = Math.abs(vy) * 0.3; }

  if (y >= b.floor) {
    y = b.floor;
    if (vy > MIN_BOUNCE_VY) { vy = -vy * BOUNCE; vx *= 0.85; events.push('bounce'); }
    else if (vy > 0) { vy = 0; events.push('land'); }
  }

  const settled = y >= b.floor && vy === 0 && Math.abs(vx) < STOP_VX;
  if (settled) vx = 0;
  return { x, y, vx, vy, settled, events };
}

/** 根据松手前最近 windowMs 毫秒的鼠标轨迹算出甩出去的速度。 */
function throwVelocity(samples, now, windowMs = 90, max = 2800) {
  const recent = samples.filter(s => now - s.t <= windowMs);
  if (recent.length < 2) return { vx: 0, vy: 0 };
  const a = recent[0];
  const z = recent[recent.length - 1];
  const dt = (z.t - a.t) / 1000;
  if (dt <= 0.004) return { vx: 0, vy: 0 };
  const clamp = v => Math.max(-max, Math.min(max, v));
  return { vx: clamp((z.x - a.x) / dt), vy: clamp((z.y - a.y) / dt) };
}

// 被拎着、在空中时她朝哪边：1 朝右（悬空那张原图就朝右），-1 朝左（页面里把悬空图左右镜像）。
const TURN_PX = 12; // 定了朝向以后，往反方向挪够这么多像素才转身；手抖、竖着拖时左右晃一点不来回翻
const PICK_PX = 3;  // 刚拎起来、朝向还没定：横着挪够这么多就按挪的方向定，拎起来第一下就朝对

/**
 * 按窗口横坐标 x 更新朝向，返回 1 或 -1。会改 f。
 * f = { dir, far, fresh }：dir 当前朝向；far 是朝这个方向挪到的最远处（fresh 时是拎起来的位置）；
 * fresh 表示刚拎起来、这一次还没定朝向。拎起来时设 far = 当前 x、fresh = true。
 */
function turn(f, x) {
  const d = x - f.far;
  if (f.fresh) {
    if (Math.abs(d) >= PICK_PX) {
      f.dir = d > 0 ? 1 : -1;
      f.far = x;
      f.fresh = false;
    }
    return f.dir;
  }
  if (d * f.dir > 0) f.far = x;    // 顺着朝向挪：记下最远处，往回挪多少从这儿算
  else if (-d * f.dir >= TURN_PX) { // 往回挪够了：转身
    f.dir = -f.dir;
    f.far = x;
  }
  return f.dir;
}

module.exports = { step, throwVelocity, turn, G, TURN_PX, PICK_PX };
