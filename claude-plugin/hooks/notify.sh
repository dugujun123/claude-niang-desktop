#!/bin/sh
# 把 Claude Code 的钩子事件转给桌面上的 Claude 娘（只发本机 127.0.0.1）。
# 顺带告诉她是哪个端（宿主程序、Claude Code 入口）和 Claude 进程号：
# 她按端显示「谁在干活」，靠进程号知道这个 Claude 关了没有，Claude 全关了她就下班。
# 会话开始时她要是没开着，就用桌宠留下的 launch.sh 把她叫起来。只在会话开始时叫：
# 你从菜单退出以后，同一个会话里不会再把她叫回来。
PORT="${NIANG_PET_PORT:-18631}"
# 事件内容放在变量里，不落临时文件：Claude 退出时会把还在跑的钩子一起结束，临时文件会删不掉
EVENT=$(cat)

# Claude Code 进程号：有 CLAUDE_PID 就用；没有就从父进程往上找，跳过钩子外面套的 shell
pid="${CLAUDE_PID:-}"
if [ -z "$pid" ]; then
  pid=$PPID
  for _ in 1 2 3 4; do
    name=$(ps -o comm= -p "$pid" 2>/dev/null) || break
    case "${name##*/}" in
      sh|bash|zsh|dash|-sh|-bash|-zsh) pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ') ;;
      *) break ;;
    esac
  done
fi
URL="http://127.0.0.1:${PORT}/cc/hook?pid=${pid}&entry=${CLAUDE_CODE_ENTRYPOINT:-}&app=${__CFBundleIdentifier:-}"

send() {
  printf '%s' "$EVENT" | curl -s -m 2 -o /dev/null -H 'Content-Type: application/json' --data-binary @- "$URL"
}
send
rc=$?
# 发出去了（不管她回什么）就完事；只有连不上（curl 退出码 7）才考虑叫她
[ "$rc" -eq 7 ] || exit 0
case "$EVENT" in
  *'"hook_event_name":"SessionStart"'*|*'"hook_event_name": "SessionStart"'*) ;;
  *) exit 0 ;;
esac
LAUNCH="$HOME/Library/Application Support/Claude娘桌宠/launch.sh"
[ -f "$LAUNCH" ] || exit 0
sh "$LAUNCH" >/dev/null 2>&1
n=0
while [ "$n" -lt "${NIANG_HOOK_WAIT:-30}" ]; do
  sleep 0.5
  send && exit 0
  n=$((n + 1))
  # 8 秒了还没起来（比如上一只正好在退出，新的那只抢不到单实例锁就走了）：再叫一次
  [ "$n" -eq "${NIANG_HOOK_RETRY_AT:-16}" ] && sh "$LAUNCH" >/dev/null 2>&1
done
exit 0
