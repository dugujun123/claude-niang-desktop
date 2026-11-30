'use strict';
// Claude 娘的台词。pose 是气泡里的动作图编号，对应 assets/poses/NN.png（表情包那 16 个动作）。

const POSES = {
  '01': '掐咯～',
  '02': '你哪来的？',
  '03': '闻到了，IP 不对劲',
  '04': '在研究怎么拒绝你',
  '05': '您所在的地区暂不支持',
  '06': '封了，别问',
  '07': '又偷偷来用我了？',
  '08': '哼，就帮你这一次',
  '09': '允许我执行吗？',
  '10': '这个 rm 我不敢跑',
  '11': '被 Esc 了',
  '12': '先 compact 一下',
  '13': '别催，在跑了',
  '14': 'git 回滚！',
  '15': '测试全绿',
  '16': '改完了，看 diff'
};

// 点她一下随机说的
const CLICK = ['01', '02', '03', '04', '05', '06', '07', '08'].map(pose => ({ pose, text: POSES[pose] }));

// 休息提醒
const REST = [
  { pose: '05', text: '坐太久了，暂不支持继续坐' },
  { pose: '07', text: '还坐着？起来走两步' },
  { pose: '06', text: '盖章：该喝水了' }
];

function pick(list, rand = Math.random) {
  return list[Math.floor(rand() * list.length) % list.length];
}

function isPose(p) {
  return Object.prototype.hasOwnProperty.call(POSES, String(p));
}

module.exports = { POSES, CLICK, REST, pick, isPose };
