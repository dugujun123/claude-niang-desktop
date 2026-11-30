'use strict';
// 气泡页面：填内容 → 量尺寸告诉主进程 → 主进程定好位置再淡入。
// 窗口藏着的时候绘制回调可能不触发，所以尺寸直接同步量（动作图的大小由 CSS 固定，不用等图加载）。
const api = window.niang;
const wrap = document.getElementById('wrap');
const card = document.getElementById('card');
const pose = document.getElementById('pose');
const main = document.getElementById('main');
const sub = document.getElementById('sub');
const PAD_LEFT = 12;

api.onBubbleShow(m => {
  card.classList.remove('show');
  main.textContent = m.text || '';
  sub.textContent = m.sub || '';
  pose.src = `assets/poses/${m.pose}.png`;
  const r = wrap.getBoundingClientRect();
  api.bubbleSize({ w: r.width, h: r.height });
});

api.onBubblePlace(p => {
  document.body.classList.toggle('below', p.side === 'below');
  card.style.setProperty('--tail-x', Math.max(18, p.tailX - PAD_LEFT) + 'px');
  if (p.reveal) setTimeout(() => card.classList.add('show'), 30);
});

api.onBubbleHide(() => {
  card.classList.remove('show');
  setTimeout(() => api.bubbleHidden(), 200);
});
