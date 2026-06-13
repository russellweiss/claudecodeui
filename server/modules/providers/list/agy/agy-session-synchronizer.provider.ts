import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';

import { sessionsDb } from '@/modules/database/index.js';
import {
  findFilesRecursivelyCreatedAfter,
  normalizeSessionName,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
};

type LastConversationsMap = Record<string, string>;

const extractUserRequest = (content: string): string => {
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  return (match?.[1] ?? content).trim();
};

export class AgySessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'agy' as const;
  private readonly agyHome = path.join(os.homedir(), '.gemini', 'antigravity-cli');

  async synchronize(since?: Date): Promise<number> {
    const files = await findFilesRecursivelyCreatedAfter(
      path.join(this.agyHome, 'brain'),
      '.jsonl',
      since ?? null
    );

    let processed = 0;
    for (const filePath of files) {
      if (!this.isTranscriptFile(filePath)) {
        continue;
      }

      const parsed = await this.processTranscriptFile(filePath);
      if (!parsed) {
        continue;
      }

      const timestamps = await readFileTimestamps(filePath);
      sessionsDb.createSession(
        parsed.sessionId,
        this.provider,
        parsed.projectPath,
        parsed.sessionName,
        timestamps.createdAt,
        timestamps.updatedAt,
        filePath
      );
      processed += 1;
    }

    return processed;
  }

  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!this.isTranscriptFile(filePath)) {
      return null;
    }

    const parsed = await this.processTranscriptFile(filePath);
    if (!parsed) {
      return null;
    }

    const timestamps = await readFileTimestamps(filePath);
    return sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath
    );
  }

  private isTranscriptFile(filePath: string): boolean {
    return filePath.endsWith(path.join('.system_generated', 'logs', 'transcript.jsonl'));
  }

  private extractSessionId(filePath: string): string | null {
    const normalized = filePath.split(path.sep).join('/');
    const match = normalized.match(/\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/);
    return match?.[1] ?? null;
  }

  private async readLastConversationProject(sessionId: string): Promise<string | null> {
    try {
      const content = await readFile(path.join(this.agyHome, 'cache', 'last_conversations.json'), 'utf8');
      const parsed = JSON.parse(content) as LastConversationsMap;
      for (const [projectPath, lastSessionId] of Object.entries(parsed)) {
        if (lastSessionId === sessionId && projectPath.trim()) {
          return projectPath;
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  private async readFirstUserMessage(filePath: string): Promise<string | undefined> {
    try {
      const content = await readFile(filePath, 'utf8');
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        const entry = JSON.parse(line) as Record<string, unknown>;
        if (entry.type === 'USER_INPUT' && typeof entry.content === 'string') {
          return extractUserRequest(entry.content);
        }
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  private async processTranscriptFile(filePath: string): Promise<ParsedSession | null> {
    const sessionId = this.extractSessionId(filePath);
    if (!sessionId) {
      return null;
    }

    const existingSession = sessionsDb.getSessionById(sessionId);
    const projectPath = existingSession?.project_path || await this.readLastConversationProject(sessionId);
    if (!projectPath) {
      return null;
    }

    const existingSessionName = existingSession?.custom_name;
    const firstUserMessage = existingSessionName || await this.readFirstUserMessage(filePath);

    return {
      sessionId,
      projectPath,
      sessionName: normalizeSessionName(firstUserMessage, 'Agy Session'),
    };
  }
}
