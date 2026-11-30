'use strict';
// 打盹的规矩。纯逻辑，不碰 Electron，方便单测。
//   坐下：她站着闲着（待机、没在欢呼、没被拖着也没在空中、没有会话在干活），
//         而且 Claude Code 没动静、你也没碰她，满 5 分钟。坐下的过渡动画在本体页面里播。
//   醒来：打盹的优先级最低。任何反应（换状态、动作、气泡、提示音）都先把她叫醒，
//         醒来直接换成反应要的状态，反应没带状态就站起来（待机）。拖她也会醒。
const DOZE_AFTER_MS = 5 * 60 * 1000;

/** 现在该不该坐下打盹。quietMs：离上一次有动静过了多久。 */
function shouldDoze({ body, holding, mode, working, quietMs, afterMs = DOZE_AFTER_MS }) {
  return body === 'idle' && !holding && mode === 'rest' && !working && quietMs >= afterMs;
}

/** 打盹时来了一个反应：返回醒来后的状态；没在打盹、或者反应是空的，返回 null。 */
function wakeBody(body, r) {
  if (body !== 'doze' || !r) return null;
  if (r.body) return r.body;
  return r.anim || r.bubble || r.sound ? 'idle' : null;
}

module.exports = { DOZE_AFTER_MS, shouldDoze, wakeBody };
