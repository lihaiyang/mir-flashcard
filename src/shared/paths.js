/**
 * 数据目录 / note 目录解析（主进程与 MCP server 共用）。
 *
 * 卡片数据：`~/.mir/mir-flashcard`（可被 `MIR_FLASHCARD_DATA_DIR` 覆盖）
 * note 笔记：`~/.mir/mir-note`（只读扫描，可被 `MIR_NOTE_DIR` 覆盖）
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';

function isPlaceholder(value) {
  return !value || String(value).includes('${');
}

export function expandHome(targetPath, home = homedir()) {
  const raw = String(targetPath ?? '').trim();
  if (!raw) return '';
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return raw;
}

/** 规范卡片目录 `~/.mir/mir-flashcard` */
export function canonicalDataDir(home = homedir()) {
  return join(home, '.mir', 'mir-flashcard');
}

function looksInitialized(dir) {
  return Boolean(dir) && existsSync(join(dir, 'cards.json'));
}

/**
 * 卡片数据目录：规范目录 `~/.mir/mir-flashcard` 优先，
 * 只有「规范目录还没有 cards.json、而传入目录已经有」时才用传入的那个，
 * 以保证面板主进程与 MCP server 始终落在同一个库上。
 */
export function resolveDataDir({ env = process.env, home = homedir() } = {}) {
  const canonical = canonicalDataDir(home);
  const rawEnv = env?.MIR_FLASHCARD_DATA_DIR;
  const explicit = isPlaceholder(rawEnv) ? '' : expandHome(rawEnv, home);
  if (!explicit) return canonical;
  if (resolve(explicit) === resolve(canonical)) return canonical;
  if (looksInitialized(canonical)) return canonical;
  if (looksInitialized(explicit)) return resolve(explicit);
  return canonical;
}

/** note 笔记库（只读）：`~/.mir/mir-note`，可被 `MIR_NOTE_DIR` 覆盖 */
export function resolveNoteDir({ env = process.env, home = homedir() } = {}) {
  const rawEnv = env?.MIR_NOTE_DIR;
  const explicit = isPlaceholder(rawEnv) ? '' : expandHome(rawEnv, home);
  if (explicit) return resolve(explicit);
  return join(home, '.mir', 'mir-note');
}

/** note 笔记正文目录 */
export function resolveNoteNotesDir(options = {}) {
  return join(resolveNoteDir(options), 'notes');
}
