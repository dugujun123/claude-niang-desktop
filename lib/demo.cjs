'use strict';
// 演示用的假钩子事件：不开 Claude Code 也能把各种反应看一遍（托盘菜单「演示一遍联动」和 bin/niang.cjs demo 共用）。
// 每项是 [发之前等多少毫秒, 事件]。

function demoEvents() {
  const cwd = '/Users/me/演示项目';
  const base = { session_id: 'demo-session', cwd, transcript_path: '' };
  const ev = (name, extra) => Object.assign({}, base, { hook_event_name: name }, extra || {});
  const bash = command => ({ tool_name: 'Bash', tool_input: { command } });
  return [
    [0, ev('SessionStart', { source: 'startup' })],
    [2500, ev('UserPromptSubmit', { prompt: '把登录页改一下' })],
    [3000, ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: cwd + '/login.js' } })],
    [600, ev('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: cwd + '/login.js' }, tool_response: {} })],
    [800, ev('PreToolUse', bash('rm -rf dist'))],
    [3000, ev('PostToolUse', Object.assign(bash('rm -rf dist'), { tool_response: { stdout: '' } }))],
    [500, ev('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' })],
    [4000, ev('PreCompact', { trigger: 'auto' })],
    [3500, ev('Stop')],
    [7000, ev('UserPromptSubmit', { prompt: '跑一下测试' })],
    [1500, ev('PreToolUse', bash('npm test'))],
    [2000, ev('PostToolUse', Object.assign(bash('npm test'), { tool_response: { stdout: 'Tests: 12 passed, 12 total' } }))],
    [3500, ev('Stop')],
    [7000, ev('SessionEnd', { reason: 'other' })]
  ];
}

async function runDemo(send, sleep = ms => new Promise(r => setTimeout(r, ms))) {
  for (const [wait, e] of demoEvents()) {
    await sleep(wait);
    await send(e);
  }
}

module.exports = { demoEvents, runDemo };
