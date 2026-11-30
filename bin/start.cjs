#!/usr/bin/env node
'use strict';
// 启动桌宠。先去掉 ELECTRON_RUN_AS_NODE：从 VS Code 之类的 Electron 程序里开的终端会带着它，
// 带着它启动，Electron 会被当成普通 Node 跑，桌宠就起不来。
const { spawn } = require('child_process');
const path = require('path');

const electron = require('electron'); // 在 Node 里 require 得到的是 Electron 程序的路径
const env = Object.assign({}, process.env);
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, [path.join(__dirname, '..')], { env, stdio: 'inherit', windowsHide: false });
child.on('exit', code => process.exit(code == null ? 0 : code));
child.on('error', err => {
  console.error('启动失败：' + err.message);
  process.exit(1);
});
