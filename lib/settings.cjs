'use strict';
// 设置存在用户数据目录的 settings.json 里，不进代码目录。
const fs = require('fs');
const path = require('path');

const REMIND_CHOICES = [0, 30, 45, 60, 90];
// pinned：拖到哪停在哪（默认开）；关掉后松手会掉到屏幕底部，也能甩出去
// followClaude：跟着 Claude 开关（默认开）——Claude 开了她自己出来，Claude 都关了她就下班
// playful：没活干的时候自己玩（默认开）——伸懒腰、翻书、蹦一下、坐下打个小盹、溜达
const DEFAULTS = { scale: 1, x: null, y: null, displayId: null, pinned: true, remindMinutes: 45, sound: true, hidden: false, followClaude: true, playful: true };

const coord = v => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

function normalize(raw) {
  const d = Object.assign({}, DEFAULTS, raw && typeof raw === 'object' ? raw : {});
  const scale = Number(d.scale);
  d.scale = Number.isFinite(scale) ? Math.min(2, Math.max(0.6, scale)) : 1;
  d.x = coord(d.x);
  d.y = coord(d.y);
  d.pinned = d.pinned !== false;
  d.displayId = d.displayId == null ? null : Number(d.displayId);
  d.remindMinutes = REMIND_CHOICES.includes(Number(d.remindMinutes)) ? Number(d.remindMinutes) : 45;
  d.sound = d.sound !== false;
  d.hidden = d.hidden === true;
  d.followClaude = d.followClaude !== false;
  d.playful = d.playful !== false;
  return d;
}

function createStore(file) {
  let data = DEFAULTS;
  try { data = normalize(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { data = normalize({}); }
  let timer = null;
  const flush = () => {
    clearTimeout(timer);
    timer = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
      fs.renameSync(file + '.tmp', file);
    } catch {}
  };
  return {
    get: () => Object.assign({}, data),
    set(patch) {
      data = normalize(Object.assign({}, data, patch));
      clearTimeout(timer);
      timer = setTimeout(flush, 300);
      return Object.assign({}, data);
    },
    flush
  };
}

module.exports = { createStore, normalize, REMIND_CHOICES, DEFAULTS };
