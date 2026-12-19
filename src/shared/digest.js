/**
 * 每日到卡投递（daily due digest）的纯函数：日期键、去重键、是否该发、事件载荷。
 * 无定时器、无 IO，便于单测。
 */

export const DEFAULT_SETTINGS = {
  digestEnabled: true,
  digestTime: '09:00',
  digestLimit: 5
};

/** 本地 YYYY-MM-DD */
export function dayKey(date = Date.now()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 本地 HH:MM */
export function timeText(date = Date.now()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 归一化 `HH:MM`（容忍 `9:00` / `9` / 空值） */
export function normalizeTime(value, fallback = DEFAULT_SETTINGS.digestTime) {
  const raw = String(value ?? '').trim();
  const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(raw);
  if (!m) return fallback;
  const h = Math.min(23, Math.max(0, Number(m[1])));
  const min = Math.min(59, Math.max(0, Number(m[2] ?? 0)));
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function normalizeSettings(patch = {}, base = DEFAULT_SETTINGS) {
  const merged = { ...DEFAULT_SETTINGS, ...(base || {}), ...(patch || {}) };
  const limit = Number(merged.digestLimit);
  return {
    digestEnabled: merged.digestEnabled !== false,
    digestTime: normalizeTime(merged.digestTime),
    digestLimit: Number.isFinite(limit) && limit > 0 ? Math.min(50, Math.floor(limit)) : DEFAULT_SETTINGS.digestLimit
  };
}

/** 一天一条的去重键：`due:<YYYY-MM-DD>` */
export function dueDedupeKey(date = Date.now()) {
  return `due:${dayKey(date)}`;
}

/** 现在是否到了「该发今日到卡」的时刻（当天未发过 + 已过设定时间 + 未关闭） */
export function isDigestDue(settings = DEFAULT_SETTINGS, { now = Date.now(), lastDigestDate = null } = {}) {
  const s = normalizeSettings(settings);
  if (!s.digestEnabled) return false;
  const nowMs = typeof now === 'number' ? now : now instanceof Date ? now.getTime() : Date.parse(String(now));
  if (!Number.isFinite(nowMs)) return false;
  const day = dayKey(nowMs);
  if (lastDigestDate === day) return false;
  return timeText(nowMs) >= s.digestTime;
}

/** 距离下一次发卡还有多少毫秒（未到点用；已到点返回 0） */
export function msUntilDigest(settings = DEFAULT_SETTINGS, { now = Date.now() } = {}) {
  const s = normalizeSettings(settings);
  const [h, m] = s.digestTime.split(':').map(Number);
  const d = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0).getTime();
  return Math.max(0, target - d.getTime());
}

/**
 * 今日到卡事件载荷：**正文只给问题**，答案留给 Mirai 调 `flashcard_answer` 或等用户回答。
 */
export function buildDuePayload(cards, { now = Date.now(), limit } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const max = Number(limit) > 0 ? Number(limit) : list.length;
  const picked = list.slice(0, max);
  const lines = [`今天有 ${picked.length} 张卡片到期，先看问题（答案不在这里）：`];
  picked.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.front}`);
  });
  lines.push('');
  lines.push('反问用户答案；或调用 flashcard_answer{id} 取答案、flashcard_review{id, grade} 记录评分。');
  return {
    source: 'plugin:mir-flashcard',
    eventType: 'flashcard.due',
    title: `今日卡片复习（${picked.length} 张）`,
    body: lines.join('\n'),
    payload: {
      date: dayKey(now),
      count: picked.length,
      cards: picked.map((c) => ({ id: c.id, front: c.front, tags: c.tags || [], dueAt: c.dueAt }))
    },
    priority: 'low',
    replyPolicy: 'silent',
    dedupeKey: dueDedupeKey(now)
  };
}
