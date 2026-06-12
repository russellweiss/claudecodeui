import { spawn } from 'node:child_process';

import crossSpawn from 'cross-spawn';

import type { IProviderSessions } from '@/shared/interfaces.js';
import type { AnyRecord, FetchHistoryOptions, FetchHistoryResult, NormalizedMessage } from '@/shared/types.js';
import {
  createNormalizedMessage,
  generateMessageId,
  normalizeProviderTimestamp,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

const PROVIDER = 'grok';
const spawnFunction = process.platform === 'win32' ? crossSpawn : spawn;

const runGrokExport = (sessionId: string): Promise<string> => new Promise((resolve, reject) => {
  const grokProcess = spawnFunction('grok', ['export', sessionId], {
    cwd: process.cwd(),
    env: { ...process.env },
  });

  let stdout = '';
  let stderr = '';

  grokProcess.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });

  grokProcess.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  grokProcess.on('error', (error) => {
    reject(error);
  });

  grokProcess.on('close', (code) => {
    if (code !== 0) {
      reject(new Error(stderr.trim() || `grok export exited with code ${code}`));
      return;
    }

    resolve(stdout);
  });
});

const readRawString = (value: unknown): string | undefined => (
  typeof value === 'string' ? value : undefined
);

const readText = (raw: AnyRecord): string =>
  readRawString(raw.data)
  ?? readRawString(raw.text)
  ?? readRawString(raw.delta)
  ?? readRawString(raw.message)
  ?? '';

const parseExportMarkdown = (sessionId: string, markdown: string): NormalizedMessage[] => {
  const messages: NormalizedMessage[] = [];
  let currentRole: 'user' | 'assistant' | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (!currentRole) {
      buffer = [];
      return;
    }

    const content = buffer.join('\n').trim();
    if (!content) {
      buffer = [];
      return;
    }

    messages.push(createNormalizedMessage({
      id: generateMessageId('grok-history'),
      sessionId,
      provider: PROVIDER,
      kind: 'text',
      role: currentRole,
      content,
    }));
    buffer = [];
  };

  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.trim().toLowerCase();
    if (heading === '## user' || heading === '## assistant') {
      flush();
      currentRole = heading === '## user' ? 'user' : 'assistant';
      continue;
    }

    buffer.push(line);
  }

  flush();
  return messages;
};

export class GrokSessionsProvider implements IProviderSessions {
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    const type = readOptionalString(raw.type);
    const eventSessionId = readOptionalString(raw.sessionId) ?? readOptionalString(raw.sessionID) ?? sessionId;
    const timestamp = normalizeProviderTimestamp(raw.timestamp ?? raw.time);
    const baseId = readOptionalString(raw.id) ?? generateMessageId('grok');

    if (type === 'text') {
      const content = readText(raw);
      if (!content) {
        return [];
      }

      return [createNormalizedMessage({
        id: baseId,
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'stream_delta',
        content,
      })];
    }

    if (type === 'error') {
      return [createNormalizedMessage({
        id: baseId,
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'error',
        content: readText(raw) || 'Unknown Grok error',
      })];
    }

    if (type === 'end') {
      return [createNormalizedMessage({
        id: baseId,
        sessionId: eventSessionId,
        timestamp,
        provider: PROVIDER,
        kind: 'stream_end',
      })];
    }

    return [];
  }

  async fetchHistory(
    sessionId: string,
    options: FetchHistoryOptions = {},
  ): Promise<FetchHistoryResult> {
    const { limit = null, offset = 0 } = options;

    try {
      const markdown = await runGrokExport(sessionId);
      const normalized = parseExportMarkdown(sessionId, markdown);
      const normalizedOffset = Math.max(0, offset);
      const normalizedLimit = limit === null ? null : Math.max(0, limit);
      const total = normalized.length;
      const messages = normalizedLimit === null
        ? normalized
        : normalized.slice(
            Math.max(0, total - normalizedOffset - normalizedLimit),
            Math.max(0, total - normalizedOffset),
          );

      return {
        messages,
        total,
        hasMore: normalizedLimit === null
          ? false
          : Math.max(0, total - normalizedOffset - normalizedLimit) > 0,
        offset: normalizedOffset,
        limit: normalizedLimit,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[GrokProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }
  }
}
