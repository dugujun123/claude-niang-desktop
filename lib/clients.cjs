'use strict';
// 认出钩子事件是从哪个 Claude 端来的：Claude 客户端、编辑器里的 Claude Code 插件、终端。
// 依据是钩子进程从 Claude Code 继承下来的两个环境变量（插件的 notify.sh 原样转过来）：
//   __CFBundleIdentifier    宿主程序，例如 com.trae.app、com.apple.Terminal、com.anthropic.claudefordesktop
//   CLAUDE_CODE_ENTRYPOINT  Claude Code 的入口，例如 claude-vscode、cli、claude-desktop-3p
const APPS = {
  'com.anthropic.claudefordesktop': '客户端',
  'com.trae.app': 'Trae',
  'com.microsoft.VSCode': 'VS Code',
  'com.microsoft.VSCodeInsiders': 'VS Code',
  'com.vscodium': 'VSCodium',
  'com.todesktop.230313mzl4w4u92': 'Cursor',
  'com.exafunction.windsurf': 'Windsurf',
  'com.apple.dt.Xcode': 'Xcode',
  'com.apple.Terminal': '终端',
  'com.googlecode.iterm2': '终端',
  'dev.warp.Warp-Stable': '终端',
  'com.mitchellh.ghostty': '终端',
  'net.kovidgoyal.kitty': '终端',
  'org.alacritty': '终端',
  'com.github.wez.wezterm': '终端',
  'co.zeit.hyper': '终端'
};

/** 返回这个端的叫法，认不出来返回空串。 */
function clientLabel(entry, app) {
  const e = String(entry || '');
  const a = String(app || '');
  if (APPS[a]) return APPS[a];
  if (/^claude-desktop/.test(e)) return '客户端';
  if (/^com\.jetbrains\./.test(a) || /jetbrains/.test(e)) return 'JetBrains';
  if (e === 'claude-vscode') return 'VS Code';
  if (e === 'cli') return '终端';
  if (/^sdk/.test(e)) return '脚本';
  return '';
}

module.exports = { clientLabel, APPS };
