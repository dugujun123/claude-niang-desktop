'use strict';
// 纯逻辑部分的测试：node test/run-tests.cjs
const assert = require('assert');
const http = require('http');
const { SessionTracker, RM_RE, GIT_UNDO_RE, TEST_RE, FAIL_RE } = require('../lib/events.cjs');
const { step, throwVelocity, turn, TURN_PX, PICK_PX } = require('../lib/physics.cjs');
const { isTrustedLocalRequest, startServer } = require('../lib/server.cjs');
const { normalize } = require('../lib/settings.cjs');
const { POSES, CLICK, REST, pick, isPose } = require('../lib/lines.cjs');
const { demoEvents } = require('../lib/demo.cjs');
const { DOZE_AFTER_MS, shouldDoze, wakeBody } = require('../lib/doze.cjs');
const { clientLabel } = require('../lib/clients.cjs');
const { shouldQuit, launchScript, QUIT_GRACE_MS } = require('../lib/life.cjs');
const { describeTool } = require('../lib/events.cjs');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// 异步跑一个脚本（测试服务器在同一个进程里，不能用 spawnSync 把它卡住）
function runSh(script, input, env) {
  return new Promise(resolve => {
    const c = spawn('sh', [script], { env, stdio: ['pipe', 'ignore', 'inherit'] });
    c.on('exit', code => resolve(code));
    c.stdin.end(input);
  });
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const MIN = 60 * 1000;
const ev = (name, extra) => Object.assign({ session_id: 's1', cwd: '/Users/me/项目甲', hook_event_name: name }, extra || {});

// ---------- 台词 ----------
test('16 个动作都有台词，随机台词都指向存在的动作', () => {
  assert.strictEqual(Object.keys(POSES).length, 16);
  for (const l of [...CLICK, ...REST]) assert.ok(isPose(l.pose), l.pose);
  assert.strictEqual(pick(CLICK, () => 0.999).pose, CLICK[CLICK.length - 1].pose);
});

// ---------- 事件翻译 ----------
test('开新会话打招呼，30 秒内第二个会话不重复打招呼', () => {
  const t = new SessionTracker();
  const r = t.handle(ev('SessionStart', { source: 'startup' }), 1000);
  assert.strictEqual(r.bubble.pose, '07');
  assert.match(r.bubble.sub, /项目甲/);
  assert.strictEqual(t.handle(ev('SessionStart', { session_id: 's2', source: 'startup' }), 5000), null);
  assert.strictEqual(t.handle(ev('SessionStart', { source: 'compact' }), 99999), null);
});

test('发消息切到看书；10 分钟内只说一次「哼，就帮你这一次」', () => {
  const t = new SessionTracker();
  const r1 = t.handle(ev('UserPromptSubmit'), 0);
  assert.strictEqual(r1.body, 'working');
  assert.strictEqual(r1.bubble.pose, '08');
  t.handle(ev('Stop'), 1000);
  const r2 = t.handle(ev('UserPromptSubmit'), 2000);
  assert.strictEqual(r2.body, 'working');
  assert.strictEqual(r2.bubble, null);
  t.handle(ev('Stop'), 3000);
  assert.strictEqual(t.handle(ev('UserPromptSubmit'), 11 * MIN).bubble.pose, '08');
});

test('上一轮没等到 Stop 又发消息，当作被 Esc 打断', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  const r = t.handle(ev('UserPromptSubmit'), 5000);
  assert.strictEqual(r.bubble.pose, '11');
});

test('rm -rf 和 git 回滚有专门反应，普通命令没有', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  assert.strictEqual(t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } }), 1000).bubble.pose, '10');
  assert.strictEqual(t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git reset --hard HEAD~1' } }), 2000).bubble.pose, '14');
  const r = t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls -la' } }), 3000);
  assert.strictEqual(r.body, 'working');
  assert.strictEqual(r.bubble, null);
  assert.ok(RM_RE.test('cd a && rm -fr b'));
  assert.ok(!RM_RE.test('npm run rm-cache'));
  assert.ok(!RM_RE.test('rm file.txt'));
  assert.ok(GIT_UNDO_RE.test('git checkout -- src/a.js'));
  assert.ok(GIT_UNDO_RE.test('git restore .'));
  assert.ok(!GIT_UNDO_RE.test('git checkout main'));
});

test('测试命令跑通了冒「测试全绿」，失败不冒', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  const ok = t.handle(ev('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'Tests: 12 passed, 12 total' } }), 1000);
  assert.strictEqual(ok.bubble.pose, '15');
  const bad = t.handle(ev('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'pytest -q' }, tool_response: { stdout: '3 failed, 9 passed' } }), 2000);
  assert.strictEqual(bad, null);
  assert.ok(TEST_RE.test('cd web && pnpm test'));
  assert.ok(TEST_RE.test('node test/run-tests.cjs'));
  assert.ok(!TEST_RE.test('npm install'));
  assert.ok(!FAIL_RE.test('0 failed, 5 passed'));
});

test('要你批准时举卡片并响提示音，带上工具名', () => {
  const t = new SessionTracker();
  const r = t.handle(ev('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }), 0);
  assert.strictEqual(r.bubble.pose, '09');
  assert.strictEqual(r.sound, 'ping');
  assert.match(r.bubble.sub, /Bash/);
  // 老版本没有 notification_type，靠 message 判断
  assert.strictEqual(t.handle(ev('Notification', { message: 'Claude needs your permission to use Write' }), 1).bubble.pose, '09');
  assert.strictEqual(t.handle(ev('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }), 2).bubble.text, '人呢？到你了');
  assert.strictEqual(t.handle(ev('Notification', { notification_type: 'auth_success' }), 3), null);
});

test('压缩上下文压纸团', () => {
  const r = new SessionTracker().handle(ev('PreCompact', { trigger: 'auto' }), 0);
  assert.strictEqual(r.bubble.pose, '12');
  assert.strictEqual(r.anim, 'squash');
});

test('干完活：改过文件说「改完了，看 diff」带文件数，没改文件说「好啦，到你了」', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  t.handle(ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/a.js' } }), 1);
  t.handle(ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/a.js' } }), 2);
  t.handle(ev('PreToolUse', { tool_name: 'Write', tool_input: { file_path: '/b.js' } }), 3);
  const r = t.handle(ev('Stop'), 4);
  assert.strictEqual(r.body, 'done');
  assert.strictEqual(r.sound, 'done');
  assert.strictEqual(r.bubble.pose, '16');
  assert.match(r.bubble.sub, /改了 2 个文件/);
  assert.match(r.bubble.sub, /项目甲/);
  t.handle(ev('UserPromptSubmit'), 5);
  assert.strictEqual(t.handle(ev('Stop'), 6).bubble.pose, '01');
  assert.strictEqual(t.anyWorking(), false);
});

test('出错停下用「地区暂不支持」那张，退回待机', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  const r = t.handle(ev('StopFailure', { error: 'rate_limit' }), 1);
  assert.strictEqual(r.bubble.pose, '05');
  assert.strictEqual(r.body, 'idle');
  assert.match(r.bubble.sub, /rate_limit/);
});

test('多个会话：一个干完另一个还在干，本体保持看书', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit', { session_id: 'a' }), 0);
  t.handle(ev('UserPromptSubmit', { session_id: 'b' }), 0);
  t.handle(ev('Stop', { session_id: 'a' }), 10);
  assert.strictEqual(t.anyWorking(), true);
  assert.deepStrictEqual(t.summary(), { sessions: 2, working: 1 });
  const r = t.handle(ev('SessionEnd', { session_id: 'b' }), 20);
  assert.strictEqual(r.body, 'idle');
});

test('干活超过 4 分钟冒「别催」，之后每 6 分钟一次；久没动静自动收尾', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  assert.deepStrictEqual(t.tick(3 * MIN), []);
  t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'make' } }), 3 * MIN);
  const r = t.tick(4 * MIN);
  assert.strictEqual(r.length, 1);
  assert.strictEqual(r[0].bubble.pose, '13');
  assert.match(r[0].bubble.sub, /4 分钟/);
  assert.deepStrictEqual(t.tick(8 * MIN), []);
  assert.strictEqual(t.tick(10 * MIN).length, 1);
  // 有工具在跑：15 分钟没动静也不收尾
  assert.ok(t.tick(20 * MIN).every(x => x.body !== 'idle'));
  assert.strictEqual(t.anyWorking(), true);
  // 工具结束后 15 分钟没动静：收尾
  t.handle(ev('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'make' } }), 21 * MIN);
  const end = t.tick(37 * MIN);
  assert.ok(end.some(x => x.body === 'idle'));
  assert.strictEqual(t.anyWorking(), false);
});

test('乱七八糟的输入不报错', () => {
  const t = new SessionTracker();
  assert.strictEqual(t.handle(null), null);
  assert.strictEqual(t.handle({}), null);
  assert.strictEqual(t.handle({ hook_event_name: 'SomethingNew' }), null);
  assert.strictEqual(t.handle(ev('PostToolUse', { tool_name: 'Bash' })), null);
});

test('演示脚本里每个事件都能处理', () => {
  const t = new SessionTracker();
  let now = 0;
  const poses = [];
  for (const [wait, e] of demoEvents()) {
    now += wait;
    const r = t.handle(e, now);
    if (r && r.bubble) poses.push(r.bubble.pose);
  }
  assert.deepStrictEqual(poses, ['07', '08', '10', '09', '12', '16', '15', '01']);
});

// ---------- 打盹 ----------
test('闲满 5 分钟才坐下打盹；在干活、在欢呼、被拖着、在空中都不坐', () => {
  const base = { body: 'idle', holding: false, mode: 'rest', working: false, quietMs: DOZE_AFTER_MS };
  assert.strictEqual(DOZE_AFTER_MS, 5 * MIN);
  assert.ok(shouldDoze(base));
  assert.ok(!shouldDoze(Object.assign({}, base, { quietMs: DOZE_AFTER_MS - 1 })));
  for (const patch of [{ body: 'working' }, { body: 'done' }, { body: 'doze' }, { holding: true }, { mode: 'drag' }, { mode: 'air' }, { working: true }]) {
    assert.ok(!shouldDoze(Object.assign({}, base, patch)), JSON.stringify(patch));
  }
});

test('打盹时任何反应都先叫醒：带状态的直接换过去，只有动作或气泡的先站起来', () => {
  const t = new SessionTracker();
  assert.strictEqual(wakeBody('doze', t.handle(ev('UserPromptSubmit'), 0)), 'working');
  assert.strictEqual(wakeBody('doze', t.handle(ev('Stop'), 1000)), 'done');
  assert.strictEqual(wakeBody('doze', { anim: 'hop', bubble: { pose: '01', text: '掐咯～' } }), 'idle'); // 点她、休息提醒
  assert.strictEqual(wakeBody('doze', { sound: 'ping' }), 'idle');
  assert.strictEqual(wakeBody('doze', { body: null, anim: null, bubble: null, sound: null }), null);
  assert.strictEqual(wakeBody('doze', null), null);
  assert.strictEqual(wakeBody('idle', { anim: 'hop' }), null); // 没在打盹就不用叫
});

// ---------- 认端、进度、跟着 Claude 开关 ----------
test('认得出是哪个端：客户端、Trae、终端，认不出给空串', () => {
  assert.strictEqual(clientLabel('claude-desktop-3p', 'com.anthropic.claudefordesktop'), '客户端');
  assert.strictEqual(clientLabel('claude-desktop', ''), '客户端');
  assert.strictEqual(clientLabel('claude-vscode', 'com.trae.app'), 'Trae');
  assert.strictEqual(clientLabel('claude-vscode', ''), 'VS Code');
  assert.strictEqual(clientLabel('cli', 'com.googlecode.iterm2'), '终端');
  assert.strictEqual(clientLabel('cli', ''), '终端');
  assert.strictEqual(clientLabel('', ''), '');
});

test('工具调用翻成一句「在干什么」', () => {
  assert.deepStrictEqual(describeTool('Edit', { file_path: '/a/b/login.js' }), { kind: 'edit', text: '改 login.js' });
  assert.deepStrictEqual(describeTool('Bash', { command: 'npm test', description: '跑单测' }), { kind: 'run', text: '跑单测' });
  assert.deepStrictEqual(describeTool('Bash', { command: 'git status' }), { kind: 'run', text: '跑 git status' });
  assert.deepStrictEqual(describeTool('WebFetch', { url: 'https://www.example.com/x' }), { kind: 'web', text: '读网页 example.com' });
  assert.strictEqual(describeTool('mcp__github__list_issues', {}).text, '用 github · list_issues');
  assert.strictEqual(describeTool('Agent', { description: '查资料' }).text, '派助手：查资料');
});

test('状态签：带上端和项目，跟着工具走，清单给进度，干完给总结', () => {
  const t = new SessionTracker();
  const meta = { pid: '4242', entry: 'claude-vscode', app: 'com.trae.app' };
  t.handle(ev('UserPromptSubmit'), 1000, meta);
  let st = t.status(1000);
  assert.deepStrictEqual([st.kind, st.text, st.client, st.project, st.steps, st.others], ['think', '在想…', 'Trae', '项目甲', 0, 0]);
  assert.strictEqual(t.sessions.get('s1').pid, 4242);
  t.handle(ev('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/x/login.js' } }), 2000, meta);
  assert.deepStrictEqual([t.status(2000).kind, t.status(2000).text], ['edit', '改 login.js']);
  t.handle(ev('PostToolUse', { tool_name: 'Edit', tool_input: { file_path: '/x/login.js' } }), 3000, meta);
  st = t.status(3000);
  assert.deepStrictEqual([st.kind, st.steps], ['think', 1]);
  const todos = [
    { content: '改登录页', activeForm: '正在改登录页', status: 'completed' },
    { content: '写测试', activeForm: '正在写测试', status: 'in_progress' },
    { content: '跑一遍', activeForm: '正在跑一遍', status: 'pending' }
  ];
  t.handle(ev('PreToolUse', { tool_name: 'TodoWrite', tool_input: { todos } }), 4000, meta);
  t.handle(ev('PostToolUse', { tool_name: 'TodoWrite', tool_input: { todos } }), 4100, meta);
  st = t.status(4100);
  assert.deepStrictEqual([st.kind, st.text, st.todos.done, st.todos.total, st.steps], ['plan', '正在写测试', 1, 3, 2]);
  t.handle(ev('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }), 4200, meta);
  assert.deepStrictEqual([t.status(4200).kind, t.status(4200).text], ['wait', '等你批准 Bash']);
  // 另一个端也在干活：在等你批准的那个排前面，不被盖住；批准以后按最近有动静的显示
  t.handle(ev('UserPromptSubmit', { session_id: 's2', cwd: '/Users/me/项目乙' }), 5000, { pid: '5151', entry: 'cli', app: 'com.apple.Terminal' });
  st = t.status(5000);
  assert.deepStrictEqual([st.client, st.kind, st.others], ['Trae', 'wait', 1]);
  assert.strictEqual(t.resolveWaits(6000, 0.2), true); // 弹框以后动过电脑：当作已经批准
  st = t.status(6000);
  assert.deepStrictEqual([st.client, st.project, st.others], ['终端', '项目乙', 1]);
  assert.deepStrictEqual(t.clients().map(c => [c.client, c.sessions, c.working]), [['Trae', 1, 1], ['终端', 1, 1]]);
  t.handle(ev('Stop', { session_id: 's2' }), 6000);
  t.handle(ev('Stop'), 7000);
  st = t.status(7000);
  assert.deepStrictEqual([st.kind, st.client, st.files, st.until - st.since], ['done', 'Trae', 1, 6000]);
  assert.strictEqual(t.status(7000 + 6000), null); // 总结留 6 秒
});

test('Claude 进程没了的会话会被去掉；演示用的假会话不算开着的 Claude', () => {
  const t = new SessionTracker();
  t.handle(ev('SessionStart', { source: 'startup' }), 0, { pid: '111' });
  t.handle(ev('SessionStart', { session_id: 's2', source: 'startup' }), 0, { pid: '222' });
  t.handle(ev('SessionStart', { session_id: 'demo-session', source: 'startup' }), 0);
  assert.strictEqual(t.liveCount(), 2);
  assert.strictEqual(t.prune(pid => pid === 222), 1);
  assert.deepStrictEqual([...t.sessions.keys()].sort(), ['demo-session', 's2']);
  assert.strictEqual(t.liveCount(), 1);
});

test('Claude 都关了：见过 Claude、开关开着、空了满 15 秒才下班', () => {
  const base = { follow: true, everSeen: true, live: 0, emptyMs: QUIT_GRACE_MS };
  assert.strictEqual(QUIT_GRACE_MS, 15000);
  assert.ok(shouldQuit(base));
  for (const patch of [{ follow: false }, { everSeen: false }, { live: 1 }, { emptyMs: QUIT_GRACE_MS - 1 }]) {
    assert.ok(!shouldQuit(Object.assign({}, base, patch)), JSON.stringify(patch));
  }
  const sh = launchScript({ appBundle: "/A B/Electron.app", appDir: "/x/Claude娘桌宠", port: 18631 });
  assert.match(sh, /open -n -g -a '\/A B\/Electron\.app' --args '\/x\/Claude娘桌宠'/);
  assert.match(sh, /env -i HOME=/); // 干净环境，不带 ELECTRON_RUN_AS_NODE
  assert.match(launchScript({ appBundle: '/E.app', appDir: '/d', port: 18700 }), /--env NIANG_PET_PORT='18700'/);
});

test('launch.sh：已经有一只在应答就不叫；上一只没应答就等它走，卡住了就结束它再叫', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'niang-launch-'));
  const bundle = path.join(dir, 'Fake (1).app');
  fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  const exe = path.join(bundle, 'Contents', 'MacOS', 'Electron');
  fs.writeFileSync(exe, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
  const appDir = path.join(dir, 'Claude娘桌宠');
  const mark = path.join(dir, 'opened');
  const opener = path.join(dir, 'open.sh');
  fs.writeFileSync(opener, `#!/bin/sh\necho opened >> '${mark}'\n`, { mode: 0o755 });
  const srv = await listen((req, res) => res.end('{}'));
  const upPort = srv.address().port;
  const script = (port) => { const f = path.join(dir, `launch-${port}.sh`); fs.writeFileSync(f, launchScript({ appBundle: bundle, appDir, port, opener })); return f; };
  const runIt = (f) => new Promise(r => { const c = spawn('sh', [f], { env: Object.assign({}, process.env, { NIANG_LAUNCH_WAIT: '5' }), stdio: 'ignore' }); c.on('exit', r); });
  const pet = () => spawn(exe, [appDir], { stdio: 'ignore' });
  const isAlive = p => { try { process.kill(p.pid, 0); return true; } catch { return false; } };
  try {
    // 1 有一只在、端口也应答：什么都不做
    const a = pet();
    await new Promise(r => setTimeout(r, 200));
    await runIt(script(upPort));
    assert.ok(isAlive(a) && !fs.existsSync(mark));
    // 2 有一只在、端口不应答（卡住了）：等一会儿后结束它，再叫新的
    await runIt(script(9));
    assert.ok(!isAlive(a), '卡住的那只该被结束');
    assert.strictEqual(fs.readFileSync(mark, 'utf8'), 'opened\n');
    // 3 没有、端口也不应答：直接叫
    fs.unlinkSync(mark);
    await runIt(script(9));
    assert.strictEqual(fs.readFileSync(mark, 'utf8'), 'opened\n');
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function listen(handler) {
  return new Promise(resolve => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

test('插件的 notify.sh：带上端和进程号；连不上时只在会话开始叫醒桌宠', async () => {
  const hits = [];
  const srv = await listen((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => { hits.push({ url: req.url, body: b }); res.end('{}'); });
  });
  const script = path.join(__dirname, '..', 'claude-plugin', 'hooks', 'notify.sh');
  const env = Object.assign({}, process.env, { NIANG_PET_PORT: String(srv.address().port), CLAUDE_PID: '777', CLAUDE_CODE_ENTRYPOINT: 'cli', __CFBundleIdentifier: 'com.apple.Terminal' });
  const code = await runSh(script, JSON.stringify({ hook_event_name: 'Stop', session_id: 'x' }), env);
  srv.close();
  assert.strictEqual(code, 0);
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].url, '/cc/hook?pid=777&entry=cli&app=com.apple.Terminal');
  assert.strictEqual(JSON.parse(hits[0].body).hook_event_name, 'Stop');

  // 桌宠没开（端口没人听）：SessionStart 会跑 launch.sh，别的事件不会
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'niang-home-'));
  const dir = path.join(home, 'Library', 'Application Support', 'Claude娘桌宠');
  fs.mkdirSync(dir, { recursive: true });
  const mark = path.join(home, 'launched');
  fs.writeFileSync(path.join(dir, 'launch.sh'), `#!/bin/sh\necho yes >> '${mark}'\n`);
  const downEnv = Object.assign({}, env, { HOME: home, NIANG_PET_PORT: '9', NIANG_HOOK_WAIT: '1' });
  await runSh(script, JSON.stringify({ hook_event_name: 'PreToolUse' }), downEnv);
  assert.ok(!fs.existsSync(mark));
  await runSh(script, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }), downEnv);
  assert.strictEqual(fs.readFileSync(mark, 'utf8'), 'yes\n');
  // 叫了一阵还没起来（比如上一只正在退出抢不到锁）：再叫一次
  fs.unlinkSync(mark);
  await runSh(script, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup' }), Object.assign({}, downEnv, { NIANG_HOOK_WAIT: '3', NIANG_HOOK_RETRY_AT: '2' }));
  assert.strictEqual(fs.readFileSync(mark, 'utf8'), 'yes\nyes\n');
  fs.rmSync(home, { recursive: true, force: true });
});

test('客户端开关哨兵：回 MCP 握手、没有工具、向桌宠报到，客户端一断就退出', async () => {
  const anchors = [];
  const srv = await listen((req, res) => {
    let b = '';
    req.on('data', c => { b += c; });
    req.on('end', () => { if (req.url === '/anchor') anchors.push(JSON.parse(b)); res.end('{}'); });
  });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'anchor.cjs')], {
    env: Object.assign({}, process.env, { NIANG_PET_PORT: String(srv.address().port), NIANG_LAUNCH: '/nonexistent' }),
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => lines.push(...d.split('\n').filter(Boolean).map(l => JSON.parse(l))));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'nope' }) + '\n');
  for (let i = 0; i < 50 && (lines.length < 3 || !anchors.length); i++) await new Promise(r => setTimeout(r, 40));
  const exited = new Promise(r => child.on('exit', code => r(code)));
  child.stdin.end();
  const code = await exited;
  srv.close();
  assert.strictEqual(lines[0].result.serverInfo.name, 'niang-desktop');
  assert.strictEqual(lines[0].result.protocolVersion, '2025-06-18');
  assert.deepStrictEqual(lines[1].result, { tools: [] });
  assert.strictEqual(lines[2].error.code, -32601);
  assert.strictEqual(anchors[0].pid, child.pid);
  assert.strictEqual(code, 0);
});

test('页面脚本里没有同名的顶层函数（同名的话后定义的会悄悄盖掉前面的）', () => {
  for (const f of ['pet.js', 'bubble.js', 'status.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const names = [...src.matchAll(/^function\s+([A-Za-z_$][\w$]*)\s*\(/gm)].map(m => m[1]);
    const dup = names.filter((n, i) => names.indexOf(n) !== i);
    assert.deepStrictEqual(dup, [], `${f} 里重名：${dup.join(', ')}`);
  }
});

test('批准框：等着时显示「等你批准」，你动过电脑就换回原来那一步，人不在就一直等；被拒回到在想', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm i', description: '装依赖' } }), 1000);
  t.handle(ev('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }), 2000);
  assert.strictEqual(t.status(2000).kind, 'wait');
  assert.strictEqual(t.resolveWaits(30000, 60), false); // 一分钟没碰电脑：还在等
  assert.strictEqual(t.status(30000).kind, 'wait');
  assert.strictEqual(t.resolveWaits(31000, 3), true);   // 弹框后动过：批准了，在跑
  assert.deepStrictEqual([t.status(31000).kind, t.status(31000).text], ['run', '装依赖']);
  t.handle(ev('Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }), 40000);
  t.handle(ev('PermissionDenied', { tool_name: 'Bash' }), 41000);
  assert.strictEqual(t.status(41000).kind, 'think');
});

test('Esc 打断：工具被打断立刻收尾、不给总结；没在跑工具时等你一分钟的通知来了也收尾；重新说照样「被 Esc 了」', () => {
  const t = new SessionTracker();
  t.handle(ev('UserPromptSubmit'), 0);
  t.handle(ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'sleep 99' } }), 1000);
  const r = t.handle(ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'sleep 99' }, error: 'interrupted', is_interrupt: true }), 2000);
  assert.strictEqual(r.body, 'idle');
  assert.strictEqual(t.anyWorking(), false);
  assert.strictEqual(t.status(2000), null);
  assert.strictEqual(t.handle(ev('UserPromptSubmit'), 9000).bubble.pose, '11');
  // 没在跑工具时被打断：没有任何事件，等「等你输入一分钟」的通知来收尾
  const r2 = t.handle(ev('Notification', { notification_type: 'idle_prompt', message: 'Claude is waiting for your input' }), 70000);
  assert.deepStrictEqual([r2.body, r2.bubble.pose], ['idle', '07']);
  assert.strictEqual(t.status(70000), null);
  // 普通工具失败不算打断
  t.handle(ev('UserPromptSubmit'), 80000);
  t.handle(ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'false' }, error: 'exit 1' }), 81000);
  assert.strictEqual(t.anyWorking(), true);
});

test('Claude 开着很久不用也不会被当成关了：带进程号的会话不按超时删，没进程号的才按 6 小时删', () => {
  const t = new SessionTracker();
  t.handle(ev('SessionStart', { source: 'startup' }), 0, { pid: '4321' });
  t.handle(ev('SessionStart', { session_id: 'old', source: 'startup' }), 0);
  t.tick(7 * 60 * MIN);
  assert.deepStrictEqual([...t.sessions.keys()], ['s1']);
});

// ---------- 物理 ----------
const B = { left: 0, right: 1000, top: 0, floor: 700 };
function simulate(st, seconds) {
  let s = Object.assign({ settled: false }, st);
  let landed = false;
  for (let i = 0; i < seconds * 60; i++) {
    s = step(s, B, 1 / 60);
    assert.ok(s.x >= B.left && s.x <= B.right, 'x 出界 ' + s.x);
    assert.ok(s.y <= B.floor, 'y 穿地 ' + s.y);
    if (s.events.includes('land')) landed = true;
    if (s.settled) return Object.assign(s, { frames: i, landed });
  }
  return Object.assign(s, { frames: Infinity, landed });
}

test('松手掉下去，弹两下停在地上', () => {
  const r = simulate({ x: 500, y: 100, vx: 0, vy: 0 }, 5);
  assert.ok(r.frames < 4 * 60, '停得太慢');
  assert.strictEqual(r.y, B.floor);
  assert.strictEqual(r.landed, true);
});

test('使劲甩出去不会出屏幕，最后停下', () => {
  const r = simulate({ x: 100, y: 200, vx: 2800, vy: -2000 }, 8);
  assert.ok(r.frames < 8 * 60);
  assert.strictEqual(r.y, B.floor);
});

test('已经站在地上就不动', () => {
  const r = step({ x: 10, y: B.floor, vx: 0, vy: 0 }, B, 1 / 60);
  assert.strictEqual(r.settled, true);
  assert.strictEqual(r.y, B.floor);
});

test('甩出速度按松手前 90 毫秒算，太慢的轨迹算 0', () => {
  const v = throwVelocity([{ t: 0, x: 0, y: 0 }, { t: 900, x: 100, y: 0 }, { t: 950, x: 150, y: 10 }, { t: 1000, x: 200, y: 20 }], 1000);
  // 只取最后 90 毫秒：t=950 和 t=1000 两个点，50 像素 / 0.05 秒
  assert.ok(Math.abs(v.vx - 1000) < 1);
  assert.ok(Math.abs(v.vy - 200) < 1);
  assert.deepStrictEqual(throwVelocity([{ t: 0, x: 0, y: 0 }], 10), { vx: 0, vy: 0 });
  assert.ok(throwVelocity([{ t: 990, x: 0, y: 0 }, { t: 1000, x: 900, y: 0 }], 1000).vx <= 2800);
});

// ---------- 悬空时的朝向 ----------
const pickUp = (dir, x) => ({ dir, far: x, fresh: true });
const walkX = (f, xs) => xs.map(x => turn(f, x));

test('拎起来往左拖就朝左、往右拖就朝右，第一下就定', () => {
  assert.deepStrictEqual(walkX(pickUp(1, 500), [499, 498, 497]), [1, 1, -1]);
  assert.deepStrictEqual(walkX(pickUp(-1, 500), [501, 502, 503]), [-1, -1, 1]);
  assert.deepStrictEqual(walkX(pickUp(1, 500), [510, 520]), [1, 1]); // 本来就朝右，往右拖不变
});

test('竖着拎起来不转身，沿用上次的朝向', () => {
  assert.deepStrictEqual(walkX(pickUp(-1, 500), [501, 499, 502, 500]), [-1, -1, -1, -1]);
  assert.deepStrictEqual(walkX(pickUp(1, 500), [499, 501, 498]), [1, 1, 1]);
});

test('定了朝向以后，左右晃不到 12 像素不来回翻，往回挪够才转身', () => {
  const f = pickUp(1, 0);
  walkX(f, [10, 50, 100]); // 一路往右，最远到 100
  assert.deepStrictEqual(walkX(f, [95, 99, 90, 100, 89]), [1, 1, 1, 1, 1]); // 往回最多 11 像素
  assert.strictEqual(turn(f, 88), -1); // 从最远的 100 往回挪满 12：转身朝左
  assert.deepStrictEqual(walkX(f, [70, 75, 81]), [-1, -1, -1]); // 朝左最远到 70，往回 11 不转
  assert.strictEqual(turn(f, 82), 1);
  assert.strictEqual(TURN_PX, 12);
  assert.strictEqual(PICK_PX, 3);
});

test('往左甩出去撞墙弹回来，悬空时跟着转身朝右', () => {
  const f = pickUp(1, 300);
  let s = { x: 300, y: 300, vx: -2400, vy: -300 };
  const dirs = [];
  for (let i = 0; i < 3 * 60 && !s.settled; i++) {
    s = step(s, B, 1 / 60);
    dirs.push(turn(f, s.x));
  }
  const firstLeft = dirs.indexOf(-1);
  assert.ok(firstLeft === 0, '甩出去第一帧就该朝左');
  assert.ok(dirs.indexOf(1, firstLeft) > firstLeft, '撞墙弹回来该转回朝右');
  assert.strictEqual(dirs[dirs.length - 1], 1);
});

// ---------- 设置 ----------
test('设置读坏了也能用默认值', () => {
  assert.deepStrictEqual(normalize(null), { scale: 1, x: null, y: null, displayId: null, pinned: true, remindMinutes: 45, sound: true, hidden: false, followClaude: true, playful: true });
  assert.strictEqual(normalize({ followClaude: false }).followClaude, false);
  assert.strictEqual(normalize({ playful: 0 }).playful, true);
  const n = normalize({ scale: 9, remindMinutes: 17, sound: 0, x: '12.6', y: 'abc' });
  assert.strictEqual(n.scale, 2);
  assert.strictEqual(n.remindMinutes, 45);
  assert.strictEqual(n.sound, true);
  assert.strictEqual(n.x, 13);
  assert.strictEqual(n.y, null);
  assert.strictEqual(normalize({ remindMinutes: 0 }).remindMinutes, 0);
});

test('固定模式默认开，老设置文件里没有这一项也按开算，能关', () => {
  assert.strictEqual(normalize({ x: 100 }).pinned, true);
  assert.strictEqual(normalize({ pinned: false }).pinned, false);
  assert.strictEqual(normalize({ y: 0 }).y, 0);
  assert.strictEqual(normalize({ y: null }).y, null);
});

// ---------- 联动服务 ----------
test('浏览器网页发来的请求一律拒绝', () => {
  assert.strictEqual(isTrustedLocalRequest({ host: '127.0.0.1:18631' }, 18631), true);
  assert.strictEqual(isTrustedLocalRequest({}, 18631), true);
  assert.strictEqual(isTrustedLocalRequest({ host: '127.0.0.1:18631', origin: 'https://evil.example' }, 18631), false);
  assert.strictEqual(isTrustedLocalRequest({ host: '127.0.0.1:18631', 'sec-fetch-site': 'cross-site' }, 18631), false);
  assert.strictEqual(isTrustedLocalRequest({ host: 'evil.example:18631' }, 18631), false);
});

function call(port, method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: Object.assign(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}, headers || {}) }, res => {
      let t = '';
      res.on('data', c => { t += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('联动服务：收钩子、查状态、拦网页、坏 JSON', async () => {
  const got = [];
  const port = 18000 + Math.floor(Math.random() * 900);
  const srv = await new Promise((resolve, reject) => {
    const s = startServer({
      port,
      onHook: async e => { got.push(e.hook_event_name); },
      onCommand: async c => (c.cmd === 'status' ? { body: 'idle' } : {}),
      onListening: () => resolve(s),
      onError: reject
    });
  });
  try {
    assert.strictEqual((await call(port, 'POST', '/cc/hook', { hook_event_name: 'Stop' })).status, 200);
    assert.deepStrictEqual(got, ['Stop']);
    const st = await call(port, 'GET', '/status');
    assert.strictEqual(st.json.body, 'idle');
    assert.strictEqual((await call(port, 'POST', '/cc/hook', { hook_event_name: 'Stop' }, { Origin: 'https://evil.example' })).status, 403);
    assert.strictEqual((await call(port, 'POST', '/cc/hook', '{oops')).status, 400);
    assert.strictEqual((await call(port, 'GET', '/nope')).status, 404);
    assert.strictEqual((await call(port, 'GET', '/debug/state')).status, 404);
  } finally {
    srv.close();
  }
});

(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log('  ✓ ' + t.name);
    } catch (e) {
      failed++;
      console.log('  ✗ ' + t.name + '\n    ' + (e && e.stack || e).toString().split('\n').slice(0, 3).join('\n    '));
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} 通过`);
  process.exit(failed ? 1 : 0);
})();
