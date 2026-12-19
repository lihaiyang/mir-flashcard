---
name: flashcard
description: 使用 mir-flashcard 的知识卡片（间隔重复复习）：出题、看答案、评分推进间隔、把结论记成卡片。当用户说「考考我」「复习卡片」「记成卡片」，或收到 flashcard.due 事件时使用。
---

# mir-flashcard

知识卡片 + 简化 SM-2 间隔重复。卡片存在 `~/.mir/mir-flashcard/cards.json`，用户在侧栏「Cards」面板里也能看到和评分。

## 4 个 MCP 工具

| 工具 | 用法 |
|---|---|
| `flashcard_add { front, back, tags? }` | 新增问答卡（`front` 问题 / `back` 答案），按 `front` 去重 |
| `flashcard_due { limit? }` | 列出到期卡片的问题（**不含答案**），按到期时间升序 |
| `flashcard_answer { id }` | 取答案（用户猜过之后再调） |
| `flashcard_review { id, grade }` | 评分：`again \| hard \| good \| easy`，推进下次到期时间 |

评分效果：`again` → 10 分钟后再来（`lapses+1`、ease 下调）；`hard` → ×1.2；`good` → ×ease；`easy` → ×ease×1.3。ease 夹在 1.3~2.8。

## 出题流程

1. `flashcard_due` 拿到期问题。
2. 一次只抛**一个问题**给用户，不要带答案。
3. 用户回答 → `flashcard_answer { id }` 取标准答案 → 对比判断。
4. 按标准评分并 `flashcard_review`：
   - 想不起来 / 答错 → `again`
   - 答得很吃力 → `hard`
   - 答对 → `good`
   - 秒答 → `easy`
5. 一轮最多 5 张，结束后一句话总结。

## 做卡

- 用户说「记成卡片 / 帮我做张卡」：`flashcard_add`，`front` 一个问题只考一个点，`back` 简明答案（可含一行命令/代码）。
- 批量来源：在 note 里写 `#card` 段落（`Q: … / A: …` 或 `- 问题 :: 答案`），再让用户在面板点「从 note 导入」。
- 已存在的卡片（`created: false`）说明 front 重复了，别重复加，必要时告诉用户已存在。

## 每日投递

收到 `flashcard.due`（`priority: low`、`replyPolicy: silent`，`dedupeKey: due:<YYYY-MM-DD>`，正文只有问题）时，主动按上面的流程开一轮复习；同一天不要重复发起同一批。
