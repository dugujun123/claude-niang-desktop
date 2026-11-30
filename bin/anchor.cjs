#!/usr/bin/env node
'use strict';
// Claude 客户端的开关哨兵。
// 配在客户端的 claude_desktop_config.json 里当一个 MCP 服务：客户端一启动就把它拉起来，退出时把它关掉。
// 它起来时，桌宠没开着就用 launch.sh 把她叫出来，然后向桌宠报到（自己的进程号）；
// 客户端退出、它跟着没了，桌宠看它不在了，就知道客户端关了。
// 不提供任何工具，不占 Claude 的上下文；只回 MCP 的握手和空列表。
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = Number(process.env.NIANG_PET_PORT) || 18631;
const CLIENT = process.env.NIANG_CLIENT || '客户端';
const LAUNCH = process.env.NIANG_LAUNCH || path.join(os.homedir(), 'Library/Application Support/Claude娘桌宠/launch.sh');
const VERSION = '0.2.0';

// ---------- 报到 ----------
function post(p, body) {
  return new Promise(resolve => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: p, method: 'POST', timeout: 2000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length }
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode === 200 ? 'ok' : 'bad')); });
    req.on('error', e => resolve(e.code === 'ECONNREFUSED' ? 'down' : 'bad'));
    req.on('timeout', () => req.destroy());
    req.end(data);
  });
}

const report = () => post('/anchor', { pid: process.pid, client: CLIENT });

async function start() {
  let r = await report();
  if (r === 'down' && process.platform === 'darwin') {
    try { spawn('/bin/sh', [LAUNCH], { stdio: 'ignore', detached: true }).unref(); } catch {}
    for (let i = 0; i < 40 && r !== 'ok'; i++) {
      await new Promise(res => setTimeout(res, 500));
      r = await report();
      // 8 秒还没起来（比如上一只正好在退出）：再叫一次
      if (i === 15 && r !== 'ok') try { spawn('/bin/sh', [LAUNCH], { stdio: 'ignore', detached: true }).unref(); } catch {}
    }
  }
  // 每半分钟再报一次：桌宠中途被重开过，也能重新认出客户端还开着（她被你从菜单退出了，这里不会再叫她）
  setInterval(report, 30 * 1000).unref();
}

// ---------- MCP：只回握手和空列表 ----------
function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function onMessage(m) {
  if (!m || typeof m !== 'object' || m.id === undefined || m.id === null) return; // 通知不用回
  switch (m.method) {
    case 'initialize':
      return reply(m.id, {
        protocolVersion: (m.params && m.params.protocolVersion) || '2025-06-18',
        capabilities: {},
        serverInfo: { name: 'niang-desktop', version: VERSION },
        instructions: 'Claude 娘桌宠的开关哨兵，没有工具，不用理它。'
      });
    case 'ping': return reply(m.id, {});
    case 'tools/list': return reply(m.id, { tools: [] });
    case 'prompts/list': return reply(m.id, { prompts: [] });
    case 'resources/list': return reply(m.id, { resources: [] });
    case 'resources/templates/list': return reply(m.id, { resourceTemplates: [] });
    default:
      return process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try { onMessage(JSON.parse(line)); } catch {}
  }
});
// 客户端退出：标准输入断了，跟着走
process.stdin.on('end', () => process.exit(0));
process.stdin.on('error', () => process.exit(0));

start();
