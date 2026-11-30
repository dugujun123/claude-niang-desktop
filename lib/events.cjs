'use strict';
// 把 Claude Code 钩子发来的事件翻译成 Claude 娘的反应。纯逻辑，不碰 Electron，方便单测。
//
// 反应的格式：{ body, anim, sound, bubble }
//   body   本体状态：'idle' 待机 | 'working' 看书 | 'done' 举书欢呼 | null 不变
//   anim   一次性动作：'hop' | 'jump' | 'shake' | 'squash' | null
//   sound  提示音：'done' | 'ping' | null
//   bubble 气泡：{ pose, text, sub, ttl } | null
//
// 另外记着每个会话是哪个端（客户端 / 编辑器 / 终端）、Claude 进程号、这一轮正在干什么、走到第几步，
// status() 给身边的状态签用，prune() 把已经关掉的 Claude 从列表里去掉。
const path = require('path');
const { POSES } = require('./lines.cjs');
const { clientLabel } = require('./clients.cjs');

const RM_RE = /(^|[\s;&|(])rm\s+(-[a-zA-Z]*[rRf][a-zA-Z]*)/;
const GIT_UNDO_RE = /\bgit\s+(reset\s+--hard|revert\b|restore\b|checkout\s+(\S+\s+)?--\s|clean\s+-[a-zA-Z]*f|stash\s+drop)/;
const TEST_RE = /\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b|\bnpx\s+(jest|vitest|mocha)\b|\b(pytest|jest|vitest|mocha)\b|\bgo\s+test\b|\bcargo\s+test\b|\bmvn\b.*\btest\b|\bgradlew?\b.*\btest\b|\bnode\s+(--test\b|\S*test\S*\.[cm]?js\b)/;
const FAIL_RE = /\b[1-9]\d*\s+(failed|failing|failures?|errors?)\b|\bFAIL(ED)?\b|✗|✖|AssertionError|Traceback \(most recent call last\)/;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

const MIN = 60 * 1000;
const DEFAULTS = {
  promptBubbleGapMs: 10 * MIN, // 「哼，就帮你这一次」最多 10 分钟说一次
  longRunMs: 4 * MIN,          // 一轮干活超过 4 分钟开始冒「别催，在跑了」
  longRunGapMs: 6 * MIN,       // 之后每 6 分钟一次
  staleMs: 15 * MIN,           // 15 分钟没动静、也没有工具在跑，当作这一轮已经停了（多半被 Esc 打断）
  staleWithToolMs: 60 * MIN,   // 有工具还在跑（比如长时间编译），放宽到 60 分钟
  forgetIdleMs: 6 * 60 * MIN,  // 6 小时没动静的会话从列表里删掉
  greetGapMs: 30 * 1000,
  rmGapMs: 60 * 1000,
  doneShowMs: 6000             // 干完后状态签上的总结留多久，和举书欢呼一样长
};

function project(cwd) {
  return cwd ? path.basename(String(cwd).replace(/[\\/]+$/, '')) : '';
}

function short(s, n = 36) {
  const line = String(s || '').split('\n')[0].trim();
  return line.length > n ? line.slice(0, n - 1) + '…' : line;
}

// ---------- 这一轮正在干什么 ----------
const THINK = { kind: 'think', text: '在想…' };

function base(p) {
  return p ? path.basename(String(p)) : '';
}

function host(u) {
  try { return new URL(String(u)).hostname.replace(/^www\./, ''); } catch { return short(u, 20); }
}

/** 一次工具调用翻成一句「在干什么」。kind 决定状态签的图标和颜色。 */
function describeTool(tool, input) {
  const t = String(tool || '');
  const i = input && typeof input === 'object' ? input : {};
  const say = (kind, verb, obj) => ({ kind, text: obj ? `${verb} ${obj}` : verb });
  switch (t) {
    case 'Read': return say('read', '看', base(i.file_path));
    case 'Edit':
    case 'MultiEdit': return say('edit', '改', base(i.file_path));
    case 'Write': return say('edit', '写', base(i.file_path));
    case 'NotebookEdit': return say('edit', '改', base(i.notebook_path));
    case 'Bash': return i.description ? { kind: 'run', text: short(i.description, 22) } : say('run', '跑', short(i.command, 22)); // 说明里自带动词
    case 'BashOutput':
    case 'KillShell': return say('run', '看命令输出');
    case 'Grep': return say('search', '搜', short(i.pattern, 20));
    case 'Glob': return say('search', '找文件', short(i.pattern, 18));
    case 'WebSearch': return say('web', '查', short(i.query, 20));
    case 'WebFetch': return say('web', '读网页', host(i.url));
    case 'Task':
    case 'Agent': return { kind: 'agent', text: `派助手：${short(i.description || i.subagent_type || '帮忙', 18)}` };
    case 'TodoWrite': return say('plan', '排计划');
    case 'Skill': return say('skill', '用技能', short(i.skill || i.command, 18));
    case 'AskUserQuestion': return say('wait', '在问你问题');
    case 'ExitPlanMode': return say('wait', '等你看计划');
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(t);
      if (m) return say('tool', '用', `${short(m[1], 12)} · ${short(m[2], 14)}`);
      return say('tool', '用', short(t, 20));
    }
  }
}

/** TodoWrite 的清单：做完几项、一共几项、正在做哪项。 */
function todoProgress(todos) {
  if (!Array.isArray(todos) || !todos.length) return null;
  const done = todos.filter(t => t && t.status === 'completed').length;
  const cur = todos.find(t => t && t.status === 'in_progress');
  return { done, total: todos.length, current: cur ? short(cur.activeForm || cur.content, 24) : '' };
}

function toPid(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 1 ? n : 0;
}

function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch { return ''; }
}

function join(...parts) {
  return parts.filter(Boolean).join(' · ');
}

function B(pose, text, sub, ttl) {
  return { pose, text: text || POSES[pose] || '', sub: sub || '', ttl: ttl || 7000 };
}

function R(x) {
  return Object.assign({ body: null, anim: null, sound: null, bubble: null }, x);
}

class SessionTracker {
  constructor(opts = {}) {
    this.o = Object.assign({}, DEFAULTS, opts);
    this.sessions = new Map();
    this.lastGreet = -Infinity;
  }

  _session(ev, now, meta) {
    const id = String(ev.session_id || 'default');
    let s = this.sessions.get(id);
    if (!s) {
      s = {
        id, cwd: '', working: false, since: 0, last: now, pending: 0,
        edited: new Set(), testsPassed: false,
        lastPromptBubble: -Infinity, nextNudge: Infinity, lastRm: -Infinity, interruptedAt: -Infinity,
        pid: 0, client: '', demo: /^demo/.test(id), turn: null, lastTurn: null
      };
      this.sessions.set(id, s);
    }
    if (ev.cwd) s.cwd = String(ev.cwd);
    const pid = toPid(meta.pid);
    if (pid) s.pid = pid;
    const client = clientLabel(meta.entry, meta.app);
    if (client) s.client = client;
    s.last = now;
    return s;
  }

  _startTurn(s, now) {
    s.working = true;
    s.since = now;
    s.pending = 0;
    s.edited.clear();
    s.testsPassed = false;
    s.nextNudge = now + this.o.longRunMs;
    s.turn = { start: now, steps: 0, act: THINK, todos: null, waitSince: 0, prevAct: null };
  }

  // quiet：被打断、没干完，不在状态签上给总结
  _endTurn(s, now, error, quiet) {
    const t = s.turn || { start: s.since || now, steps: 0 };
    if (!quiet) s.lastTurn = { start: t.start, end: now, steps: t.steps, files: s.edited.size, error: !!error };
    s.turn = null;
    s.working = false;
    s.pending = 0;
    s.nextNudge = Infinity;
  }

  anyWorking() {
    for (const s of this.sessions.values()) if (s.working) return true;
    return false;
  }

  summary() {
    let working = 0;
    for (const s of this.sessions.values()) if (s.working) working++;
    return { sessions: this.sessions.size, working };
  }

  /** 处理一条钩子事件，返回反应或 null。meta：{ pid, entry, app }，插件从钩子环境里带过来的。 */
  handle(ev, now = Date.now(), meta = {}) {
    if (!ev || typeof ev !== 'object') return null;
    const name = String(ev.hook_event_name || '');
    if (!name) return null;

    if (name === 'SessionEnd') {
      this.sessions.delete(String(ev.session_id || 'default'));
      return R({ body: this.anyWorking() ? 'working' : 'idle' });
    }

    const s = this._session(ev, now, meta || {});
    const p = project(s.cwd);
    const where = join(s.client, p); // 气泡小字：哪个端 · 哪个项目

    switch (name) {
      case 'SessionStart': {
        if (ev.source === 'compact') return null;
        s.working = false;
        s.turn = null;
        if (now - this.lastGreet < this.o.greetGapMs) return null;
        this.lastGreet = now;
        return R({ anim: 'hop', bubble: B('07', null, join(s.client, p && `项目：${p}`)) });
      }

      case 'UserPromptSubmit': {
        // 上一轮没等到 Stop 又来了新消息，或者上一轮是被 Esc 打断收掉的：重新说的
        const interrupted = s.working || now - s.interruptedAt < 10 * MIN;
        s.interruptedAt = -Infinity;
        this._startTurn(s, now);
        if (interrupted) return R({ body: 'working', anim: 'shake', bubble: B('11', null, '行吧，重新来') });
        if (now - s.lastPromptBubble >= this.o.promptBubbleGapMs) {
          s.lastPromptBubble = now;
          return R({ body: 'working', anim: 'hop', bubble: B('08', null, where) });
        }
        return R({ body: 'working' });
      }

      case 'PreToolUse': {
        if (!s.working) this._startTurn(s, now);
        s.pending++;
        const tool = String(ev.tool_name || '');
        const input = ev.tool_input || {};
        if (EDIT_TOOLS.has(tool)) {
          s.edited.add(String(input.file_path || input.notebook_path || input.path || `#${s.edited.size}`));
        }
        s.turn.act = describeTool(tool, input);
        if (tool === 'TodoWrite') {
          const td = todoProgress(input.todos);
          if (td) {
            s.turn.todos = td;
            if (td.current) s.turn.act = { kind: 'plan', text: td.current };
          }
        }
        if (tool === 'Bash') {
          const cmd = String(input.command || '');
          if (RM_RE.test(cmd) && now - s.lastRm >= this.o.rmGapMs) {
            s.lastRm = now;
            return R({ body: 'working', anim: 'shake', bubble: B('10', null, short(cmd)) });
          }
          if (GIT_UNDO_RE.test(cmd)) {
            return R({ body: 'working', anim: 'shake', bubble: B('14', null, short(cmd)) });
          }
        }
        return R({ body: 'working' });
      }

      case 'PostToolUse':
      case 'PostToolUseFailure': {
        s.pending = Math.max(0, s.pending - 1);
        // 你按 Esc 把工具打断了：这一轮到此为止（被打断不会有 Stop）
        if (name === 'PostToolUseFailure' && ev.is_interrupt === true && s.working) {
          this._endTurn(s, now, false, true);
          s.interruptedAt = now;
          return R({ body: this.anyWorking() ? 'working' : 'idle' });
        }
        if (s.turn) {
          s.turn.steps++;
          s.turn.act = THINK;
          s.turn.waitSince = 0;
        }
        if (name !== 'PostToolUse' || ev.tool_name !== 'Bash') return null;
        const cmd = String((ev.tool_input || {}).command || '');
        if (!TEST_RE.test(cmd)) return null;
        const resp = ev.tool_response;
        const out = asText(resp);
        const failed = FAIL_RE.test(out)
          || /"(exit_?code|exitCode|returnCode)"\s*:\s*[1-9]/.test(out)
          || !!(resp && typeof resp === 'object' && resp.interrupted);
        if (failed) return null;
        s.testsPassed = true;
        return R({ anim: 'jump', bubble: B('15', null, join(short(cmd, 24), p)) });
      }

      case 'Notification': {
        const msg = String(ev.message || '');
        const type = ev.notification_type
          || (/permission/i.test(msg) ? 'permission_prompt' : /waiting for your input/i.test(msg) ? 'idle_prompt' : '');
        if (type === 'permission_prompt') {
          const m = /\buse\s+([A-Za-z_][\w.:-]*)/.exec(msg);
          if (s.turn) {
            if (s.turn.act.kind !== 'wait') s.turn.prevAct = s.turn.act; // 批准以后要接着显示的那一步
            s.turn.act = { kind: 'wait', text: m ? `等你批准 ${short(m[1], 16)}` : '等你批准' };
            s.turn.waitSince = now;
          }
          return R({ anim: 'shake', sound: 'ping', bubble: B('09', null, join(m ? `要用 ${m[1]}，等你点头` : '等你点头', where), 20000) });
        }
        if (type === 'idle_prompt') {
          // 等你输入满一分钟了：还挂着「在干活」的，多半是被 Esc 打断的（打断不会有 Stop），收掉
          const was = s.working;
          if (was) {
            this._endTurn(s, now, false, true);
            s.interruptedAt = now;
          }
          return R({ body: was ? (this.anyWorking() ? 'working' : 'idle') : null, anim: 'hop', bubble: B('07', '人呢？到你了', where, 10000) });
        }
        if (type === 'elicitation_dialog') {
          if (s.turn) s.turn.act = { kind: 'wait', text: '等你填点东西' };
          return R({ anim: 'shake', sound: 'ping', bubble: B('09', '要你填点东西', where, 20000) });
        }
        return null;
      }

      case 'PermissionDenied':
        // 批准被拒（你点了拒绝，或者自动模式拦下了）：Claude 接着想下一步
        if (s.turn) {
          s.turn.act = THINK;
          s.turn.waitSince = 0;
          s.turn.prevAct = null;
        }
        return null;

      case 'PreCompact':
        if (s.turn) s.turn.act = { kind: 'compact', text: '压缩上下文' };
        return R({ body: 'working', anim: 'squash', bubble: B('12', null, ev.trigger === 'manual' ? '手动压缩上下文' : '上下文满了，自动压缩') });

      case 'Stop': {
        const n = s.edited.size;
        const tests = s.testsPassed;
        this._endTurn(s, now, false);
        s.edited.clear();
        s.testsPassed = false;
        const bubble = n
          ? B('16', null, join(`改了 ${n} 个文件${tests ? '，测试全绿' : ''}`, where), 9000)
          : B('01', '好啦，到你了', where, 7000);
        return R({ body: 'done', anim: 'jump', sound: 'done', bubble });
      }

      case 'StopFailure': {
        this._endTurn(s, now, true);
        const why = short(asText(ev.error || ev.error_type || ev.reason || ''), 30);
        return R({ body: this.anyWorking() ? 'working' : 'idle', anim: 'shake', sound: 'ping', bubble: B('05', '出错停下了', join(why, where), 10000) });
      }

      default:
        return null;
    }
  }

  /** 定时调用：长时间干活时冒泡，久没动静的会话收尾。返回反应数组。 */
  tick(now = Date.now()) {
    const out = [];
    for (const s of [...this.sessions.values()]) {
      if (!s.working) {
        // 带进程号的会话开着多久都算开着（关没关由 prune() 看进程）；没进程号的（旧版插件）只能靠超时清掉
        if (!s.pid && now - s.last > this.o.forgetIdleMs) this.sessions.delete(s.id);
        continue;
      }
      const limit = s.pending > 0 ? this.o.staleWithToolMs : this.o.staleMs;
      if (now - s.last > limit) {
        s.working = false;
        s.pending = 0;
        s.nextNudge = Infinity;
        s.turn = null;
        out.push(R({ body: this.anyWorking() ? 'working' : 'idle' }));
        continue;
      }
      if (now >= s.nextNudge) {
        s.nextNudge = now + this.o.longRunGapMs;
        const m = Math.floor((now - s.since) / MIN);
        out.push(R({ anim: 'hop', bubble: B('13', null, join(`已经 ${m} 分钟了`, s.client, project(s.cwd))) }));
      }
    }
    return out;
  }

  /** 状态签显示什么：最近有动静、正在干活的那个会话；都没在干活时，刚干完的给个总结；否则 null。 */
  status(now = Date.now()) {
    // 在等你批准的排最前（别被别的端的动静盖住），其余按最近有动静排
    const waiting = s => (s.turn && s.turn.act && s.turn.act.kind === 'wait' ? 1 : 0);
    const busy = [...this.sessions.values()].filter(s => s.working).sort((a, b) => waiting(b) - waiting(a) || b.last - a.last);
    if (busy.length) {
      const s = busy[0];
      const t = s.turn || { start: s.since || now, steps: 0, act: THINK, todos: null };
      let act = t.act || THINK;
      // 两步之间在想的时候，有清单就亮出清单上正在做的那一项
      if (act.kind === 'think' && t.todos && t.todos.current) act = { kind: 'plan', text: t.todos.current };
      return { kind: act.kind, text: act.text, client: s.client, project: project(s.cwd), since: t.start, steps: t.steps, todos: t.todos, others: busy.length - 1 };
    }
    let last = null;
    for (const s of this.sessions.values()) {
      if (s.lastTurn && now - s.lastTurn.end < this.o.doneShowMs && (!last || s.lastTurn.end > last.lastTurn.end)) last = s;
    }
    if (!last) return null;
    const l = last.lastTurn;
    return {
      kind: l.error ? 'error' : 'done', text: l.error ? '出错停下了' : '干完了', client: last.client, project: project(last.cwd),
      since: l.start, until: l.end, steps: l.steps, files: l.files, todos: null, others: 0
    };
  }

  /** 批准框弹出以后你动过电脑（idleSec 比已经等的秒数短），多半已经点过了：签上换回那一步本来在干的事。
   *  钩子里没有「批准了」这个事件，只有「被拒了」，所以只能这样看。返回有没有变化。 */
  resolveWaits(now, idleSec) {
    let changed = false;
    for (const s of this.sessions.values()) {
      const t = s.turn;
      if (!s.working || !t || !t.waitSince || t.act.kind !== 'wait') continue;
      if ((now - t.waitSince) / 1000 > idleSec + 1) {
        t.act = t.prevAct || THINK;
        t.waitSince = 0;
        t.prevAct = null;
        changed = true;
      }
    }
    return changed;
  }

  /** 去掉 Claude 进程已经不在的会话（alive(pid) 说了算），返回去掉了几个。没带进程号的会话只能等 SessionEnd 或超时。 */
  prune(alive) {
    let n = 0;
    for (const s of [...this.sessions.values()]) {
      if (s.pid && !alive(s.pid)) {
        this.sessions.delete(s.id);
        n++;
      }
    }
    return n;
  }

  /** 还开着的真会话有几个（演示用的假会话不算）。 */
  liveCount() {
    let n = 0;
    for (const s of this.sessions.values()) if (!s.demo) n++;
    return n;
  }

  /** 按端数会话：[{ client, sessions, working }]。 */
  clients() {
    const m = new Map();
    for (const s of this.sessions.values()) {
      if (s.demo) continue;
      const k = s.client || 'Claude Code';
      const c = m.get(k) || { client: k, sessions: 0, working: 0 };
      c.sessions++;
      if (s.working) c.working++;
      m.set(k, c);
    }
    return [...m.values()];
  }
}

module.exports = { SessionTracker, RM_RE, GIT_UNDO_RE, TEST_RE, FAIL_RE, project, describeTool, todoProgress };
