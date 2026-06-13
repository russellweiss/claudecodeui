import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

import type { IProviderSessions } from '@/shared/interfaces.js';
import type { AnyRecord, FetchHistoryOptions, FetchHistoryResult, NormalizedMessage } from '@/shared/types.js';
import {
  createNormalizedMessage,
  generateMessageId,
  normalizeProviderTimestamp,
  readObjectRecord,
  readOptionalString,
} from '@/shared/utils.js';

const PROVIDER = 'agy';

const extractUserRequest = (content: string): string => {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return (match?.[1] ?? content).trim();
};

const getTranscriptPath = (sessionId: string): string => path.join(
  os.homedir(),
  '.gemini',
  'antigravity-cli',
  'brain',
  sessionId,
  '.system_generated',
  'logs',
  'transcript.jsonl',
);

const readRawString = (value: unknown): string | undefined => (
  typeof value === 'string' ? value : undefined
);

const readText = (raw: AnyRecord): string =>
  readRawString(raw.data)
  ?? readRawString(raw.text)
  ?? readRawString(raw.delta)
  ?? readRawString(raw.message)
  ?? readRawString(raw.content)
  ?? '';

const parseTranscript = (sessionId: string, transcript: string): NormalizedMessage[] => {
  const messages: NormalizedMessage[] = [];

  for (const rawLine of transcript.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const type = typeof entry.type === 'string' ? entry.type : '';
      const source = typeof entry.source === 'string' ? entry.source : '';
      const rawContent = typeof entry.content === 'string' ? entry.content : '';
      const stepIndex = typeof entry.step_index === 'number' ? entry.step_index : messages.length;
      const timestamp = normalizeProviderTimestamp(entry.created_at);

      if (type === 'USER_INPUT' && rawContent) {
        messages.push(createNormalizedMessage({
          id: generateMessageId(`agy-history-user-${stepIndex}`),
          sessionId,
          provider: PROVIDER,
          timestamp,
          kind: 'text',
          role: 'user',
          content: extractUserRequest(rawContent),
        }));
        continue;
      }

      if (rawContent && (type === 'PLANNER_RESPONSE' || type === 'MODEL' || source === 'MODEL')) {
        messages.push(createNormalizedMessage({
          id: generateMessageId(`agy-history-assistant-${stepIndex}`),
          sessionId,
          provider: PROVIDER,
          timestamp,
          kind: 'text',
          role: 'assistant',
          content: rawContent,
        }));
      }
    } catch {
      // Ignore malformed lines and keep the rest of the transcript readable.
    }
  }

  return messages;
};

export class AgySessionsProvider implements IProviderSessions {
  normalizeMessage(rawMessage: unknown, sessionId: string | null): NormalizedMessage[] {
    const raw = readObjectRecord(rawMessage);
    if (!raw) {
      return [];
    }

    const type = readOptionalString(raw.type);
    const eventSessionId = readOptionalString(raw.sessionId) ?? sessionId;
    const timestamp = normalizeProviderTimestamp(raw.timestamp ?? raw.time);
    const baseId = readOptionalString(raw.id) ?? generateMessageId('agy');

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
        content: readText(raw) || 'Unknown Agy error',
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
      const transcript = await readFile(getTranscriptPath(sessionId), 'utf8');
      const normalized = parseTranscript(sessionId, transcript);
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
      console.warn(`[AgyProvider] Failed to load session ${sessionId}:`, message);
      return { messages: [], total: 0, hasMore: false, offset: 0, limit: null };
    }
  }
}
