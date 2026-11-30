#!/bin/bash
# 双击启动 Claude 娘桌宠（第一次会先装依赖，约 2 分钟）
cd "$(dirname "$0")"
[ -x node_modules/.bin/electron ] || npm install
nohup npm start >/dev/null 2>&1 &
sleep 1
exit 0
