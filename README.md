# Claude 娘桌宠

待在桌面上的 Claude 娘。你一打开 Claude（客户端、VS Code 一类编辑器里的 Claude Code、终端里的 Claude Code），她就自己出来；Claude 都关了，她也跟着下班。

粉丝自制，不是 Anthropic 官方出品。

Claude 干活时她捧着书看，身边挂一个状态签，写着正在看哪个文件、改哪个文件、跑什么命令，第几步、用了多久，Claude 列了待办清单就显示进度条，还写着是哪个端在干活。干完举书欢呼、叮咚一声；Claude 要你批准命令时她举卡片提醒你；压缩上下文、跑 `rm -rf`、git 回滚、测试跑通，她都有对应的表情。没活干的时候她自己玩：伸懒腰、翻翻书、坐下眯一会儿、溜达几步。坐久了还会催你起来活动。

目前只在 macOS（Apple 芯片）上测过。「跟着 Claude 开关」只有 macOS 能用：叫醒她靠的 `launch.sh` 只在 Mac 上生成。Windows 上桌宠本身和钩子联动是按能跑来写的，钩子要用到 `sh` 和 `curl`，都没实测。

## 安装

需要 Node.js 18 以上。

```bash
git clone https://github.com/dugujun123/claude-niang-desktop.git
cd claude-niang-desktop
npm install     # 会下载一个约 120MB 的 Electron，网慢要等一会
npm start       # 或者双击「启动.command」
```

菜单栏出现她的小头像，就是开起来了。Mac 上她常驻菜单栏，不占程序坞。第一次手动开一下就行，之后跟着 Claude 自己开关（见下面）。

## 接上 Claude Code

```bash
claude plugin marketplace add dugujun123/claude-niang-desktop
claude plugin install niang-desktop@niang-desktop-pet
```

装完开一个新会话就接上了，点菜单栏头像能看到「已连上：Trae 1 · 终端 1」这样按端数的会话。

插件只做一件事：把 Claude Code 的钩子事件用 curl 发到本机 `127.0.0.1:18631`，顺带告诉她是哪个端、Claude 的进程号。钩子在后台异步跑，不会拖慢 Claude。会话刚开始时她要是没开着，插件会把她叫起来。

## 跟着 Claude 开关

- **出来**：Claude Code 开新会话（终端、编辑器插件、客户端里的 Code 都算），或者 Claude 客户端启动，她没开着就自己出来。靠的是她第一次启动时写下的 `~/Library/Application Support/Claude娘桌宠/launch.sh`，所以装好后要先手动开一次。
- **下班**：她每 5 秒看一眼开着的 Claude 还在不在，一个都不剩、再等 15 秒还是没有，就说一句「Claude 都关了，我也下班啦」然后退出。等 15 秒是给 `/clear`、重开窗口这种关了马上又开的情况留的。好几个端同时开着时，关掉其中一个她不走，全关了才走。
- **你从菜单退出**：同一个会话里不会再把她叫回来，下次开新会话或者重开客户端她才出来。
- **不想要**：菜单栏关掉「跟着 Claude 开关」，她就不会自己出来，也不会自己下班。

Claude 客户端（桌面 App）不开 Code 会话、只聊天的时候没有钩子。要让她一开客户端就出来，在客户端的 MCP 配置里加一个开关哨兵（Gateway 模式的配置在 `~/Library/Application Support/Claude-3p/claude_desktop_config.json`，普通模式在 `~/Library/Application Support/Claude/claude_desktop_config.json`），改完 Cmd+Q 重开客户端：

```json
"mcpServers": {
  "niang-desktop": { "command": "/usr/local/bin/node", "args": ["<克隆下来的目录>/bin/anchor.cjs"] }
}
```

哨兵不提供任何工具，不占 Claude 的上下文：客户端启动时把她叫出来、向她报到，客户端退出时哨兵跟着关掉，她就知道客户端关了。

## 她会做什么

| Claude Code 里发生的事 | Claude 娘的反应 |
|---|---|
| 开了个新会话 | 「又偷偷来用我了？」 |
| 你发了消息 | 换成捧书看；隔久了会说「哼，就帮你这一次」 |
| 要跑 `rm -rf` | 「这个 rm 我不敢跑」 |
| `git reset --hard`、`git restore`、`git checkout --` | 「git 回滚！」 |
| 要你批准权限 | 举卡片「允许我执行吗？」，响提示音 |
| 压缩上下文 | 「先 compact 一下」 |
| 测试跑通了 | 跳起来「测试全绿」 |
| 一轮干了 4 分钟还没完 | 「别催，在跑了」，之后每 6 分钟一次 |
| 干活的每一步 | 身边状态签换成这一步在干什么（看 / 改 / 写哪个文件、跑什么命令、搜什么、查什么网页、派了什么助手），小字写哪个端、哪个项目、第几步、用了多久 |
| Claude 列了待办清单 | 状态签显示清单上正在做的那一项和进度条，比如「清单 2/5」 |
| 弹出批准框 | 状态签变黄「等你批准 Bash」；批准框弹出后你动过电脑就当你处理了，签换回那一步在干的事；被拒就回到「在想…」 |
| 你按 Esc 打断 | 正在跑的工具被打断，她马上放下书；没在跑工具时被打断，等 Claude 那边「等你输入」的提醒来了再放下（约 1 分钟） |
| 干完了 | 举书欢呼、叮咚；改过文件就说「改完了，看 diff」，带文件数、哪个端和项目名；状态签变绿，写用时、步数、改了几个文件，6 秒后收起 |
| 你按 Esc 打断后重新说 | 「被 Esc 了」 |
| 请求出错停下 | 「出错停下了」 |
| 干完等你回话等了一分钟 | 「人呢？到你了」 |
| 5 分钟没动静：没有会话在干活，你也没点她、拖她 | 屈膝坐下打盹；有新动静、点她、拖她就醒 |

同时开好几个会话也行，不管在哪个端：哪个会话干完她就为哪个欢呼，还有会话在干活她就接着看书；状态签显示最近有动静的那个，另外几个记成「+1 在忙」。

认端靠钩子从 Claude Code 继承的环境变量：宿主程序（`__CFBundleIdentifier`）和 Claude Code 入口（`CLAUDE_CODE_ENTRYPOINT`）。客户端显示「客户端」，Trae、VS Code、Cursor 显示编辑器名字，Terminal、iTerm、Warp 这些显示「终端」。插件升级前就开着的会话认不出端，显示「Claude Code」，重开一下就好。

不开 Claude Code 也能看一遍：菜单栏点「演示一遍联动」。

## 怎么玩

- 拖着她走：拎起来时她两脚悬空，往哪边拖就朝哪边，松手屈膝落地，停在那儿，下次打开还在原地
- 想要她松手掉下去、能甩着玩：菜单栏头像里关掉「固定在松手的位置」。关掉后往外一甩她会飞出去，撞墙弹回来会转身，落地弹两下
- 点她一下，随机说一句话
- 鼠标放在她身上滚滚轮，调大小
- 没活干的时候她每隔十几秒到半分多钟自己做点什么：伸懒腰、翻翻书、坐下眯一会儿、蹦一下、举书乐一下、自言自语，没固定位置时还会沿着屏幕底溜达几步。不想要就在菜单栏关掉「没事时自己玩」
- 菜单栏头像：哪几个端连着、正在干什么、大小、休息提醒、跟着 Claude 开关、没事时自己玩、固定在松手的位置、提示音、藏起来、回到屏幕右下角、退出

休息提醒默认每 45 分钟一次，只算你坐在电脑前的时间：离开超过 5 分钟就当休息过了，重新计时。

## 命令行

桌宠开着的时候：

```bash
node bin/niang.cjs status                  # 看连了几个会话
node bin/niang.cjs say "你好呀" --pose 07   # 让她说句话，pose 是 01 到 16
node bin/niang.cjs react done              # done / help / working / idle / doze
node bin/niang.cjs react doze              # 不等 5 分钟，现在就坐下打盹
node bin/niang.cjs demo                    # 用假事件把联动演示一遍
```

## 隐私

- 只监听本机 `127.0.0.1:18631`，别的电脑连不上；浏览器网页发来的请求一律拒绝
- 不联网，不存 Claude Code 的任何内容
- 设置存在 `~/Library/Application Support/Claude娘桌宠/settings.json`，叫醒她用的启动脚本 `launch.sh` 也在这个目录
- 插件发给她的只有钩子事件本身、是哪个端、Claude 的进程号，都只发到本机
- 端口被占用时，用环境变量 `NIANG_PET_PORT` 换一个，桌宠和 Claude Code 两边都要设

## 开发

```bash
npm test                     # 逻辑部分的测试
python3 tools/build_assets.py  # 从原图重新生成 assets/（原图不在仓库里，仓库里放的是生成好的素材）
python3 tools/build_assets.py new   # 只重做 Codex 新画的那几帧（坐下打盹、伸懒腰、悬空、落地）
NIANG_DOZE_AFTER_MS=20000 npm start  # 打盹等待改成 20 秒，调动画时用
NIANG_DEBUG=1 NIANG_PET_PORT=18632 NIANG_USER_DATA=/tmp/niang-test npm start  # 另开一只测试用的，端口、设置都和正在用的那只分开
NIANG_TRACE=/tmp/niang-trace.txt npm start  # 把启动的几个关键点记到文件里，查启动卡住用
```

坐下打盹的两张过渡帧各停多久，在 `pet.js` 开头的 `SIT_DOWN` 里改。

## 许可

代码 MIT。Claude 娘的图片与 [claude-niang-stickers](https://github.com/dugujun123/claude-niang-stickers) 一样，用 CC BY-NC 4.0，不可商用。

## 其他作品

- [claude-pet](https://github.com/dugujun123/claude-pet)：Claude 娘侧边宠物，待在 Claude Code 侧边
- [claude-niang-stickers](https://github.com/dugujun123/claude-niang-stickers)：Claude 娘表情包 16 张
- [claude-baton](https://github.com/dugujun123/claude-baton)：主模型用不了时，把会话交给后台另一个 Agent 接着干
