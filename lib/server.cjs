'use strict';
// 本机联动服务，只监听 127.0.0.1。
//   POST /cc/hook   Claude Code 钩子把事件 JSON 原样发过来
//   GET  /status    看桌宠在不在、连了几个会话
//   POST /say       {"text":"…","pose":"01","sub":"…"} 让她说句话
//   POST /react     {"kind":"done|help|working|idle|doze"} 手动触发
//   POST /anchor    {"pid":123,"client":"客户端"} Claude 客户端的开关哨兵来报到（bin/anchor.cjs）
// /cc/hook 的查询参数 pid、entry、app 是插件从钩子环境里带来的：Claude 进程号、入口、宿主程序
// 浏览器网页发来的请求一律拒绝（带 Origin、跨站的 Sec-Fetch-Site，或 Host 不是本机），
// 防止随便打开的网页往这里乱发。
const http = require('http');

const MAX_BODY = 8 * 1024 * 1024; // Write 工具的事件会带整份文件内容，放宽一些

function isTrustedLocalRequest(headers, port) {
  const h = headers || {};
  if (h.origin) return false;
  const site = String(h['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'none') return false;
  const host = String(h.host || '').toLowerCase();
  if (host) {
    const ok = ['127.0.0.1', 'localhost', '[::1]'].some(n => host === n || host === `${n}:${port}`);
    if (!ok) return false;
  }
  return true;
}

function startServer({ port, onHook, onCommand, onDebug, onListening, onError, log = () => {} }) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', c => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c); else tooBig = true;
    });
    req.on('end', async () => {
      const send = (code, obj) => {
        res.statusCode = code;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(obj));
      };
      if (!isTrustedLocalRequest(req.headers, port)) return send(403, { ok: false, error: 'browser requests are not accepted' });
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { return send(400, { ok: false }); }
      if (tooBig) return send(413, { ok: false, error: 'too large' });
      const text = Buffer.concat(chunks).toString('utf8');
      let json = {};
      if (text) {
        try { json = JSON.parse(text); } catch { if (req.method === 'POST') return send(400, { ok: false, error: 'bad json' }); }
      }
      try {
        const p = url.pathname.replace(/\/+$/, '') || '/';
        if (p === '/cc/hook' && req.method === 'POST') {
          await onHook(json, { pid: url.searchParams.get('pid'), entry: url.searchParams.get('entry'), app: url.searchParams.get('app') });
          return send(200, { ok: true });
        }
        if (p === '/status') return send(200, Object.assign({ ok: true }, await onCommand({ cmd: 'status' })));
        if (p === '/say' && req.method === 'POST') return send(200, Object.assign({ ok: true }, await onCommand(Object.assign({}, json, { cmd: 'say' }))));
        if (p === '/react' && req.method === 'POST') return send(200, Object.assign({ ok: true }, await onCommand(Object.assign({}, json, { cmd: 'react' }))));
        if (p === '/anchor' && req.method === 'POST') return send(200, Object.assign({ ok: true }, await onCommand(Object.assign({}, json, { cmd: 'anchor' }))));
        if (onDebug && p.startsWith('/debug/')) return send(200, Object.assign({ ok: true }, await onDebug(p, url.searchParams, json)));
        return send(404, { ok: false, usage: 'POST /cc/hook | GET /status | POST /say | POST /react | POST /anchor' });
      } catch (e) {
        log('联动请求出错：' + (e && e.message || e));
        return send(500, { ok: false, error: String(e && e.message || e) });
      }
    });
  });
  server.on('error', e => { log('联动服务出错：' + e.message); if (onError) onError(e); });
  server.listen(port, '127.0.0.1', () => { log(`联动服务就绪 http://127.0.0.1:${port}`); if (onListening) onListening(); });
  return { close: () => { try { server.close(); } catch {} }, server };
}

module.exports = { startServer, isTrustedLocalRequest };
