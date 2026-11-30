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

module.exports = { step, throwVelocity, G };
