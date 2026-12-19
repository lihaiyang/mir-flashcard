/**
 * 简化 SM-2 间隔重复调度（纯函数，无 IO、无时钟依赖，便于单测）。
 *
 * 评分四档：
 *   again → interval = 0（10 分钟后重来）+ lapses++ + ease 下调
 *   hard  → interval * 1.2      + ease 下调
 *   good  → interval * ease
 *   easy  → interval * ease*1.3 + ease 上调
 *
 * ease 夹在 [1.3, 2.8]。新卡（intervalDays = 0）以 1 天为基线，首次 dueAt = 现在。
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const AGAIN_DELAY_MS = 10 * 60 * 1000;

export const EASE_MIN = 1.3;
export const EASE_MAX = 2.8;
export const EASE_DEFAULT = 2.5;

export const HARD_FACTOR = 1.2;
export const EASY_FACTOR = 1.3;

/** 间隔上限（10 年），避免反复 easy 把日期推成非法值 */
export const MAX_INTERVAL_DAYS = 3650;

export const GRADES = ['again', 'hard', 'good', 'easy'];

/** ease 增量（good 保不变） */
export const EASE_DELTA = { again: -0.2, hard: -0.15, good: 0, easy: 0.15 };

export function round2(n) {
  return Math.round(n * 100) / 100;
}

/** 时间值统一成毫秒（number / Date / ISO 字符串都能吃） */
export function toMs(value, fallback = Date.now()) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallback;
  }
  const ms = Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : fallback;
}

export function toIso(value, fallbackMs = Date.now()) {
  return new Date(toMs(value, fallbackMs)).toISOString();
}

export function clampEase(ease) {
  const n = Number(ease);
  if (!Number.isFinite(n)) return EASE_DEFAULT;
  return Math.min(EASE_MAX, Math.max(EASE_MIN, round2(n)));
}

/** 由 front 派生的去重键：折叠空白 + 小写 */
export function frontKey(front) {
  return String(front ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** 构造一张新卡：首次 dueAt = 现在 */
export function newCard({ id, front, back, tags, source, now = Date.now() } = {}) {
  const at = toMs(now);
  const iso = new Date(at).toISOString();
  const card = {
    id: String(id ?? ''),
    front: String(front ?? '').trim(),
    back: String(back ?? '').trim(),
    tags: Array.isArray(tags) ? tags : [],
    createdAt: iso,
    dueAt: iso,
    intervalDays: 0,
    ease: EASE_DEFAULT,
    reps: 0,
    lapses: 0
  };
  if (source) card.source = String(source);
  return card;
}

/**
 * 按评分推进一张卡片的间隔重复状态，返回新卡片（不改原对象）。
 */
export function scheduleCard(card, grade, now = Date.now()) {
  if (!GRADES.includes(grade)) throw new Error(`未知评分：${grade}`);
  const nowMs = toMs(now);
  const ease0 = clampEase(card?.ease ?? EASE_DEFAULT);
  const prevInterval = Number(card?.intervalDays);
  const base = Number.isFinite(prevInterval) && prevInterval > 0 ? prevInterval : 1;

  let intervalDays;
  let dueMs;
  if (grade === 'again') {
    intervalDays = 0;
    dueMs = nowMs + AGAIN_DELAY_MS;
  } else {
    const factor = grade === 'hard' ? HARD_FACTOR : grade === 'good' ? ease0 : ease0 * EASY_FACTOR;
    intervalDays = Math.min(MAX_INTERVAL_DAYS, Math.max(1, round2(base * factor)));
    dueMs = nowMs + Math.round(intervalDays * DAY_MS);
  }

  return {
    ...card,
    intervalDays,
    ease: clampEase(ease0 + EASE_DELTA[grade]),
    reps: Math.max(0, Number(card?.reps) || 0) + 1,
    lapses: Math.max(0, Number(card?.lapses) || 0) + (grade === 'again' ? 1 : 0),
    dueAt: new Date(dueMs).toISOString()
  };
}

/** 到期判定：dueAt <= now */
export function isDue(card, now = Date.now()) {
  return toMs(card?.dueAt, 0) <= toMs(now);
}

/** 到期卡片：按 dueAt 升序（最该复习的在前），同 dueAt 时旧卡优先 */
export function selectDue(cards, { now = Date.now(), limit } = {}) {
  const nowMs = toMs(now);
  const due = (cards || [])
    .filter((c) => c && toMs(c.dueAt, 0) <= nowMs)
    .sort(
      (a, b) =>
        toMs(a.dueAt, 0) - toMs(b.dueAt, 0) ||
        toMs(a.createdAt, 0) - toMs(b.createdAt, 0) ||
        String(a.id).localeCompare(String(b.id))
    );
  const n = Number(limit);
  return Number.isFinite(n) && n > 0 ? due.slice(0, n) : due;
}

/** 全部卡片的展示排序：到期在前，其后按 dueAt 升序 */
export function sortCards(cards, { now = Date.now() } = {}) {
  const nowMs = toMs(now);
  return (cards || []).slice().sort((a, b) => {
    const aDue = toMs(a.dueAt, 0) <= nowMs ? 0 : 1;
    const bDue = toMs(b.dueAt, 0) <= nowMs ? 0 : 1;
    return aDue - bDue || toMs(a.dueAt, 0) - toMs(b.dueAt, 0) || String(a.front).localeCompare(String(b.front));
  });
}
