'use strict';
// 身边的状态签：Claude 正在干什么、走到哪一步、用了多久。
// 主进程给内容（见 lib/events.cjs 的 status()），这里排版、量尺寸告诉主进程，干活时每秒走一次表。
const api = window.niang;
const tag = document.getElementById('tag');
const icon = document.getElementById('icon');
const text = document.getElementById('text');
const sub = document.getElementById('sub');
const fill = document.getElementById('fill');

const ICONS = {
  read: '📖', edit: '✏️', run: '▶️', search: '🔍', web: '🌐', agent: '🤝', plan: '📋', skill: '🧩',
  tool: '🔧', think: '💭', wait: '✋', compact: '🗜️', done: '✅', error: '⚠️'
};
let cur = null;
let ticker = null;
let lastSize = '';

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, '0');
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function subline(st) {
  const parts = [];
  const where = [st.client, st.project].filter(Boolean).join(' · ');
  if (where) parts.push(where);
  if (st.kind === 'done' || st.kind === 'error') {
    parts.push(clock(st.until - st.since));
    if (st.steps) parts.push(`${st.steps} 步`);
    if (st.files) parts.push(`改 ${st.files} 个文件`);
  } else {
    parts.push(st.todos ? `清单 ${st.todos.done}/${st.todos.total}` : `第 ${st.steps + 1} 步`);
    parts.push(clock(Date.now() - st.since));
    if (st.others) parts.push(`+${st.others} 在忙`);
  }
  return parts.join(' · ');
}

function report() {
  const r = tag.getBoundingClientRect();
  const size = `${Math.ceil(r.width) + 8}x${Math.ceil(r.height) + 8}`;
  if (size === lastSize) return;
  lastSize = size;
  const [w, h] = size.split('x').map(Number);
  api.statusSize({ w, h });
}

function render(st) {
  cur = st;
  const finished = st.kind === 'done' || st.kind === 'error';
  tag.className = 'on ' + (st.kind === 'wait' ? 'wait' : finished ? st.kind : 'busy');
  icon.textContent = ICONS[st.kind] || ICONS.think;
  text.textContent = st.text;
  sub.textContent = subline(st);
  if (finished) {
    fill.classList.remove('indet');
    fill.style.width = '100%';
  } else if (st.todos && st.todos.total) {
    fill.classList.remove('indet');
    fill.style.width = `${Math.round(st.todos.done / st.todos.total * 100)}%`;
  } else {
    fill.style.width = '';
    fill.classList.add('indet'); // 没有清单就不知道总共几步，只能显示在走
  }
  report();
  clearInterval(ticker);
  ticker = finished ? null : setInterval(() => {
    if (!cur) return;
    sub.textContent = subline(cur);
    report();
  }, 1000);
}

api.onStatusShow(st => {
  render(st);
  // 表情图标的字体第一次用时晚一点才到，到了再量一次，免得尺寸偏小把字截掉
  setTimeout(report, 250);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(report);
});
api.onStatusHide(() => {
  cur = null;
  clearInterval(ticker);
  ticker = null;
  tag.className = '';
  lastSize = '';
});
