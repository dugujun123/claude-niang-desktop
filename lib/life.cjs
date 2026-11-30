'use strict';
// 跟着 Claude 开关：什么时候下班，以及给插件、客户端哨兵用的启动脚本。纯逻辑，方便单测。
//   出来：Claude Code 开新会话（终端、编辑器插件、客户端里的 Code 都算），或者 Claude 客户端启动，
//         桌宠没开着，就用 launch.sh 把她叫起来。
//   下班：见过 Claude 以后，开着的 Claude 一个都不剩（会话的进程没了、客户端哨兵没了），再等 15 秒还是没有，就退出。
//         等这 15 秒是给 /clear、重开窗口这种「关了马上又开」留的余地。
const QUIT_GRACE_MS = 15 * 1000;

/** live：还开着的 Claude 个数（会话 + 客户端哨兵）；emptyMs：一个都不剩已经多久。 */
function shouldQuit({ follow, everSeen, live, emptyMs, graceMs = QUIT_GRACE_MS }) {
  return !!follow && !!everSeen && live === 0 && emptyMs >= graceMs;
}

const shq = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const reEscape = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 叫醒桌宠的脚本（macOS）。appBundle：Electron.app 的路径；appDir：桌宠目录。
 *  1 已经有一只在正常应答：什么也不做。
 *  2 上一只正在退出：等它走完再叫。用 open 拉起时撞上同一个程序正在退出，系统会把「启动」消息送给旧的那只，
 *    新的这只就一直卡在启动里，不建窗口也不开联动端口（2026-11-30 实测）。等 6 秒还不走、也不应答，就是卡住了，结束它。
 *  3 用干净的环境去 open：open 会把调用方的环境变量带给新程序，从 VS Code、Trae 这类 Electron 编辑器里来的
 *    ELECTRON_RUN_AS_NODE=1 会让 Electron 当成普通 Node 跑，桌宠就起不来（2026-11-30 实测）。
 *  extraEnv、opener 只给测试和调试用。 */
function launchScript({ appBundle, appDir, port, defaultPort = 18631, extraEnv = {}, opener = '/usr/bin/open' }) {
  const p = Number(port) || defaultPort;
  const envs = Object.assign(p !== defaultPort ? { NIANG_PET_PORT: p } : {}, extraEnv);
  const env = Object.entries(envs).map(([k, v]) => ` --env ${k}=${shq(v)}`).join('');
  const exe = `${appBundle}/Contents/MacOS/Electron`;
  return [
    '#!/bin/sh',
    '# Claude 娘桌宠自动生成。Claude 开新会话、或者客户端启动的时候，桌宠没开着就用它叫起来。',
    '# 菜单栏关掉「跟着 Claude 开关」会删掉这个文件。',
    `PORT=${p}`,
    `PAT=${shq(`${reEscape(exe)} ${reEscape(appDir)}`)}`,
    'up() { /usr/bin/curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/status"; }',
    'alive() { /usr/bin/pgrep -f "$PAT" >/dev/null 2>&1; }',
    'up && exit 0',
    'i=0',
    'while alive && [ "$i" -lt "${NIANG_LAUNCH_WAIT:-30}" ]; do',
    '  sleep 0.2',
    '  up && exit 0',
    '  i=$((i + 1))',
    'done',
    'if alive; then',
    '  /usr/bin/pkill -f "$PAT"',
    '  sleep 1',
    '  alive && /usr/bin/pkill -9 -f "$PAT"',
    '  sleep 0.3',
    'fi',
    'exec /usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="${LOGNAME:-$USER}" LANG="${LANG:-zh_CN.UTF-8}" PATH=/usr/bin:/bin:/usr/sbin:/sbin \\',
    `  ${opener} -n -g${env} -a ${shq(appBundle)} --args ${shq(appDir)}`,
    ''
  ].join('\n');
}

module.exports = { QUIT_GRACE_MS, shouldQuit, launchScript, shq, reEscape };
