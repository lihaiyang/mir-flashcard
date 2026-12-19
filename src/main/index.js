/**
 * mir-flashcard 主进程入口：注册面板 IPC + 每日复习投递调度。
 */

import { homedir } from 'node:os';
import { CardStore } from '../shared/card-store.js';
import { resolveDataDir, resolveNoteNotesDir } from '../shared/paths.js';
import { FlashcardScheduler } from './scheduler.js';
import { buildFlashcardTools } from '../shared/tools.js';
import { GRADES, sortCards } from '../shared/sm2.js';

let active = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  };
}

export async function activate(ctx) {
  const home = ctx?.paths?.home || homedir();
  const dataDir = resolveDataDir({ env: process.env, home });
  const noteNotesDir = resolveNoteNotesDir({ env: process.env, home });
  const store = new CardStore({ dataDir, noteNotesDir });
  await store.ensureDirs();
  await store.readState();

  const scheduler = new FlashcardScheduler({
    store,
    emit: (event) => ctx.assistant.emitEvent(event),
    logger: ctx.logger
  });

  active = { store, scheduler, ctx, dataDir };

  const pushState = () => {
    try {
      ctx.ipc.send('flashcard:changed', { at: Date.now() });
    } catch {
      // renderer 可能已经没了
    }
  };

  const snapshot = async () => {
    const now = Date.now();
    const cards = sortCards(await store.list(), { now });
    const state = await store.readState();
    const stats = await store.stats();
    return {
      cards,
      stats,
      settings: state.settings,
      grades: GRADES,
      dataDir,
      noteNotesDir
    };
  };

  ctx.ipc.registerHandler('flashcard:state', wrap(snapshot));

  ctx.ipc.registerHandler(
    'flashcard:add',
    wrap(async (input = {}) => {
      const tools = buildFlashcardTools({ store });
      const res = await tools.flashcard_add({
        front: input?.front,
        back: input?.back,
        tags: input?.tags
      });
      pushState();
      return { ...res, state: await snapshot() };
    })
  );

  ctx.ipc.registerHandler(
    'flashcard:remove',
    wrap(async (id) => {
      const res = await store.remove(id);
      pushState();
      return { ...res, state: await snapshot() };
    })
  );

  ctx.ipc.registerHandler(
    'flashcard:answer',
    wrap(async (id) => {
      const card = await store.get(id);
      if (!card) throw new Error(`卡片不存在：${id}`);
      return { card };
    })
  );

  ctx.ipc.registerHandler(
    'flashcard:review',
    wrap(async (params = {}) => {
      const tools = buildFlashcardTools({ store });
      const res = await tools.flashcard_review({ id: params?.id, grade: params?.grade });
      pushState();
      return { ...res, state: await snapshot() };
    })
  );

  ctx.ipc.registerHandler(
    'flashcard:import',
    wrap(async () => {
      const res = await store.importFromNotes(noteNotesDir);
      pushState();
      return {
        scanned: res.scanned,
        added: res.added.length,
        skipped: res.skipped.length,
        files: res.files,
        dir: res.dir,
        state: await snapshot()
      };
    })
  );

  ctx.ipc.registerHandler(
    'flashcard:settings:save',
    wrap(async (patch = {}) => {
      await store.saveSettings(patch || {});
      pushState();
      return snapshot();
    })
  );

  scheduler.start();
  ctx.onDispose(() => {
    scheduler.stop();
    active = null;
  });

  ctx.logger?.info?.(`mir-flashcard main plugin activated (dataDir=${dataDir})`);
}

export async function deactivate() {
  if (active?.scheduler) active.scheduler.stop();
  active = null;
}
