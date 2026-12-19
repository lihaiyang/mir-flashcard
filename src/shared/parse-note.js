/**
 * 从 Markdown 文本里解析知识卡片：只认带 `#card` 标记的段落。
 *
 * 两种约定格式（可混用）：
 *
 *   1) 问答两行
 *      #card
 *      Q: 什么是 SM-2？
 *      A: 一种间隔重复调度算法。
 *
 *   2) 一行一项
 *      #card
 *      - 什么是 SM-2？ :: 一种间隔重复调度算法。
 *
 * `#card` 后面可以跟额外标签：`## 我的卡 #card #algo`（标签会被收集，不留在文本里）。
 * 一个 `#card` 段落以空行、下一个 `#card` 或 Markdown 标题行结束。
 */

const CARD_TOKEN_RE = /(^|\s)#card\b/i;
const HEADING_RE = /^#{1,6}\s/;
const Q_RE = /^(?:Q|问题)\s*[:：]\s*(.*)$/i;
const A_RE = /^(?:A|答案)\s*[:：]\s*(.*)$/i;
const ITEM_RE = /^[-*+]\s+(.*?)\s*::\s*(.*)$/;

function dedupeTags(tags) {
  const seen = new Set();
  const out = [];
  for (const tag of tags) {
    const clean = String(tag ?? '').trim().toLowerCase();
    if (!clean || clean === 'card' || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** 解析 `#card` 所在行：剥掉标记与标题井号，收集附加标签，返回行内剩余文本 */
export function parseCardLine(line) {
  // 先抽掉 `#card` 标记，再削标题井号（否则 `#card …` 会被当成标题前缀吃掉）
  const rest = String(line ?? '')
    .replace(CARD_TOKEN_RE, ' ')
    .replace(/^\s*#{1,6}\s*/, '');
  const tags = [];
  const stripped = rest
    .replace(/(^|\s)#([\w\u4e00-\u9fa5-]+)/g, (_m, _sp, tag) => {
      tags.push(tag);
      return ' ';
    })
    .trim();
  return { tags: dedupeTags(tags), rest: stripped };
}

function parseBlock(lines) {
  const cards = [];
  let front = null;
  let back = null;
  let mode = null;

  const flush = () => {
    if (front && back && front.trim() && back.trim()) {
      cards.push({ front: front.trim(), back: back.trim() });
    }
    front = null;
    back = null;
    mode = null;
  };

  for (const line of lines) {
    const item = ITEM_RE.exec(line);
    if (item) {
      flush();
      cards.push({ front: item[1].trim(), back: item[2].trim() });
      continue;
    }
    const q = Q_RE.exec(line);
    if (q) {
      flush();
      mode = 'q';
      front = q[1];
      continue;
    }
    const a = A_RE.exec(line);
    if (a) {
      if (front === null) continue; // 没有 Q 的 A 忽略
      mode = 'a';
      back = a[1];
      continue;
    }
    if (mode === 'q' && front !== null) front += `\n${line}`;
    else if (mode === 'a' && back !== null) back += `\n${line}`;
  }
  flush();
  return cards;
}

/**
 * 解析 Markdown 文本里的全部 `#card` 卡片。
 * @returns {{front: string, back: string, tags: string[], line: number}[]}
 */
export function parseCardsFromMarkdown(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const blocks = [];
  let current = null;

  const flush = () => {
    if (current) blocks.push(current);
    current = null;
  };

  lines.forEach((raw, index) => {
    const line = raw.replace(/\s+$/, '');
    const trimmed = line.trim();

    if (CARD_TOKEN_RE.test(line)) {
      flush();
      const { tags, rest } = parseCardLine(trimmed);
      current = { tags, lines: [], line: index + 1 };
      // `#card Q: xxx` 这种把内容写在同一行的写法也支持
      if (rest) current.lines.push(rest);
      return;
    }
    if (!current) return;
    if (!trimmed) {
      flush();
      return;
    }
    if (HEADING_RE.test(trimmed)) {
      flush();
      return;
    }
    current.lines.push(trimmed);
  });
  flush();

  const out = [];
  for (const block of blocks) {
    for (const card of parseBlock(block.lines)) {
      if (!card.front || !card.back) continue;
      out.push({ ...card, tags: block.tags, line: block.line });
    }
  }
  return out;
}
