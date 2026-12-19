# mir-flashcard

**知识卡片 + 间隔重复**（MIR 插件）。

一个轻量的问答卡库：侧栏「Cards」面板给用户看和评，4 个 MCP 工具给 Mirai 出题，每天早上把到期卡片**只给问题**投递给 Mirai；可以从 `mir-note` 的 `#card` 段落一键导入。

---

## 存储布局

```
~/.mir/mir-flashcard/         卡片数据目录（可由 MIR_FLASHCARD_DATA_DIR 覆盖）
├── cards.json                卡片数组（真相源，权限 0600，同目录临时文件 + 原子 rename）
└── state.json                轻量状态：{ settings, reviewed: {'YYYY-MM-DD': n}, lastDigestDate }
~/.mir/mir-note/notes/*.md    导入来源（只读，可由 MIR_NOTE_DIR 覆盖）
```

`cards.json` 单张卡片的字段：

```json
{
  "id": "c976b1cce",
  "front": "什么是 SM-2？",
  "back": "一种间隔重复调度算法。",
  "tags": ["algo"],
  "source": "note:algorithms.md",
  "createdAt": "2026-12-19T09:00:00.000Z",
  "dueAt": "2026-12-19T09:00:00.000Z",
  "intervalDays": 0,
  "ease": 2.5,
  "reps": 0,
  "lapses": 0
}
```

- 新卡 `dueAt = createdAt`（今天就能复习），`intervalDays = 0`、`ease = 2.5`。
- `cards.json` 写坏了不会让插件挂掉：坏文件会被挪成 `cards.json.corrupt-<时间戳>`，当空库继续。
- 主进程面板与独立进程的 MCP server 每次都重新读盘（文件很小），不会看到过期缓存。

### 数据目录如何确定

- 默认 `~/.mir/mir-flashcard`，`MIR_FLASHCARD_DATA_DIR` 可覆盖；MIR 拉起 MCP 时会传 `${pluginDataDir}`。
- 规则与 `mir-note` 一致：**规范目录 `~/.mir/mir-flashcard` 优先**，只有「规范目录里还没有 `cards.json`、而传入目录已经有」时才用传入的那个 —— 保证面板与 MCP 始终落在同一个库上。

---

## 间隔重复（简化 SM-2）

评分四档，全部写成纯函数（`src/shared/sm2.js`）：

| 评分 | intervalDays | dueAt | ease | 其它 |
|---|---|---|---|---|
| `again` | `0` | 现在 + **10 分钟** | `-0.2` | `lapses++` |
| `hard` | `interval × 1.2` | 现在 + interval 天 | `-0.15` | `reps++` |
| `good` | `interval × ease` | 现在 + interval 天 | 不变 | `reps++` |
| `easy` | `interval × ease × 1.3` | 现在 + interval 天 | `+0.15` | `reps++` |

- `ease` 夹在 **1.3 ~ 2.8**；`intervalDays` 下限 1 天、上限 3650 天（10 年，防止反复 easy 把日期推成非法值）。
- 新卡（`intervalDays = 0`）以 **1 天** 为基线：`hard` 1.2 天、`good` 2.5 天、`easy` 3.25 天。
- 到期判定 `dueAt <= now`；到期列表按 `dueAt` 升序（最该复习的在前），同 `dueAt` 时旧卡优先。

---

## 每日复习投递

调度在 `src/main/scheduler.js`，每 30 秒 tick 一次（幂等，可随时调用）：

- 默认 **每天 09:00**（面板里可改，也可关掉），把当日到期卡片最多 **5 张**（可改）投递给 Mirai：

```js
ctx.assistant.emitEvent({
  source: 'plugin:mir-flashcard',       // 由 MIR 注入为 plugin:mir-flashcard
  eventType: 'flashcard.due',
  title: '今日卡片复习（N 张）',
  body: '……只列问题，不含答案……',
  payload: { date, count, cards: [{ id, front, tags, dueAt }] },
  priority: 'low',
  replyPolicy: 'silent',
  dedupeKey: 'due:<YYYY-MM-DD>'
})
```

- **正文只给问题**，答案留给 Mirai 自己调 `flashcard_answer`，或者先反问用户。
- **一天一条**：`state.lastDigestDate` + `dedupeKey: due:<YYYY-MM-DD>` 双保险。
- **没到期卡片就不发**，也不占用当天的名额（之后当天有卡到期仍会发）。
- `emit` 明确返回 `ok: false` 不算已发，下一轮 tick 会重试。

---

## MCP 工具（4 个）

| 工具 | 参数 | 行为 |
|---|---|---|
| `flashcard_add` | `{ front, back, tags? }` | 新增问答卡；按 `front` 去重（重复返回已有卡且 `created: false`） |
| `flashcard_due` | `{ limit? }` | 列出到期卡片（**只有问题**，不含答案），按到期时间升序 |
| `flashcard_answer` | `{ id }` | 取某张卡的答案（用户先猜过再用，别一上来就剧透） |
| `flashcard_review` | `{ id, grade }` | 评分 `again \| hard \| good \| easy` 并推进间隔 |

`flashcard_review` 返回推进后的 `card` / `nextDueAt` / `intervalDays` / `ease`。

---

## 从 note 导入

面板右上角「从 note 导入」会**只读**扫描 `~/.mir/mir-note/notes/*.md`（`MIR_NOTE_DIR` 可覆盖），把带 `#card` 标记的段落转成问答卡，按 `front` 去重（同一批里重复、以及和库里已有的重复都会跳过）。

### 约定格式一：问答两行

```markdown
#card
Q: 什么是 SM-2？
A: 一种间隔重复调度算法。
```

### 约定格式二：一行一项

```markdown
#card
- 什么是 SM-2？ :: 一种间隔重复调度算法。
- ease 下限是多少？ :: 1.3
```

细节：

- `Q:` / `A:` 支持中文冒号（`问题：` / `答案：`），也支持多行续写。
- `#card` 段落以 **空行 / 下一个 `#card` / Markdown 标题行** 结束；没有 `#card` 的 `Q:`/`A:` 不会被误收。
- `#card` 所在行可以带附加标签（`## 卡片组 #card #algo #memory`），标签会被收集，标题文字不会变成卡片。
- 只有 `Q` 没有 `A`（或反过来）的残缺段会被丢弃。
- `#card Q: 问题` 这种把问题写在同一行的写法也支持。

---

## 面板 UI

- 全局侧栏入口：`panels.registerGlobal({ id: 'mir-flashcard', label: 'Cards', subtitle: '知识卡片', icon: '🗂', order: 48 })`。
- 命令：`mir-flashcard.open`。
- 分区：
  1. **今日待复习** —— 问题折叠成一行，点开看答案 + 四个评分按钮（重来 / 困难 / 一般 / 简单）。
  2. **全部卡片** —— 紧凑单行（问题 + 间隔/到期 + 删）。
  3. **新增卡片** —— front / back 两行输入，回车即存。
  4. **统计** —— 今日已复习 N · 总卡数 · 到期数。
  5. **每日投递** —— 开关 + 时间 + 最多几张。
- 顶栏一行：标题 + 统计摘要 + 「从 note 导入」按钮。全部轻量纯文字，没有花哨卡片与胶囊。
- 主进程 IPC：`flashcard:state` / `flashcard:add` / `flashcard:remove` / `flashcard:answer` / `flashcard:review` / `flashcard:import` / `flashcard:settings:save`，变更后广播 `flashcard:changed`。

---

## 开发

```bash
npm install
npm run check   # node --check 全量语法检查
npm test        # node:test 自测（35 条）
npm run build   # vite 构建渲染侧 -> main.js + mir.css；esbuild 打包 main-main.js / mcp-server.js
```

构建产物（`main.js`、`main-main.js`、`mcp-server.js`、`mir.css` 及 `*.map`）不入库。

### 安装到 MIR

插件管理面板里选择「从本地目录安装」，指向本仓库根目录即可（需要先 `npm install && npm run build`）。

### 测试覆盖

| 主题 | 覆盖内容 |
|---|---|
| SM-2 评分 | 四档评分的 interval / dueAt / ease / reps / lapses；新卡 1 天基线；`again` 10 分钟延迟；ease 上下限（20 次反复评分不越界）；间隔封顶；未知评分抛错；不修改原对象 |
| 到期筛选与排序 | `dueAt <= now` 判定、dueAt 升序、limit（含 0 = 全部）、同 dueAt 的稳定排序、`sortCards` 到期优先 |
| 去重 | `frontKey` 折叠空白+小写；重复 `add` 返回已有卡且 `created: false`；导入跨文件去重与二次导入全跳过 |
| markdown 解析 | `#card` + Q/A（中英文冒号、多行续写）、`#card` + `- 问题 :: 答案`、同行写法、附加标签、无 `#card` 不误收、空行/标题终止段落、残缺卡丢弃 |
| 每日投递 | `due:<YYYY-MM-DD>` 去重键跨天变化；`isDigestDue` 到点/当天只发一次/可配时间/可关闭；`buildDuePayload` 正文**不含答案**、low + silent + dedupeKey、limit 截断 |
| 调度器 | 到点发一次、同日不重发、次日再发；无到期卡不发且不占名额；`ok:false` 不标记并重试；digestLimit 生效 |
| 存储 | `cards.json` 权限 0600、无 tmp 残留、字段集合固定；坏文件自愈；`normalizeCard` 补默认/丢非法 |
| 工具层 | add / due（不含答案）/ answer / review 全链路与错误分支 |
| 路径 | `MIR_FLASHCARD_DATA_DIR` / `MIR_NOTE_DIR` 覆盖、`~` 展开、占位符不生效 |

---

## 目录结构

```
mir-flashcard/
├── plugin.json                  MIR 插件清单（mcpServers / skills / rules）
├── package.json                 npm 脚本与依赖
├── scripts/build.mjs            vite 渲染侧 + esbuild 主进程/MCP 打包
├── src/
│   ├── shared/
│   │   ├── sm2.js               简化 SM-2 纯函数（评分/到期筛选/排序/去重键）
│   │   ├── digest.js            每日到卡：日期键、去重键、是否该发、事件载荷
│   │   ├── parse-note.js        `#card` 段落解析
│   │   ├── card-store.js        cards.json 原子写 + 状态 + 导入
│   │   ├── tools.js             4 个工具的纯函数实现（MCP 与测试共用）
│   │   └── paths.js             数据目录 / note 目录解析
│   ├── main/
│   │   ├── scheduler.js         每日到卡投递调度
│   │   └── index.js             主进程 IPC 处理器
│   ├── mcp/server.js            MCP Server（stdio，4 个工具）
│   └── renderer/                CardsPanel：index.js / api.js / styles.css / components/CardsPanel.vue
├── skills/flashcard/SKILL.md    给 Mirai 的使用说明
├── rules/AGENTS.md              常驻规则（答题流程）
└── test/flashcard.test.mjs      node:test 自测
```

## License

MIT
