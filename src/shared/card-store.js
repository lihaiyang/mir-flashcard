/**
 * 卡片存储：`<dataDir>/cards.json`（0600，原子写）。
 *
 *   cards.json  卡片数组（真相源）
 *   state.json  面板/调度用的轻量状态：{ settings, reviewed: {'YYYY-MM-DD': n}, lastDigestDate }
 *
 * 每次读写都重新落盘解析（文件很小），这样主进程面板与独立进程的 MCP server 不会互相看到过期缓存。
 */

import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, chmod, readdir } from 'node:fs/promises';

import {
  clampEase,
  frontKey,
  newCard,
  scheduleCard,
  selectDue,
  sortCards,
  toIso,
  toMs,
  EASE_DEFAULT
} from './sm2.js';
import { DEFAULT_SETTINGS, dayKey, normalizeSettings } from './digest.js';
import { parseCardsFromMarkdown } from './parse-note.js';

export const CARDS_FILE = 'cards.json';
export const STATE_FILE = 'state.json';

export function defaultState() {
  return { settings: { ...DEFAULT_SETTINGS }, reviewed: {}, lastDigestDate: null };
}

function toText(value) {
  return value === null || value === undefined ? '' : String(value);
}

function cleanText(value, max = 2000) {
  return toText(value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

export function normalizeTags(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = toText(item).trim().replace(/^#/, '').toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out.slice(0, 12);
}

/** 把磁盘上的任意对象整理成合法卡片（缺字段补默认，非法丢弃） */
export function normalizeCard(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(raw.id, 64);
  const front = cleanText(raw.front);
  if (!id || !front) return null;
  const createdAt = toIso(raw.createdAt);
  const card = {
    id,
    front,
    back: cleanText(raw.back),
    tags: normalizeTags(raw.tags),
    createdAt,
    dueAt: toIso(raw.dueAt, toMs(createdAt)),
    intervalDays: Number.isFinite(Number(raw.intervalDays)) && Number(raw.intervalDays) > 0 ? Number(raw.intervalDays) : 0,
    ease: clampEase(raw.ease ?? EASE_DEFAULT),
    reps: Number.isFinite(Number(raw.reps)) ? Math.max(0, Math.floor(Number(raw.reps))) : 0,
    lapses: Number.isFinite(Number(raw.lapses)) ? Math.max(0, Math.floor(Number(raw.lapses))) : 0
  };
  if (raw.source) card.source = cleanText(raw.source, 200);
  return card;
}

/** 同目录临时文件 + 原子 rename，权限 0600 */
export async function atomicWriteJson(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

async function readJsonSafe(file, fallback) {
  try {
    const raw = await readFile(file, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err?.code === 'ENOENT') return fallback;
    if (err instanceof SyntaxError) {
      // 坏文件挪到一边，别让整个插件挂掉
      try {
        await rename(file, `${file}.corrupt-${Date.now()}`);
      } catch {
        // ignore
      }
      return fallback;
    }
    throw err;
  }
}

export class CardStore {
  constructor({ dataDir, now = () => Date.now(), noteNotesDir = null } = {}) {
    this.dataDir = dataDir;
    this.cardsFile = join(dataDir, CARDS_FILE);
    this.stateFile = join(dataDir, STATE_FILE);
    this.nowFn = typeof now === 'function' ? now : () => Date.now();
    this.noteNotesDir = noteNotesDir;
  }

  nowMs() {
    const v = this.nowFn();
    return v instanceof Date ? v.getTime() : Number(v);
  }

  async ensureDirs() {
    await mkdir(this.dataDir, { recursive: true });
  }

  // ------------------------------------------------------------------ cards

  async readCards() {
    const parsed = await readJsonSafe(this.cardsFile, []);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cards) ? parsed.cards : [];
    return list.map(normalizeCard).filter(Boolean);
  }

  async writeCards(cards) {
    await atomicWriteJson(this.cardsFile, cards);
  }

  async list() {
    return this.readCards();
  }

  async listSorted() {
    return sortCards(await this.readCards(), { now: this.nowMs() });
  }

  async get(id) {
    const cards = await this.readCards();
    return cards.find((c) => c.id === String(id ?? '')) || null;
  }

  newId(existing) {
    const taken = new Set(existing.map((c) => c.id));
    for (let i = 0; i < 50; i += 1) {
      const id = `c${randomBytes(4).toString('hex')}`;
      if (!taken.has(id)) return id;
    }
    return `c${randomBytes(8).toString('hex')}`;
  }

  /** 新增卡片；按 front 去重（已存在则返回已有卡，created: false） */
  async add({ front, back, tags, source } = {}) {
    const cleanFront = cleanText(front);
    const cleanBack = cleanText(back);
    if (!cleanFront) throw new Error('front 不能为空');
    if (!cleanBack) throw new Error('back 不能为空');

    const cards = await this.readCards();
    const key = frontKey(cleanFront);
    const existing = cards.find((c) => frontKey(c.front) === key);
    if (existing) return { card: existing, created: false };

    const card = newCard({
      id: this.newId(cards),
      front: cleanFront,
      back: cleanBack,
      tags: normalizeTags(tags),
      source: source ? cleanText(source, 200) : null,
      now: this.nowMs()
    });
    cards.push(card);
    await this.writeCards(cards);
    return { card, created: true };
  }

  /** 批量新增（导入用）：按 front 去重，批内重复也只留一条 */
  async addMany(items = [], { source } = {}) {
    const cards = await this.readCards();
    const seen = new Set(cards.map((c) => frontKey(c.front)));
    const added = [];
    const skipped = [];

    for (const item of items) {
      const cleanFront = cleanText(item?.front);
      const cleanBack = cleanText(item?.back);
      if (!cleanFront || !cleanBack) continue;
      const key = frontKey(cleanFront);
      if (seen.has(key)) {
        skipped.push({ front: cleanFront, reason: 'duplicate' });
        continue;
      }
      seen.add(key);
      const card = newCard({
        id: this.newId(cards),
        front: cleanFront,
        back: cleanBack,
        tags: normalizeTags(item.tags),
        source: source || item.source,
        now: this.nowMs()
      });
      cards.push(card);
      added.push(card);
    }

    if (added.length) await this.writeCards(cards);
    return { added, skipped, total: cards.length };
  }

  async remove(id) {
    const cards = await this.readCards();
    const next = cards.filter((c) => c.id !== String(id ?? ''));
    if (next.length === cards.length) return { removed: false, id: String(id ?? '') };
    await this.writeCards(next);
    return { removed: true, id: String(id ?? '') };
  }

  async due({ limit } = {}) {
    const cards = await this.readCards();
    return selectDue(cards, { now: this.nowMs(), limit });
  }

  /** 评分并推进间隔重复，同时累计「今日已复习」计数 */
  async review(id, grade) {
    const cards = await this.readCards();
    const idx = cards.findIndex((c) => c.id === String(id ?? ''));
    if (idx < 0) throw new Error(`卡片不存在：${id}`);
    const now = this.nowMs();
    const updated = scheduleCard(cards[idx], grade, now);
    cards[idx] = updated;
    await this.writeCards(cards);
    await this.bumpReviewed(dayKey(now));
    return { card: updated };
  }

  // ------------------------------------------------------------------ state

  async readState() {
    const raw = await readJsonSafe(this.stateFile, null);
    const base = defaultState();
    if (!raw || typeof raw !== 'object') return base;
    return {
      settings: normalizeSettings(raw.settings, base.settings),
      reviewed: raw.reviewed && typeof raw.reviewed === 'object' ? { ...raw.reviewed } : {},
      lastDigestDate: typeof raw.lastDigestDate === 'string' ? raw.lastDigestDate : null
    };
  }

  async writeState(state) {
    await atomicWriteJson(this.stateFile, state);
    return state;
  }

  async patchState(patch = {}) {
    const state = await this.readState();
    const next = {
      ...state,
      ...(patch.settings ? { settings: normalizeSettings(patch.settings, state.settings) } : {}),
      ...(patch.reviewed ? { reviewed: { ...state.reviewed, ...patch.reviewed } } : {}),
      ...('lastDigestDate' in patch ? { lastDigestDate: patch.lastDigestDate } : {})
    };
    return this.writeState(next);
  }

  async saveSettings(patch = {}) {
    const state = await this.readState();
    state.settings = normalizeSettings(patch, state.settings);
    await this.writeState(state);
    return state.settings;
  }

  async bumpReviewed(day = dayKey(this.nowMs())) {
    const state = await this.readState();
    state.reviewed[day] = (Number(state.reviewed[day]) || 0) + 1;
    await this.writeState(state);
    return state.reviewed[day];
  }

  // ------------------------------------------------------------------ stats

  async stats() {
    const now = this.nowMs();
    const cards = await this.readCards();
    const state = await this.readState();
    const today = dayKey(now);
    return {
      total: cards.length,
      due: selectDue(cards, { now }).length,
      reviewedToday: Number(state.reviewed[today]) || 0,
      dayKey: today,
      settings: state.settings
    };
  }

  // ----------------------------------------------------------------- import

  /**
   * 从 note 笔记库（只读）扫 `#card` 段落导入卡片。
   * 目录不存在时返回 { scanned: 0, added: 0, skipped: 0, files: [] }，不报错。
   */
  async importFromNotes(dir = this.noteNotesDir) {
    if (!dir) return { scanned: 0, added: [], skipped: [], files: [], dir: null };
    let names = [];
    try {
      names = (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.md'));
    } catch (err) {
      if (err?.code === 'ENOENT') return { scanned: 0, added: [], skipped: [], files: [], dir };
      throw err;
    }

    const items = [];
    const files = [];
    for (const name of names.sort()) {
      const text = await readFile(join(dir, name), 'utf8');
      const cards = parseCardsFromMarkdown(text);
      if (!cards.length) continue;
      files.push(name);
      for (const card of cards) {
        items.push({ ...card, source: `note:${name}` });
      }
    }

    const res = await this.addMany(items, {});
    return { scanned: items.length, added: res.added, skipped: res.skipped, files, dir };
  }
}
