#!/usr/bin/env node
'use strict';
// 命令行控制桌宠（桌宠要先开着）
//   node bin/niang.cjs status
//   node bin/niang.cjs say "你好呀" [--pose 07] [--sub 小字]
//   node bin/niang.cjs react done|help|working|idle|doze
//   node bin/niang.cjs demo          把各种联动反应演示一遍
const http = require('http');
const { runDemo } = require('../lib/demo.cjs');

const PORT = Number(process.env.NIANG_PET_PORT) || 18631;

function request(method, path, payload) {
  return new Promise((resolve, reject) => {
    const data = payload ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
    const req = http.request({
      hostname: '127.0.0.1', port: PORT, path, method, timeout: 5000,
      headers: data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {}
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('连不上桌宠，先把 Claude 娘桌宠打开')));
    if (data) req.write(data);
    req.end();
  });
}

function flags(rest) {
  const out = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out[a.slice(2)] = next; i++; } else out[a.slice(2)] = true;
    } else out._.push(a);
  }
  return out;
}

(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const f = flags(rest);
  let res;
  if (cmd === 'status') res = await request('GET', '/status');
  else if (cmd === 'say') res = await request('POST', '/say', { text: f._.join(' '), pose: f.pose, sub: f.sub });
  else if (cmd === 'react') res = await request('POST', '/react', { kind: f._[0] });
  else if (cmd === 'demo') {
    await runDemo(async ev => {
      const r = await request('POST', '/cc/hook', ev);
      console.log(ev.hook_event_name.padEnd(18), r.status);
    });
    return;
  } else {
    console.error('用法：node bin/niang.cjs <status | say 文字 | react done|help|working|idle|doze | demo>');
    process.exit(1);
  }
  console.log(res.body);
  process.exit(res.status >= 200 && res.status < 300 ? 0 : 1);
})().catch(err => {
  console.error(err.message || String(err));
  process.exit(1);
});
