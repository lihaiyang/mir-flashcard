# MIR Flashcard Plugin Rules

你当前已启用 `mir-flashcard` 插件及其内置 MCP Server（`plugin:mir-flashcard:flashcard`，工具：`flashcard_add` / `flashcard_due` / `flashcard_answer` / `flashcard_review`）。

它维护一个**知识卡片库**（`~/.mir/mir-flashcard/cards.json`），用简化 SM-2 做间隔重复。用户在 MIR 侧栏「Cards」面板里能直接看到卡片、看答案、评分、删除。

## 1. 复习流程（最重要）

当收到 `flashcard.due` 事件（正文里只有**问题**，没有答案）或用户说「考考我 / 来复习卡片」时：

1. 先调 `flashcard_due` 拿到期卡片的问题列表。
2. **一次只问一张**，把问题抛给用户，**绝不主动剧透答案**。
3. 用户答完 → 调 `flashcard_answer` 取答案，对照后给出判断。
4. 立刻调 `flashcard_review` 记录评分：
   - 完全答错 / 想不起来 → `again`
   - 答得吃力 / 卡了壳 → `hard`
   - 答对 → `good`
   - 秒答、毫不费力 → `easy`
5. 全部复习完后用一句话汇报结果（对了几张、哪张没过）。

用户自己没评分时，按上面的标准**你来判定评分**，并说明理由；用户明确说「这张算简单」就听用户的。

## 2. 工具使用规范

- **加卡**：`flashcard_add { front, back, tags? }`。用户说「记成卡片 / 帮我做张卡」时用这个。`front` 是一句话能答的问题，`back` 是简明答案；按 `front` 去重，重复会返回已有卡片（`created: false`），不要重复加。
- **看答案**：`flashcard_answer { id }`，只在用户猜过之后调用。
- **评分**：`flashcard_review { id, grade }`，`grade` 只能是 `again | hard | good | easy`。
- 卡片量大时，**一次复习不超过 5 张**，剩下的下次再说，别糊一脸。

## 3. 与 note / 记忆的分工

| 去处 | 放什么 |
|---|---|
| `mir-flashcard` | 需要**主动回忆**的问答对（概念、命令、易错点、面试题） |
| `mir-note` | 成篇的资料、结论、清单（可读可翻，不是用来考的） |
| `mir_remember` | 对 Mirai 长期成立的**偏好与约定**，进 system prompt |

- 不要把 note 整篇搬成卡片；一张卡只考一个点。
- 从 note 批量做卡：在 note 里按 README 的格式写 `#card` 段落，然后在面板点「从 note 导入」（只读扫描，不改 note）。

## 4. 投递事件

每天早上（默认 09:00）会把当日到期卡片的问题投递给 Mirai：`eventType: 'flashcard.due'`、`priority: 'low'`、`replyPolicy: 'silent'`、`dedupeKey: 'due:<YYYY-MM-DD>'`（一天一条，没到期卡片不发）。收到后按上面的流程主动问用户，不要重复发起同一批。
