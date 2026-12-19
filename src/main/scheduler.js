/**
 * 每日复习投递调度：到点（默认 09:00）把到期卡片的问题投递给 Mirai。
 *
 * 规则：
 *   - 一天一条（state.lastDigestDate + dedupeKey `due:<YYYY-MM-DD>` 双保险）
 *   - 没有到期卡片就不发，也不占用当天的名额（之后有卡到期仍会发）
 *   - emit 明确失败（ok === false）不算已发，下一轮 tick 会重试
 */

import { buildDuePayload, dayKey, isDigestDue, normalizeSettings } from '../shared/digest.js';

export const TICK_MS = 30 * 1000;

export class FlashcardScheduler {
  constructor({ store, emit, logger, now } = {}) {
    this.store = store;
    this.emit = typeof emit === 'function' ? emit : async () => ({ ok: true });
    this.logger = logger || console;
    this.nowFn = typeof now === 'function' ? now : () => Date.now();
    this.timer = null;
    this.ticking = false;
  }

  nowMs() {
    const v = this.nowFn();
    return v instanceof Date ? v.getTime() : Number(v);
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_MS);
    this.timer.unref?.();
    void this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 检查并投递；可频繁调用（幂等） */
  async tick() {
    if (this.ticking) return { fired: false, skipped: 'busy' };
    this.ticking = true;
    try {
      const now = this.nowMs();
      const state = await this.store.readState();
      const settings = normalizeSettings(state.settings);
      if (!isDigestDue(settings, { now, lastDigestDate: state.lastDigestDate })) {
        return { fired: false, skipped: 'not-due-or-already-sent' };
      }

      const cards = await this.store.due({ limit: settings.digestLimit });
      if (!cards.length) return { fired: false, skipped: 'no-cards-due' };

      const payload = buildDuePayload(cards, { now, limit: settings.digestLimit });
      let res = null;
      try {
        res = await this.emit(payload);
      } catch (err) {
        res = { ok: false, error: err?.message || String(err) };
      }
      if (res && res.ok === false) {
        this.logger?.warn?.(
          `[mir-flashcard] 今日到卡投递失败 ${payload.dedupeKey}: ${res.error || res.decision || 'unknown'}`
        );
        return { fired: false, error: res.error || res.decision || 'emit-failed', dedupeKey: payload.dedupeKey };
      }

      await this.store.patchState({ lastDigestDate: dayKey(now) });
      return { fired: true, count: cards.length, dedupeKey: payload.dedupeKey };
    } finally {
      this.ticking = false;
    }
  }
}
