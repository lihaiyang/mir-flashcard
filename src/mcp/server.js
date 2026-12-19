import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { homedir } from 'node:os';
import { CardStore } from '../shared/card-store.js';
import { buildFlashcardTools } from '../shared/tools.js';
import { resolveDataDir, resolveNoteNotesDir } from '../shared/paths.js';
import { GRADES } from '../shared/sm2.js';

function textResult(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err) {
  const msg = err?.message || String(err);
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, error: msg }, null, 2) }] };
}

export function createFlashcardMcpServer({ dataDir, noteNotesDir, home = homedir(), store: customStore } = {}) {
  const resolvedDataDir = dataDir || resolveDataDir({ env: process.env, home });
  const resolvedNoteDir = noteNotesDir || resolveNoteNotesDir({ env: process.env, home });
  const store = customStore || new CardStore({ dataDir: resolvedDataDir, noteNotesDir: resolvedNoteDir });
  const tools = buildFlashcardTools({ store });

  const server = new McpServer({ name: 'mir-flashcard', version: '0.1.0' });

  server.tool(
    'flashcard_add',
    '新增一张知识卡片（问答卡）。front = 问题，back = 答案；按 front 去重（重复时返回已有卡片且 created=false）。',
    {
      front: z.string().describe('卡片正面：问题'),
      back: z.string().describe('卡片背面：答案'),
      tags: z.array(z.string()).optional().describe('可选：标签数组')
    },
    async (args) => {
      try {
        return textResult(await tools.flashcard_add(args));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'flashcard_due',
    '列出今天到期的卡片（只给问题，不含答案），按到期时间升序。',
    {
      limit: z.number().int().min(1).max(50).optional().describe('可选：最多返回几张，默认返回全部到期卡')
    },
    async (args) => {
      try {
        return textResult(await tools.flashcard_due(args));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'flashcard_answer',
    '取某张卡片的答案（在用户先猜过之后再用，别一上来就剧透）。',
    {
      id: z.string().describe('卡片 id（来自 flashcard_due / flashcard_add）')
    },
    async ({ id }) => {
      try {
        return textResult(await tools.flashcard_answer({ id }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'flashcard_review',
    '给卡片评分并推进间隔重复：again（10 分钟后再来，lapses+1、ease 下调）/ hard（×1.2）/ good（×ease）/ easy（×ease×1.3）。',
    {
      id: z.string().describe('卡片 id'),
      grade: z.enum(GRADES).describe('评分：again | hard | good | easy')
    },
    async ({ id, grade }) => {
      try {
        return textResult(await tools.flashcard_review({ id, grade }));
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return { server, store };
}

async function main() {
  const argDir = process.argv.find((arg) => arg.startsWith('--data-dir='))?.slice('--data-dir='.length);
  const { server } = createFlashcardMcpServer(argDir ? { dataDir: argDir } : {});
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntry = (() => {
  try {
    const argv1 = process.argv[1] || '';
    return argv1.endsWith('mcp-server.js') || argv1.endsWith('server.js');
  } catch {
    return false;
  }
})();

if (isEntry) {
  main().catch((err) => {
    console.error('[mir-flashcard-mcp] Fatal error:', err);
    process.exit(1);
  });
}
