# 兼容性说明

**简体中文** · [English](./en/COMPATIBILITY.md)

dsh-pulse 不按 dsh 版本分发不同构建：宿主能力在运行时探测，某个席位缺席时只降级该席位。

- [支持矩阵](#支持矩阵)
- [版本门禁与实测说明](#版本门禁与实测说明)
- [运行时降级](#运行时降级)
- [护栏](#护栏)
- [终端面（dsh-tui）](#终端面dsh-tui)
- [历史代际备注](#历史代际备注)

## 支持矩阵

| 组件 | 支持范围 | 备注 |
| --- | --- | --- |
| dsh 宿主 | 不设版本门槛 | 不声明 `engines.dsh`，DSH 接缝 peer 不限定版本；实测记录见下，未列出的版本不保证 |
| Node.js | `>=22.19` | |
| Web 前端 | 完整面板 + 会话浮层 | 客户端侧声明 `platform: "web"` |
| dsh-tui（可选） | `>=0.13.0 <0.17`，已在 0.16.1 上验证 | 独立的第三方终端前端，需单独安装 |
| 会话数据来自 | Web / dsh-tui / headless / ACP | 用量统计与前端无关 |

统计载荷在投影 schema 2–4 之间可互读，所以宿主与浏览器 bundle 版本短暂不一致时也能正常工作。

接缝包（`@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-storage-domain`）是 **peer 依赖**，从不直接依赖：宿主通过拦截 peer 列表来解析 linked-root 模块，所以插件内的私有副本会静默遮蔽宿主自己的接缝（如 0.1.7 插件装进 0.2.1 宿主）。启动日志会打印 `dsh-pulse <version> on seams dsh-credentials <version> / dsh-storage-domain <version>`，版本错配不用剖开 `node_modules` 就能看见。

## 版本门禁与实测说明

当前 dsh-pulse 不再设置 dsh 宿主版本门槛：`package.json` 不声明 `engines.dsh`，两条 DSH 接缝 peer（`@deepseek-ai/dsh-credentials`、`@deepseek-ai/dsh-storage-domain`）的版本范围是 `"*"`。两处都要放开——DSH 在 `engines.dsh` 存在时只按它判定，缺失时才求值每个 `@deepseek-ai/dsh*` 的 peer 范围；此前两处都写着 `>=0.2.0-rc.2 <0.4`，只删 `engines.dsh` 仍会被 peer 范围以 `incompatible-version` 拒绝。现在版本兼容性由下面的实测结果说明，而不是由 semver 声明代替。

### 实测记录

最近一次实测：**2026-12-24**，Windows，Node.js **v24.14.1**，DSH **0.4.0-alpha.1**（`@deepseek-ai/dsh` 与随附 Web 包同版本），`web` profile，源码目录以 `link:` 挂载。

- **加载**：解除门禁后重新组合，`dsh-pulse@0.7.0` 不再报 `incompatible-version`；bundle 列出 `pulse`、`pulse-tui` 两行，`include:pulse` 为 `enabled: true` / `fiberPhase: active`，`include:pulse-tui` 在 web profile 中按设计保持停用。主实例激活后，`pulse_balance.json` 与 `pulse_quota.json` 的修改时间随之刷新。
- **客户端注册**：已连接的 0.4.0-alpha.1 Web 页面实时槽位树显示 `sidebar.footer.action`（`pulse`）、`shell.overlay`（`pulse`）、`settings.section`（`pulse`）、`conversation.view`（`pulse-usage`）均为 `active: true`。
- **主机接口**：另起一个全新的隔离 DSH 0.4.0-alpha.1 主页（最小 Web 组合：`dsh-base` + `dsh-web-app` + `dsh-pulse`，空会话库），经启动 Token 登录后实测：`GET /pulse/stats` → 200（`schema: 4`，30 天零值基线）；`GET /pulse/settings` → 200；`GET /pulse/pricing-card` → 200（`ok: true`）；`GET /pulse/balance` → 200（未配置密钥时 `configured: false`）；`GET /pulse/quota` → 200（空 `providers`）；`GET /pulse/session?id=does-not-exist` → 404 JSON 错误。
- **可选工具包**：同一隔离实例额外装入 `packages/dsh-pulse-usage-query` 后，`usage_query` 已注册到 0.4.0-alpha.1 的工具注册表（`getRegistration("usage_query")` 可解析，带参数 schema、输出 schema、`render` 与 `execute`）；直接执行 `{ window: "today" }` 返回零值基线（四项 token 为 0、`costCny: null`、`hint: "full dashboard: /pulse"`）。该包是单独定版的 opt-in 包，不在默认 bundle 中。
- **自动化测试**：`npm test` 在本次改动后全部通过（14 个测试套件）。宿主契约测试基于开发树固定的 `0.3.0-rc.2` 接缝；真实 0.4 宿主由上面的运行时实测覆盖。
- **对照升级指南**：核对了 `v0.3.0-rc.2` 至 `v0.4.0-alpha.1` 与插件所用接口相关的条目（设置、投影缓存与会话读取、工作区归档字段、`auxiliary-model` / Timeline 事件、Cordis 关联服务键）。插件使用的接缝在 0.4.0-alpha.1 中仍存在：`archivedSessionIds` 仍在工作区快照中，Cordis 的 `.` 关联键仍由运行时兼容。

### 没有实测的部分

- **dsh-tui 终端面**：本次只实测 Web 面；`pulse-tui` 行在 `web` profile 中按设计停用，未在 dsh-tui 内核上验证 0.4.0-alpha.1。其可选 peer 范围保持 `>=0.13.0 <0.17`。
- **其他 DSH 版本**：0.2.x / 0.3.x 的既有验证记录仍可参考历史备注与开发树。解除门禁不等于每个版本都验证过，其他版本可能工作，也可能遇到未发现的接缝变化。
- **真实会话数据的全量回归**：隔离实例使用空会话库，验证了加载、接缝形状与接口零值基线；主实例带着现有历史数据激活并完成槽位注册，但本次没有逐页点击走查，也没有核对真实账单或统计数值。
- **非 Windows 平台**本次未实测。

## 运行时辅助计量（`llm/stream` 旁路）

宿主的 `llm` 服务可用时，dsh-pulse 旁听全局 `llm/stream` waterfall：只读取每个流最后一个 `usage` chunk，并只把数字与标识（结束时间、provider/model、四类 token、截断的 purpose、可选 sessionId）按“会话 / 日 / 小时 / 模型”聚合进自己的 `pulse_aux` 存储域。它不保存提示词、回复或工具内容，不改请求、不改写或延迟返回的 chunk；旁听或落盘失败都不影响模型调用。账本先写内存、去抖写入，fiber 卸载时 flush；保留期覆盖最宽统计窗口并有桶数上限。

- **只补日志没有精确记账的调用**：主循环请求（`agent/request` 的 live turn signal，或冻结的 loop-built 请求；不依赖跨模块副本不可靠的 WeakSet 标记）以及 purpose `compaction`、`session-title` 被排除；purpose `timeline-report`、未知 purpose 或缺省 purpose 的非主循环辅助调用被捕获。官方会话标题与官方 `web_search` 仍按原日志方式估算；服务端搜索由原始 `fetch` 发起，不经过 `ctx.llm`。
- **归属**：只有调用方在 `options` 里带了 `sessionId` 才计入该会话；没带的只进入全局“未归属辅助调用”，绝不猜归属。未归属条目按真实模型计入日/总计与费用，暂不进入小时趋势（它只保留全日粒度）；`root` 家族范围的 `/pulse/stats` 不携带未归属条目。
- **边界**：旁听只覆盖启用期间经 `ctx.llm` 的调用，历史不追补；绕过 DSH LLM 服务的原始 HTTP/fetch 调用不可见。没有 `llm` 服务、或旧宿主没有 `llm/stream` waterfall 时该旁路不启用，只保留日志口径。一个没有 purpose、带 `sessionId` 且被调用方冻结的未知请求会被保守排除（少计而不是重复计入）。没有 `sessionId` 的第三方辅助调用虽能计入全局真实模型合计，但无法归到某个会话或任务。统计与费用仍来自会话日志投影与这份旁路账本，不有第二个计量系统。

## 运行时降级

在缺少某项服务的宿主上，对应的界面逐级降级，不会直接失败：

- **Store 引擎**（`dsh-client-store`）：以特性探测 + try/catch 加载；没有它时，实时侧栏同步、设置页席位与 store 支撑的仪表盘退场，普通仪表盘照常工作。
- **设置代际**：插件按结构探测两代，经典 `SettingsProvider`（任意 `register` 且参数个数 ≥ 2，包括第一代 `register/describe/update` 形态）或 0.1.7+ 的 `SettingsForms` 版本。经典宿主写入独立命名空间；0.1.7+ 宿主寻址插件条目并带版本守卫（过期写入返回 HTTP 409）。
- **投影缓存代际**：自 0.1.7 起插件只注册一种投影形态，并自己走消费者阶梯。0.2.x 宿主用 `sessionProjectionCache.cachedSnapshot(meta, keys)` 读零 I/O 行，重建时用 `coldSnapshot(meta, inheritedEventCount, events)`；0.3+ 宿主的缓存只提供身份校验后的 checkpoint 行，插件改用 `sessionProjections.getProjectionsFromCache(header, keys)`，缺行时通过 `ctx.sessionData.open(id, { mode: "read" })` + `getProjections(data)` 冷读。两代形态都不匹配会触发启动断言失败，并让 `/pulse/stats` 返回 503，不会静默返回空仪表盘。`inheritedEventCount` 之前的事件是分叉会话从父会话拷来的继承前缀，折叠一律跳过，用量归父会话（`session/title` 例外，只作显示名）；会话详情与 TUI 同一口径。
- **数据卡存储**：导入/拉取的覆盖卡存进宿主的 `storageDomain`；读取失败或卡无效时启动日志留一行并回落内置卡，`/pulse/stats` 照常应答；宿主没有存储设施时覆盖只在本次会话内生效。拉取源必须是 http(s)，http 仅接受环回地址。
- **插件管理器与设置席位**：每个 factory 注册与每个宿主席位独立拒绝；宿主拒绝一个未知槽位不会影响其他席位。
- **客户端席位**：扩展按席位注册，带 warn-once 降级；崩溃的第三方仪表盘面板只移除自身。

## 护栏

两条断言把接缝变化变成明确的失败：

- **护栏 B**：启动时的形状断言。0.2.x 宿主检查 `coldSnapshot` 参数个数 ≥ 3 且 `cachedSnapshot` 为 2；0.3+ 宿主检查 `sessionProjections.getProjectionsFromCache` 与 `sessionData.open` 同时存在。否则插件记录不匹配，`/pulse/stats` 返回 503（界面显示失败状态，不会静默留白）。
- **护栏 C**：针对*真实*接缝原型的测试，按 dev 树安装的一代分支断言：0.2 形状（`coldSnapshot`/`cachedSnapshot` 的参数个数）或 0.3 形状（`checkpointRowsFor`/`checkpointRowsForHeader`，加上投影 registry 的 `getProjections`/`getProjectionsFromCache`）。dev 树精确钉住 `0.3.0-rc.2` 一整族接缝包——0.3 起投影 registry 不再随缓存包以 peer 传入，改为显式 devDependency——宿主测试所用的桩不会悄悄偏离已安装的接缝包。

## 终端面（dsh-tui）

同一个包随 [dsh-tui](https://github.com/ccch1mneyyy/dsh-TUI) 挂载为终端面 `dsh-pulse/tui`，与 Web 面共享折叠、定价与配置数据。dsh-tui 需单独安装；不用 dsh-tui 可跳过本节。

**六个命令**（输入框 `/` 菜单）：

| 命令 | 打开内容 |
| --- | --- |
| `/pulse` | 迷你卡开关（同 alt+p） |
| `/pulse-day` | 今日日视图：面包屑 + 摘要 + 分时 gantt + 会话台账（`s` 切换排序） |
| `/pulse-month` | 本月月历热力 + 周趋势 + 模型分解 |
| `/pulse-year` | 近一年 53 周热力图 |
| `/pulse-cost` | 今日成本视图（场景内 `t` 在 cost/token 间切换） |
| `/pulse-sessions` | 会话切换（打字过滤 + 两步确认） |

**迷你卡**：输入框上方一张最多 3 行的卡片（pointer-only，不占键盘）。今日行拆成 ● 当前会话 / ○ 其余（今日切片，绝非终身累计），本月行带对数刻度的 sparkline，未计价份额变成一行 ⚠；点卡片体进入全量视图，`×` 收起。**Esc** 在完整场景里逐级返回（日 → 月 → 年），顶层 Esc 回聊天；`?` 帮助、`e` 导出 CSV、`r` 强制刷新。

**降级**：宿主接缝缺席时逐级降级。命令注册被拒时，`/pulse` 经 C-070 `commands.register` 回退直接打开完整日视图；场景服务缺席时面板显示一行红色失败提示并静默退出。启动日志出现一行 `falling back to direct commands.register (C-070, unattributed)` 属预期行为，并非故障。宿主 0.2.0 起不再暴露会话活跃时间戳：被另一个进程追加的持久会话不会自动重新折叠，在场景里按 `r` 手动刷新。

**诊断**：宿主命令 `/plugins check <dsh-pulse path>` 可以静态校验这个包（应报 `compatible`）；环境变量 `PULSE_TUI_DEBUG=1` 会让插件在加载时向 stderr 输出一行诊断（接缝可见性）。

## 历史代际备注

**历史版本**：v0.6.0 至已发布的 v0.7.0 曾把 dsh 宿主范围声明为 `>=0.2.0-rc.2 <0.4`（Node ≥ 22.19）；当前工作区已移除该门禁，见[版本门禁与实测说明](#版本门禁与实测说明)。0.1.x 系列已退役。v0.4.4 及更早在 0.1.5-rc.3 上以经典注册验证过；v0.4.5 的代际启发式曾误路由 0.1.5–0.1.6 经典线，v0.6.0 起改为结构探测。要点：

- **投影与缓存**：自 0.1.2-rc 起由插件自行走消费者阶梯。0.2.x 的未播种会话走零 I/O 的 `cachedSnapshot` 行（0.1.7 前按显式截断、之后按 header 身份），否则 `readSession` + 同步 `coldSnapshot`；0.3+ 改用 `sessionProjections.getProjectionsFromCache`，缺行时通过 `sessionData.open(id, { mode: "read" })` + `getProjections(data)` 冷读，不再依赖已删除的缓存值门面。
- **设置**：按结构探测两代。经典 `SettingsProvider`（`register` 参数 ≥ 2）写独立命名空间；0.1.7+ 寻址条目 id 并带版本守卫（过期写入 409）。宿主设置页直接消费 schemastery `Config`，字段级校验归宿主；插件自己的浮层设置页手工校验草稿，是有意的取舍。
- **客户端**：0.1.7 图标改名已桥接；仪表盘 factory 仅在 `slots.registerFactory` 存在处注册；store 引擎缺席时实时同步退场，普通仪表盘照常。
- 旧包根 `dsh-plugin.json` 已在 v0.6.1 移除：它从未被受支持的挂载路径消费，C-070 回退即预期路径。
