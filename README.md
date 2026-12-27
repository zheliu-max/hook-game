# 钩住！— PVE 钩爪垂直切片 v0.6（单机先行）

斜俯视 2.5D 的物理钩爪 PVE 原型。当前是 M2 垂直切片（单机先行版）：默认入口是 30 秒单人练习；锚点自拉、完美释放、四把可切换工具已就位，房间码联机入口折叠在“实验性联机”中，暂停调优。玩法是平面 2D，画面是固定斜俯视 2.5D（梯形地面、角色/箱子高度、阴影、深度排序）。

## 在线版

**<https://hook-game-web.pages.dev>**

当前大厅默认是单人入口：打开页面后点 **“开始单人游戏”**。旧房间码联机入口放在页面底部的 **“实验性联机（房间码）”** 里，默认折叠；当前阶段先做单人内容，联机暂停调优，入口保留用于本地/朋友测试。邀请链接 `?room=xxxxx` 会自动展开这个入口并加入房间。

联机链路仍保留：Cloudflare Pages + Durable Object Worker 负责房间与信令；游戏数据走 **Ably** 低延迟中继（WebSocket 优先，遇到只允许 HTTP 的代理时自动回退 Comet/XHR）。未配置 Ably 时回退到旧的 WebRTC（P2P / TURN）+ WebSocket 链路。左下角会显示真实链路（Ably 中转 / P2P 直连 / TURN 中转 / 云端中继）和 RTT；如果主机页面被切到后台，访客端会提示“主机画面暂停”，所以主机请保持窗口在前台。

如果 Ably 连接不上，或者延迟明显高于平时，先检查本机是否开着系统代理 / VPN：有的代理会拦截 WSS，Ably 会自动改用较慢的 Comet 兜底。临时关闭代理（或给 `*.ably.net`、`*.ably.io` 加直连规则）后刷新游戏，Ably 会重新走 WebSocket。可以用 `?ably=0` 强制走旧的 P2P / TURN 链路做对比。

## 本地运行

需要 Node.js 22+、pnpm 和 Cloudflare 账号（走本地 Wrangler 时需要）。

```bash
pnpm install
pnpm build

# 终端 A：本地 Durable Object Worker
pnpm cf:dev                        # http://127.0.0.1:8787

# 终端 B：本地 Pages（页面 + Functions + /ws）
pnpm exec wrangler pages dev dist --ip 127.0.0.1 --port 8788 --do ROOM_HUB=RoomHub@hook-game
```

打开 <http://127.0.0.1:8788/>。`src/main.ts` 会相对当前域名连接 `/ws`，不需要额外环境变量。

要在本地启用 Ably，在项目根目录放一个被 Git 忽略的 `.dev.vars`：

```dotenv
ABLY_API_KEY=你的AblyAPIKey
```

生产环境用 `wrangler pages secret put ABLY_API_KEY --project-name hook-game-web` 设置。Key 只保存在服务器端；页面通过 `/config` 判断是否开启 Ably，再通过 `/ably-auth` 拿只能是当前房间频道使用的短期 Token。没有配置这个 Key 时，本地/线上会自动使用旧的 WebRTC + WebSocket 链路。

注意：Ably 当前是 MAU 计费账号时，浏览器端必须使用 `@ably/pubsub-device`，并且连接必须带 `clientId`；不要退回旧 `ably` 包，否则会报“SDK 与 MAU 计费不兼容”。

部署（使用有 Pages / Workers 权限的 Cloudflare API Token）：

```bash
pnpm build
pnpm exec wrangler deploy --config worker/wrangler.toml
pnpm exec wrangler pages deploy --branch main
```

TURN 只在 Ably 未配置 / 用 `?ably=0` 走旧链路时使用，通过 Pages 环境变量 `HF_TOKEN` 获取 Hugging Face / Cloudflare 的临时凭据；未配置时回退到 STUN，再失败则走 WebSocket 中继。

## 操作

| 输入 | 动作 |
|---|---|
| WASD | 移动 |
| 鼠标 | 瞄准 |
| 按住鼠标左键 | 抛钩；钩中后收线；钩中吊机锚点会把自己拉过去 |
| 松开鼠标左键 | 把钩中的目标甩向鼠标方向；收满后 0.15 秒内松手可完美释放 |
| 鼠标右键 | 使用当前工具：撬棍 / 长柄叉近战，射钉枪远程破壳，网枪定身 |
| Q | 切换当前工具（撬棍 → 长柄叉 → 射钉枪 → 网枪） |
| R | 射钉枪装填；其他工具时重开（联机时主机重开、客机发请求） |
| 空格 | 冲刺（短无敌帧） |
| E / F | 按住救起附近倒地队友 |

四把工具的基础参数在 `src/scene.ts` 顶部的 `WEAPON_DEFS`：

- **撬棍**：距离 65，击退约 520，冷却 0.38 秒；短、快、稳。
- **长柄叉**：距离 128，击退约 800，冷却 0.58 秒；更远、更强推离。
- **射钉枪**：距离 320，伤害 1，弹匣 6 发，R 装填；远程补最后一层硬壳。
- **网枪**：距离 280，无伤害，定身 1.4 秒；用来打断、救援和拖住怪物。

## 当前实现

- **2 人房间码联机**：创建/加入房间、邀请链接、主/客机、等待大厅、房主开始游戏。
- **主机权威**：主机跑游戏模拟；客户端预测自己的移动，远程玩家与物体插值；约 30Hz 快照。
- **远端平滑**：访客按主机快照的时间戳播放，而不是按到达时间插值；即使网络快照成批到达，远端也不会忽停忽跳。缓冲为 Ably 160ms / P2P 直连 180ms / TURN 260ms / 云端中继 340ms。
- **链路可观测**：左下角显示 Ably 中转 / P2P 直连 / TURN 中转 / 云端中继和 RTT；主机画面停止时访客端会显示暂停提示。
- **低延迟中继**：Ably 的接入点在新加坡方向，当前客户端使用支持 MAU 计费的 `@ably/pubsub-device`，每个连接有独立 `clientId`；游戏快照、移动输入和访客动作都走同一个房间频道。默认 WebSocket 优先，代理环境自动回退 Comet/XHR。Ably 启用时不并行建立 WebRTC/TURN 连接。
- **访客攻击手感**：P2 的抛钩、工具攻击和切枪先在本地立即出效果，主机仍负责命中/伤害/得分；动作带点击时位置与当前工具，主机对来访客的近战/射击有少量延迟补偿。
- **双人角色**：P1 青色、P2 蓝色；共享回收分和团队评级，各自 3 点生命、独立状态与当前工具。
- **倒地/救援**：0 血倒地，队友在范围内按住 `E`/`F` 约 1.2 秒救起；两人都倒或时间到则结束。
- **敌方仇恨**：废料怪追逐最近的未倒地玩家；被钩住时会反咬持钩者。
- **同一物体同一时间只被一个钩爪持有**；木箱和废料怪共享。
- **M2 钩爪精通**：左上方吊机锚点可钩，按住左键连续自拉；目标收满后 0.15 秒内松手触发完美释放（速度 +25%，风格分 +15）。
- **M2 多能工**：两把近战距离/击退区分明显；射钉枪可破硬壳和补刀；网枪定身但不造成伤害。
- **工具反馈**：每个工具独立 HUD 文案、近战弧线/弹道、击退、命中音效和切换音效；按 Q 会显示工具名。
- **2.5D 呈现**：梯形透视地面、透视网格、顶墙/前沿、立体角色和箱子、地面阴影、按世界 Y 深度排序。
- 30 秒倒计时、回收炉 / 撞墙 / 近战 / 射钉枪击杀、硬壳、反咬、得分、D→S 评级、结算、R 重开/装填、暂停（单机）。
- 浏览器控制台提供 `window.__hookDebug()` 和 `window.__hookScene`，便于测试/调试。

## 当前没有做

- 断线重连、匹配大厅、主机迁移、4 人模式。
- Ably 启用时的“直连 P2P 优先、失败自动切 Ably”自动择优（当前 Ably 就是游戏数据通道；`?ably=0` 可回到 P2P/TURN 旧链路）。
- M3+ 内容：新地图、更多敌人、压机/尖刺等环境机关、BOSS、波次、升级三选一、商店、分享卡。
- 正式美术、音乐、手机触屏。
- 账号、排行榜、PvP、真 3D。

## 设计备注

- 客户端：**Phaser 3 + TypeScript + Vite**；2.5D 是伪 3D 投影，不改变碰撞和物理。
- 联机：**Cloudflare Pages Functions + Durable Object Worker** 负责房间与信令，**Ably** 负责游戏数据；客户端通过 `GameSocket` 连接 `/ws`。Ably 连接失败时回退到 Cloudflare WebSocket 中继。`functions/ably-auth.js` 用服务器端的 `ABLY_API_KEY` 签发房间级短期 Token；`functions/config.js` 只暴露是否启用 Ably，不暴露 Key。
- 当前物理仍是自定义 2D 速度和阻力；暂不切 planck.js。
- 访客本地预测在移动中不做固定距离硬对齐；停下后才会温和收敛。换局用 `roundId` 强制对齐，倒地/复活/受伤等高延迟下方才允许直接校正，避免远程网络下出现瞬移。
- 主要游戏参数在 `src/scene.ts` 顶部；房间/大厅逻辑在 `src/main.ts`；联机协议在 `src/net.ts`。
- 当前 P1/P2 的本地移动分别使用各自电脑的 WASD；友伤关闭。

## 测试

先按“本地运行”启动 8787 和 8788；下面的联机测试默认都走 `http://127.0.0.1:8788`。

```bash
BASE_URL=http://127.0.0.1:8788 GUEST_BASE_URL=http://127.0.0.1:8788 node scripts/online-smoke.mjs
BASE_URL=http://127.0.0.1:8788 GUEST_BASE_URL=http://127.0.0.1:8788 node scripts/m2-smoke.mjs
ABLY_MODE=1 BASE_URL=http://127.0.0.1:8788 GUEST_BASE_URL=http://127.0.0.1:8788 node scripts/m2-smoke.mjs
BASE_URL=http://127.0.0.1:8788 GUEST_BASE_URL=http://127.0.0.1:8788 node scripts/ably-smoke.mjs
BASE_URL=http://127.0.0.1:8788 GUEST_BASE_URL=http://127.0.0.1:8788 node scripts/net-jitter.mjs
```

本地有 `.dev.vars` 时默认会启用 Ably；默认的 `m2-smoke` 会用 `?ably=0` 走旧的 P2P/TURN 路径，`ABLY_MODE=1` 才验证 Ably 路径。PowerShell 下把 `ABLY_MODE=1` 写在前面的写法换成先执行 `$env:ABLY_MODE='1'`。

联机脚本进入页面时会自己带 `?online=1` 展开实验性联机入口；访客用 `?room=房间码` 进入时也会自动展开。不需要手工修改页面。

单机脚本可以用 `GAME_URL=http://127.0.0.1:8788/?solo=1` 跑在 Pages 上：

```bash
GAME_URL=http://127.0.0.1:8788/?solo=1 node scripts/smoke.mjs
GAME_URL=http://127.0.0.1:8788/?solo=1 node scripts/kill-methods.mjs
GAME_URL=http://127.0.0.1:8788/?solo=1 node scripts/death.mjs
GAME_URL=http://127.0.0.1:8788/?solo=1 node scripts/bite.mjs
```

`scripts/m2-smoke.mjs` 覆盖：链路探测与角标、双端工具切换同步、主/客机锚点自拉、完美释放、射钉枪破壳与补刀、R 装填、网枪定身、访客工具的命中与同步，以及主机画面停止时的访客提示。`ABLY_MODE=1` 时把链路检查切换为 Ably。

`scripts/ably-smoke.mjs` 覆盖：双端 Ably 在开局前连接、窗口角标、主机快照到访客、访客移动输入到主机、访客切枪动作到主机、Ably RTT 测量。

`scripts/net-jitter.mjs` 会把主机的快照人为压成 120ms 一次的突发批次，再检查访客端远端玩家的逐帧位移：用于防止“收到一片、停一下、再跳一下”的插值退化。

## 下一步

按 `钩住_后续开发计划_2026-12.docx` 进入 M3：装卸区第二张地图、E1/E2/E3 三类敌人、压机/尖刺/油污等环境机关，让 M2 的工具差异在敌我互动中真正成立。
