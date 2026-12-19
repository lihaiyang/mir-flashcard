import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  DAY_MS,
  AGAIN_DELAY_MS,
  EASE_MIN,
  EASE_MAX,
  EASE_DEFAULT,
  GRADES,
  MAX_INTERVAL_DAYS,
  clampEase,
  frontKey,
  isDue,
  newCard,
  scheduleCard,
  selectDue,
  sortCards,
  toMs
} from '../src/shared/sm2.js';
import {
  DEFAULT_SETTINGS,
  buildDuePayload,
  dayKey,
  dueDedupeKey,
  isDigestDue,
  normalizeSettings,
  normalizeTime
} from '../src/shared/digest.js';
import { parseCardLine, parseCardsFromMarkdown } from '../src/shared/parse-note.js';
import { CardStore, normalizeCard } from '../src/shared/card-store.js';
import { buildFlashcardTools } from '../src/shared/tools.js';
import { FlashcardScheduler } from '../src/main/scheduler.js';
import { resolveDataDir, resolveNoteDir, resolveNoteNotesDir } from '../src/shared/paths.js';

const T0 = '2026-12-19T09:00:00.000Z';
const T0_MS = Date.parse(T0);

function clock(start = T0) {
  let current = typeof start === 'number' ? start : Date.parse(start);
  const now = () => current;
  now.set = (v) => {
    current = typeof v === 'number' ? v : Date.parse(v);
  };
  now.advance = (ms) => {
    current += ms;
  };
  return now;
}

async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'mir-flashcard-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeCard(over = {}) {
  return { ...newCard({ id: 'c0000001', front: 'Q?', back: 'A.', now: T0_MS }), ...over };
}

// -------------------------------------------------------------- SM-2 评分

test('sm2: 新卡初始状态（首次 dueAt = 现在、ease 2.5、reps 0）', () => {
  const card = newCard({ id: 'c1', front: ' 什么是 SM-2？ ', back: ' 间隔重复算法 ', tags: ['algo'], now: T0_MS });
  assert.equal(card.id, 'c1');
  assert.equal(card.front, '什么是 SM-2？');
  assert.equal(card.back, '间隔重复算法');
  assert.deepEqual(card.tags, ['algo']);
  assert.equal(card.createdAt, T0);
  assert.equal(card.dueAt, T0);
  assert.equal(card.intervalDays, 0);
  assert.equal(card.ease, EASE_DEFAULT);
  assert.equal(card.reps, 0);
  assert.equal(card.lapses, 0);
  assert.equal(isDue(card, T0_MS), true);
});

test('sm2: again → interval 0 + 10 分钟后重来 + lapses++ + ease 下调', () => {
  const card = makeCard({ intervalDays: 10, ease: 2.5, reps: 4 });
  const next = scheduleCard(card, 'again', T0_MS);
  assert.equal(next.intervalDays, 0);
  assert.equal(toMs(next.dueAt), T0_MS + AGAIN_DELAY_MS);
  assert.equal(next.lapses, 1);
  assert.equal(next.reps, 5);
  assert.equal(next.ease, 2.3);
  assert.equal(isDue(next, T0_MS), false);
  assert.equal(isDue(next, T0_MS + AGAIN_DELAY_MS), true);
  // 原对象不被修改
  assert.equal(card.intervalDays, 10);
  assert.equal(card.lapses, 0);
});

test('sm2: hard → interval*1.2，ease 下调；good → interval*ease，ease 不变', () => {
  const card = makeCard({ intervalDays: 10, ease: 2.5 });
  const hard = scheduleCard(card, 'hard', T0_MS);
  assert.equal(hard.intervalDays, 12);
  assert.equal(toMs(hard.dueAt), T0_MS + 12 * DAY_MS);
  assert.equal(hard.ease, 2.35);

  const good = scheduleCard(card, 'good', T0_MS);
  assert.equal(good.intervalDays, 25);
  assert.equal(toMs(good.dueAt), T0_MS + 25 * DAY_MS);
  assert.equal(good.ease, 2.5);
  assert.equal(good.reps, 1);
  assert.equal(good.lapses, 0);
});

test('sm2: easy → interval*ease*1.3，ease 上调', () => {
  const card = makeCard({ intervalDays: 10, ease: 2.5 });
  const easy = scheduleCard(card, 'easy', T0_MS);
  assert.equal(easy.intervalDays, 32.5);
  assert.equal(toMs(easy.dueAt), T0_MS + Math.round(32.5 * DAY_MS));
  assert.equal(easy.ease, 2.65);
});

test('sm2: 新卡（interval=0）按 1 天基线推进，不会卡在 0 天', () => {
  const card = makeCard({ intervalDays: 0, ease: 2.5 });
  assert.equal(scheduleCard(card, 'hard', T0_MS).intervalDays, 1.2);
  assert.equal(scheduleCard(card, 'good', T0_MS).intervalDays, 2.5);
  assert.equal(scheduleCard(card, 'easy', T0_MS).intervalDays, 3.25);
});

test('sm2: ease 下限 1.3 / 上限 2.8，反复评分不越界', () => {
  assert.equal(clampEase(0.1), EASE_MIN);
  assert.equal(clampEase(99), EASE_MAX);

  let card = makeCard({ intervalDays: 5, ease: 2.5 });
  for (let i = 0; i < 20; i += 1) card = scheduleCard(card, 'again', T0_MS);
  assert.equal(card.ease, EASE_MIN);
  assert.equal(card.lapses, 20);
  // 下限时 good 的间隔 = 5 * 1.3 的倍数推进，而不是负数
  assert.ok(scheduleCard(makeCard({ intervalDays: 5, ease: EASE_MIN }), 'good', T0_MS).intervalDays > 5);

  let easy = makeCard({ intervalDays: 1, ease: 2.5 });
  for (let i = 0; i < 20; i += 1) easy = scheduleCard(easy, 'easy', T0_MS);
  assert.equal(easy.ease, EASE_MAX);
  // 间隔封顶 10 年，不会把 dueAt 推成非法日期
  assert.equal(easy.intervalDays, MAX_INTERVAL_DAYS);
  assert.ok(Number.isFinite(toMs(easy.dueAt)));
});

test('sm2: 未知评分抛错；四档评分都在 GRADES 里', () => {
  assert.deepEqual(GRADES, ['again', 'hard', 'good', 'easy']);
  assert.throws(() => scheduleCard(makeCard(), 'perfect', T0_MS), /未知评分/);
  for (const grade of GRADES) {
    assert.doesNotThrow(() => scheduleCard(makeCard(), grade, T0_MS));
  }
});

test('sm2: frontKey 折叠空白并小写，用于去重', () => {
  assert.equal(frontKey('  什么是   SM-2？ '), '什么是 sm-2？');
  assert.equal(frontKey('A\nB'), 'a b');
  assert.equal(frontKey(''), '');
});

// -------------------------------------------------------- 到期筛选与排序

test('due: 只取到期卡片，按 dueAt 升序（最该复习的在前），limit 生效', () => {
  const cards = [
    makeCard({ id: 'late', front: 'late', dueAt: new Date(T0_MS + DAY_MS).toISOString() }),
    makeCard({ id: 'mid', front: 'mid', dueAt: new Date(T0_MS - 3600_000).toISOString() }),
    makeCard({ id: 'oldest', front: 'oldest', dueAt: new Date(T0_MS - 5 * DAY_MS).toISOString() }),
    makeCard({ id: 'now', front: 'now', dueAt: new Date(T0_MS).toISOString() })
  ];
  const due = selectDue(cards, { now: T0_MS });
  assert.deepEqual(
    due.map((c) => c.id),
    ['oldest', 'mid', 'now']
  );
  assert.equal(selectDue(cards, { now: T0_MS, limit: 2 }).length, 2);
  assert.deepEqual(
    selectDue(cards, { now: T0_MS, limit: 2 }).map((c) => c.id),
    ['oldest', 'mid']
  );
  // 不传 limit / 传 0 都返回全部到期卡
  assert.equal(selectDue(cards, { now: T0_MS, limit: 0 }).length, 3);
  assert.equal(selectDue(cards, { now: T0_MS + DAY_MS }).length, 4);
  assert.equal(selectDue([], { now: T0_MS }).length, 0);
});

test('due: 同 dueAt 时按 createdAt 再按 id 稳定排序', () => {
  const dueAt = new Date(T0_MS - 1000).toISOString();
  const cards = [
    makeCard({ id: 'c2', front: 'b', dueAt, createdAt: new Date(T0_MS - 2000).toISOString() }),
    makeCard({ id: 'c1', front: 'a', dueAt, createdAt: new Date(T0_MS - 3000).toISOString() }),
    makeCard({ id: 'c3', front: 'c', dueAt, createdAt: new Date(T0_MS - 2000).toISOString() })
  ];
  assert.deepEqual(
    selectDue(cards, { now: T0_MS }).map((c) => c.id),
    ['c1', 'c2', 'c3']
  );
});

test('sortCards: 到期卡片排在前面，其余按 dueAt 升序', () => {
  const cards = [
    makeCard({ id: 'future2', front: 'future2', dueAt: new Date(T0_MS + 9 * DAY_MS).toISOString() }),
    makeCard({ id: 'due', front: 'due', dueAt: new Date(T0_MS - DAY_MS).toISOString() }),
    makeCard({ id: 'future1', front: 'future1', dueAt: new Date(T0_MS + 2 * DAY_MS).toISOString() })
  ];
  assert.deepEqual(
    sortCards(cards, { now: T0_MS }).map((c) => c.id),
    ['due', 'future1', 'future2']
  );
});

// ---------------------------------------------------------------- 解析 markdown

test('parse: `#card` + Q/A 两行（支持中英文冒号）', () => {
  const md = [
    '# 学习笔记',
    '',
    '#card',
    'Q: 什么是 SM-2？',
    'A: 一种间隔重复调度算法。',
    '',
    '普通正文不受影响。'
  ].join('\n');
  const cards = parseCardsFromMarkdown(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, '什么是 SM-2？');
  assert.equal(cards[0].back, '一种间隔重复调度算法。');
  assert.deepEqual(cards[0].tags, []);

  const cn = parseCardsFromMarkdown('#card\n问题：ease 下限是多少？\n答案：1.3');
  assert.equal(cn.length, 1);
  assert.equal(cn[0].front, 'ease 下限是多少？');
  assert.equal(cn[0].back, '1.3');
});

test('parse: `#card` + `- 问题 :: 答案` 列表项（可多条）', () => {
  const md = ['## 卡片组 #card #algo #memory', '- 什么是 dueAt？ :: 下次复习时间戳', '- 什么是 lapses？ :: 记不起来的次数', ''].join(
    '\n'
  );
  const cards = parseCardsFromMarkdown(md);
  assert.equal(cards.length, 2);
  assert.equal(cards[0].front, '什么是 dueAt？');
  assert.equal(cards[0].back, '下次复习时间戳');
  assert.equal(cards[1].front, '什么是 lapses？');
  assert.deepEqual(cards[0].tags, ['algo', 'memory']);
  // 标题文字不会被当成卡片
  assert.ok(!cards.some((c) => c.front.includes('卡片组')));
});

test('parse: 没有 #card 的文本解析为空；正文里的 Q/A 不会被误收', () => {
  const md = ['# 会议记录', '', 'Q: 这不是卡片', 'A: 因为没有 #card 标记', '', '- 普通 :: 列表'].join('\n');
  assert.deepEqual(parseCardsFromMarkdown(md), []);
  assert.deepEqual(parseCardsFromMarkdown(''), []);
  assert.deepEqual(parseCardsFromMarkdown(null), []);
});

test('parse: 一个段落里的 Q/A 多行续写、以及无 A 的残缺卡被丢弃', () => {
  const md = [
    '#card',
    'Q: 第一行问题',
    '第二行补充',
    'A: 答案第一行',
    '答案第二行',
    '',
    '#card',
    'Q: 只有问题没有答案',
    '',
    '#card',
    'A: 只有答案没有问题'
  ].join('\n');
  const cards = parseCardsFromMarkdown(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, '第一行问题\n第二行补充');
  assert.equal(cards[0].back, '答案第一行\n答案第二行');
});

test('parse: `#card` 与内容写在同一行也能解析', () => {
  const cards = parseCardsFromMarkdown('#card Q: 同行问题\nA: 同行答案');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, '同行问题');
  assert.equal(cards[0].back, '同行答案');

  const line = parseCardLine('## 标题 #card #tag1');
  assert.equal(line.rest, '标题');
  assert.deepEqual(line.tags, ['tag1']);
});

test('parse: 空行/标题会结束当前 #card 段落', () => {
  const md = ['#card', 'Q: A1', 'A: B1', '', 'Q: A2', 'A: B2', '', '## 下一节', 'Q: A3', 'A: B3'].join('\n');
  const cards = parseCardsFromMarkdown(md);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, 'A1');
});

// ------------------------------------------------------------------ dedupeKey

test('digest: dueDedupeKey 一天一条（due:<YYYY-MM-DD>）', () => {
  const morning = new Date(2026, 11, 19, 9, 0, 0);
  const evening = new Date(2026, 11, 19, 23, 59, 0);
  const nextDay = new Date(2026, 11, 20, 9, 0, 0);
  assert.equal(dayKey(morning), '2026-12-19');
  assert.equal(dueDedupeKey(morning), 'due:2026-12-19');
  assert.equal(dueDedupeKey(evening), 'due:2026-12-19');
  assert.equal(dueDedupeKey(nextDay), 'due:2026-12-20');
  assert.notEqual(dueDedupeKey(morning), dueDedupeKey(nextDay));
});

test('digest: isDigestDue —— 到点才发、当天只发一次、可关闭', () => {
  const settings = { ...DEFAULT_SETTINGS };
  const before = new Date(2026, 11, 19, 8, 59, 0);
  const at = new Date(2026, 11, 19, 9, 0, 0);
  const after = new Date(2026, 11, 19, 15, 0, 0);

  assert.equal(isDigestDue(settings, { now: before }), false);
  assert.equal(isDigestDue(settings, { now: at }), true);
  assert.equal(isDigestDue(settings, { now: after }), true);
  assert.equal(isDigestDue(settings, { now: after, lastDigestDate: '2026-12-19' }), false);
  assert.equal(isDigestDue(settings, { now: after, lastDigestDate: '2026-12-18' }), true);
  assert.equal(isDigestDue({ ...settings, digestEnabled: false }, { now: after }), false);
  // 可配时间
  assert.equal(isDigestDue({ ...settings, digestTime: '21:30' }, { now: after }), false);
  assert.equal(isDigestDue({ ...settings, digestTime: '21:30' }, { now: new Date(2026, 11, 19, 21, 31, 0) }), true);
});

test('digest: normalizeTime / normalizeSettings 容错', () => {
  assert.equal(normalizeTime('9:00'), '09:00');
  assert.equal(normalizeTime('9'), '09:00');
  assert.equal(normalizeTime(' 21:5 '), '21:05');
  assert.equal(normalizeTime('abc'), '09:00');
  assert.equal(normalizeTime(''), '09:00');

  const s = normalizeSettings({ digestTime: '7:5', digestLimit: 3, digestEnabled: false });
  assert.deepEqual(s, { digestEnabled: false, digestTime: '07:05', digestLimit: 3 });
  assert.deepEqual(normalizeSettings({ digestLimit: 0 }), {
    digestEnabled: true,
    digestTime: '09:00',
    digestLimit: 5
  });
});

test('digest: buildDuePayload 正文只给问题（不含答案），带 low / silent / dedupeKey', () => {
  const now = new Date(2026, 11, 19, 9, 0, 0);
  const cards = [
    makeCard({ id: 'c1', front: '问题一', back: '答案一' }),
    makeCard({ id: 'c2', front: '问题二', back: '答案二' })
  ];
  const payload = buildDuePayload(cards, { now, limit: 5 });
  assert.equal(payload.eventType, 'flashcard.due');
  assert.equal(payload.source, 'plugin:mir-flashcard');
  assert.equal(payload.priority, 'low');
  assert.equal(payload.replyPolicy, 'silent');
  assert.equal(payload.dedupeKey, 'due:2026-12-19');
  assert.ok(payload.body.includes('问题一'));
  assert.ok(payload.body.includes('问题二'));
  assert.ok(!payload.body.includes('答案一'));
  assert.ok(!payload.body.includes('答案二'));
  assert.equal(payload.payload.count, 2);
  assert.deepEqual(
    payload.payload.cards.map((c) => c.id),
    ['c1', 'c2']
  );
  // 不把答案塞进 payload
  assert.ok(!JSON.stringify(payload).includes('答案一'));

  // limit 截断
  const limited = buildDuePayload(cards, { now, limit: 1 });
  assert.equal(limited.payload.count, 1);
  assert.equal(limited.payload.cards[0].id, 'c1');
});

// ------------------------------------------------------------------ 存储

test('store: cards.json 权限 0600、无临时文件残留、字段齐全', async () => {
  await withTempDir(async (dir) => {
    const dataDir = join(dir, 'data');
    const store = new CardStore({ dataDir, now: clock() });
    await store.ensureDirs();
    const { card, created } = await store.add({ front: 'Q1', back: 'A1', tags: ['tag'] });
    assert.equal(created, true);
    assert.ok(card.id);

    const file = join(dataDir, 'cards.json');
    const st = await stat(file);
    assert.equal(st.mode & 0o777, 0o600);

    const names = await readdir(dataDir);
    assert.ok(!names.some((n) => n.endsWith('.tmp')));

    const onDisk = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(onDisk.length, 1);
    assert.deepEqual(Object.keys(onDisk[0]).sort(), [
      'back',
      'createdAt',
      'dueAt',
      'ease',
      'front',
      'id',
      'intervalDays',
      'lapses',
      'reps',
      'tags'
    ]);
    assert.equal(onDisk[0].dueAt, onDisk[0].createdAt);
  });
});

test('store: 按 front 去重（重复新增返回已有卡，created=false，不新增记录）', async () => {
  await withTempDir(async (dir) => {
    const store = new CardStore({ dataDir: join(dir, 'data'), now: clock() });
    const first = await store.add({ front: '什么是 SM-2？', back: '间隔重复' });
    const dup = await store.add({ front: '  什么是   SM-2？ ', back: '另一种说法' });
    assert.equal(first.created, true);
    assert.equal(dup.created, false);
    assert.equal(dup.card.id, first.card.id);
    assert.equal(dup.card.back, '间隔重复');
    assert.equal((await store.list()).length, 1);
  });
});

test('store: 卡片文件损坏时不崩（挪走坏文件并当空库处理）', async () => {
  await withTempDir(async (dir) => {
    const dataDir = join(dir, 'data');
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, 'cards.json'), '{ this is not json', 'utf8');
    const store = new CardStore({ dataDir, now: clock() });
    assert.deepEqual(await store.list(), []);
    const res = await store.add({ front: 'Q', back: 'A' });
    assert.equal(res.created, true);
    assert.equal((await store.list()).length, 1);
    const names = await readdir(dataDir);
    assert.ok(names.some((n) => n.startsWith('cards.json.corrupt-')));
  });
});

test('store: normalizeCard 补默认值、丢弃非法条目', () => {
  assert.equal(normalizeCard(null), null);
  assert.equal(normalizeCard({ id: 'x' }), null); // 没有 front
  const card = normalizeCard({ id: 'c1', front: 'Q', back: 'A', ease: 99, intervalDays: -3, tags: ['A', 'a', '#b'] });
  assert.equal(card.ease, EASE_MAX);
  assert.equal(card.intervalDays, 0);
  assert.deepEqual(card.tags, ['a', 'b']);
  assert.ok(card.createdAt && card.dueAt);
});

test('store: review 推进间隔并累计「今日已复习」', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = new CardStore({ dataDir: join(dir, 'data'), now });
    const { card } = await store.add({ front: 'Q', back: 'A' });

    const before = await store.stats();
    assert.equal(before.total, 1);
    assert.equal(before.due, 1);
    assert.equal(before.reviewedToday, 0);

    const { card: reviewed } = await store.review(card.id, 'good');
    assert.equal(reviewed.intervalDays, 2.5);
    assert.equal(reviewed.reps, 1);
    assert.equal(reviewed.ease, 2.5);

    const after = await store.stats();
    assert.equal(after.reviewedToday, 1);
    assert.equal(after.due, 0);

    await store.review(card.id, 'again');
    const stats3 = await store.stats();
    assert.equal(stats3.reviewedToday, 2);
    assert.equal(stats3.due, 0); // again 之后 10 分钟才到期
    now.advance(AGAIN_DELAY_MS);
    assert.equal((await store.stats()).due, 1);

    await assert.rejects(() => store.review('nope', 'good'), /卡片不存在/);
    await assert.rejects(() => store.review(card.id, 'bogus'), /未知评分/);
  });
});

test('store: remove 删除卡片；不存在时 removed=false', async () => {
  await withTempDir(async (dir) => {
    const store = new CardStore({ dataDir: join(dir, 'data'), now: clock() });
    const { card } = await store.add({ front: 'Q', back: 'A' });
    assert.equal((await store.remove(card.id)).removed, true);
    assert.equal((await store.list()).length, 0);
    assert.equal((await store.remove('nope')).removed, false);
  });
});

test('store: add 缺 front/back 抛错', async () => {
  await withTempDir(async (dir) => {
    const store = new CardStore({ dataDir: join(dir, 'data'), now: clock() });
    await assert.rejects(() => store.add({ front: '  ', back: 'A' }), /front 不能为空/);
    await assert.rejects(() => store.add({ front: 'Q', back: '' }), /back 不能为空/);
  });
});

// ------------------------------------------------------------ note 导入

test('import: 扫描 note 目录的 #card 段落，按 front 去重（含跨文件重复）', async () => {
  await withTempDir(async (dir) => {
    const notesDir = join(dir, 'notes');
    await mkdir(notesDir, { recursive: true });
    await writeFile(
      join(notesDir, 'a.md'),
      ['# 算法', '', '#card', 'Q: 什么是 SM-2？', 'A: 间隔重复算法', '', '#card', '- ease 下限 :: 1.3', ''].join('\n'),
      'utf8'
    );
    await writeFile(
      join(notesDir, 'b.md'),
      ['#card', 'Q: 什么是 SM-2？', 'A: 重复了', '', '#card', '- 新的问题 :: 新的答案', ''].join('\n'),
      'utf8'
    );
    await writeFile(join(notesDir, 'c.md'), '# 没有卡片\n\n普通正文', 'utf8');
    await writeFile(join(notesDir, 'ignore.txt'), '#card\nQ: x\nA: y', 'utf8');

    const store = new CardStore({ dataDir: join(dir, 'data'), now: clock(), noteNotesDir: notesDir });
    const res = await store.importFromNotes();

    assert.equal(res.scanned, 4);
    assert.equal(res.added.length, 3);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].reason, 'duplicate');
    assert.deepEqual(res.files, ['a.md', 'b.md']);
    assert.equal(res.added[0].source, 'note:a.md');
    assert.equal(res.added[0].back, '间隔重复算法');

    // 再导入一次：全部跳过
    const again = await store.importFromNotes();
    assert.equal(again.added.length, 0);
    assert.equal(again.skipped.length, 4);
    assert.equal((await store.list()).length, 3);
  });
});

test('import: note 目录不存在时安全返回（不抛错）', async () => {
  await withTempDir(async (dir) => {
    const store = new CardStore({ dataDir: join(dir, 'data'), now: clock(), noteNotesDir: join(dir, 'nope') });
    const res = await store.importFromNotes();
    assert.equal(res.scanned, 0);
    assert.equal(res.added.length, 0);
    assert.deepEqual(res.files, []);
  });
});

// ------------------------------------------------------------ MCP 工具层

test('tools: add / due / answer / review 全链路', async () => {
  await withTempDir(async (dir) => {
    const now = clock();
    const store = new CardStore({ dataDir: join(dir, 'data'), now });
    const tools = buildFlashcardTools({ store });

    const added = await tools.flashcard_add({ front: 'Q1', back: 'A1', tags: ['t'] });
    assert.equal(added.created, true);
    const id = added.card.id;
    const dup = await tools.flashcard_add({ front: 'Q1', back: 'A1' });
    assert.equal(dup.created, false);

    const due = await tools.flashcard_due({});
    assert.equal(due.returned, 1);
    assert.equal(due.cards[0].id, id);
    assert.equal(due.cards[0].front, 'Q1');
    // due 列表不含答案
    assert.ok(!JSON.stringify(due.cards).includes('A1'));

    const answer = await tools.flashcard_answer({ id });
    assert.equal(answer.back, 'A1');

    const reviewed = await tools.flashcard_review({ id, grade: 'good' });
    assert.equal(reviewed.intervalDays, 2.5);
    assert.equal(reviewed.ease, 2.5);
    assert.equal(reviewed.card.reps, 1);

    assert.equal((await tools.flashcard_due({})).returned, 0);
    await assert.rejects(() => tools.flashcard_review({ id, grade: 'nope' }), /grade 必须是/);
    await assert.rejects(() => tools.flashcard_answer({ id: 'nope' }), /卡片不存在/);
  });
});

// ------------------------------------------------------------ 每日投递调度

test('scheduler: 到点投递一次（low / silent / dedupeKey），同一天不重复发', async () => {
  await withTempDir(async (dir) => {
    const now = clock(new Date(2026, 11, 19, 8, 0, 0).getTime());
    const store = new CardStore({ dataDir: join(dir, 'data'), now });
    await store.add({ front: '问题一', back: '答案一' });
    await store.add({ front: '问题二', back: '答案二' });

    const emitted = [];
    const scheduler = new FlashcardScheduler({
      store,
      emit: async (event) => {
        emitted.push(event);
        return { ok: true, accepted: true };
      },
      logger: { warn: () => {}, info: () => {} },
      now
    });

    // 08:00 还没到点
    assert.equal((await scheduler.tick()).fired, false);
    assert.equal(emitted.length, 0);

    // 09:00 到点
    now.set(new Date(2026, 11, 19, 9, 0, 0).getTime());
    const fired = await scheduler.tick();
    assert.equal(fired.fired, true);
    assert.equal(fired.count, 2);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].eventType, 'flashcard.due');
    assert.equal(emitted[0].priority, 'low');
    assert.equal(emitted[0].replyPolicy, 'silent');
    assert.equal(emitted[0].dedupeKey, 'due:2026-12-19');
    assert.ok(!emitted[0].body.includes('答案一'));

    // 同一天再 tick 不发
    now.set(new Date(2026, 11, 19, 18, 0, 0).getTime());
    assert.equal((await scheduler.tick()).fired, false);
    assert.equal(emitted.length, 1);

    // 次日到点再发一条（新 dedupeKey）：卡片仍未被复习，所以还会到期
    now.set(new Date(2026, 11, 20, 9, 30, 0).getTime());
    const nextDay = await scheduler.tick();
    assert.equal(nextDay.fired, true);
    assert.equal(nextDay.dedupeKey, 'due:2026-12-20');
    assert.equal(emitted.length, 2);
  });
});

test('scheduler: 没有到期卡片时不发，也不占用当天名额', async () => {
  await withTempDir(async (dir) => {
    const now = clock(new Date(2026, 11, 19, 9, 30, 0).getTime());
    const store = new CardStore({ dataDir: join(dir, 'data'), now });
    const emitted = [];
    const scheduler = new FlashcardScheduler({
      store,
      emit: async (event) => {
        emitted.push(event);
        return { ok: true, accepted: true };
      },
      logger: { warn: () => {} },
      now
    });

    const res = await scheduler.tick();
    assert.equal(res.fired, false);
    assert.equal(res.skipped, 'no-cards-due');
    assert.equal(emitted.length, 0);
    assert.equal((await store.readState()).lastDigestDate, null);

    // 之后新增的卡当天仍然能投递
    await store.add({ front: '新问题', back: '新答案' });
    const later = await scheduler.tick();
    assert.equal(later.fired, true);
    assert.equal(emitted.length, 1);
    assert.equal((await store.readState()).lastDigestDate, '2026-12-19');
  });
});

test('scheduler: 投递失败（ok=false）不算已发，下一轮重试；respects digestLimit 与关闭开关', async () => {
  await withTempDir(async (dir) => {
    const now = clock(new Date(2026, 11, 19, 10, 0, 0).getTime());
    const store = new CardStore({ dataDir: join(dir, 'data'), now });
    for (let i = 0; i < 4; i += 1) await store.add({ front: `Q${i}`, back: `A${i}` });
    await store.saveSettings({ digestLimit: 2 });

    const emitted = [];
    let fail = true;
    const scheduler = new FlashcardScheduler({
      store,
      emit: async (event) => {
        emitted.push(event);
        return fail ? { ok: false, decision: 'invalid', error: 'boom' } : { ok: true, accepted: true };
      },
      logger: { warn: () => {}, info: () => {} },
      now
    });

    const failed = await scheduler.tick();
    assert.equal(failed.fired, false);
    assert.equal(failed.error, 'boom');
    assert.equal((await store.readState()).lastDigestDate, null);

    fail = false;
    const ok = await scheduler.tick();
    assert.equal(ok.fired, true);
    assert.equal(ok.count, 2); // digestLimit 生效
    assert.equal(emitted.at(-1).payload.count, 2);
    assert.equal((await store.readState()).lastDigestDate, '2026-12-19');

    // 关闭开关后次日也不发
    await store.saveSettings({ digestEnabled: false });
    await store.patchState({ lastDigestDate: null });
    now.set(new Date(2026, 11, 20, 10, 0, 0).getTime());
    assert.equal((await scheduler.tick()).fired, false);
  });
});

// ------------------------------------------------------------------ 路径

test('paths: MIR_FLASHCARD_DATA_DIR / MIR_NOTE_DIR 覆盖与 ~ 展开', () => {
  const home = '/tmp/fake-home';
  assert.equal(resolveDataDir({ env: {}, home }), join(home, '.mir', 'mir-flashcard'));
  assert.equal(resolveDataDir({ env: { MIR_FLASHCARD_DATA_DIR: '${pluginDataDir}' }, home }), join(home, '.mir', 'mir-flashcard'));
  assert.equal(resolveNoteDir({ env: {}, home }), join(home, '.mir', 'mir-note'));
  assert.equal(resolveNoteDir({ env: { MIR_NOTE_DIR: '~/custom-notes' }, home }), join(home, 'custom-notes'));
  assert.equal(resolveNoteNotesDir({ env: { MIR_NOTE_DIR: '/tmp/notes' }, home }), join('/tmp/notes', 'notes'));
  assert.equal(resolveNoteDir({ env: { MIR_NOTE_DIR: '${pluginDataDir}' }, home }), join(home, '.mir', 'mir-note'));
});
