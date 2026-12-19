/**
 * 4 个 MCP 工具的纯函数实现（MCP server 与测试共用）。
 * 只依赖 CardStore，不依赖 MCP SDK。
 */

import { GRADES } from './sm2.js';

function questionOf(card) {
  return {
    id: card.id,
    front: card.front,
    tags: card.tags || [],
    dueAt: card.dueAt,
    intervalDays: card.intervalDays,
    reps: card.reps,
    lapses: card.lapses
  };
}

export function buildFlashcardTools({ store }) {
  return {
    /** 新增卡片（按 front 去重） */
    flashcard_add: async ({ front, back, tags } = {}) => {
      const { card, created } = await store.add({ front, back, tags });
      return { created, card };
    },

    /** 列出到期卡片的问题（不含答案） */
    flashcard_due: async ({ limit } = {}) => {
      const cards = await store.due({ limit });
      const stats = await store.stats();
      return {
        date: stats.dayKey,
        due: stats.due,
        returned: cards.length,
        cards: cards.map(questionOf),
        hint: '需要答案时调 flashcard_answer{id}；用户答完后调 flashcard_review{id, grade}。'
      };
    },

    /** 取某张卡片的答案 */
    flashcard_answer: async ({ id } = {}) => {
      const card = await store.get(id);
      if (!card) throw new Error(`卡片不存在：${id}`);
      return { id: card.id, front: card.front, back: card.back, tags: card.tags || [] };
    },

    /** 评分并推进间隔重复 */
    flashcard_review: async ({ id, grade } = {}) => {
      if (!GRADES.includes(grade)) throw new Error(`grade 必须是 ${GRADES.join(' | ')}`);
      const { card } = await store.review(id, grade);
      return {
        card,
        nextDueAt: card.dueAt,
        intervalDays: card.intervalDays,
        ease: card.ease
      };
    }
  };
}

export { GRADES };
