import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import crossSpawn from 'cross-spawn';

import { sessionsDb } from './modules/database/index.js';
import { providerAuthService } from './modules/providers/services/provider-auth.service.js';
import { providerModelsService } from './modules/providers/services/provider-models.service.js';
import { notifyRunFailed, notifyRunStopped } from './services/notification-orchestrator.js';
import { createNormalizedMessage } from './shared/utils.js';

const spawnFunction = process.platform === 'win32' ? crossSpawn : spawn;
const activeAgyProcesses = new Map();

function resolvePrintTimeout(options) {
  const value = typeof options.printTimeout === 'string' ? options.printTimeout.trim() : '';
  return value || '10m';
}

function shouldBypassPermissions(options) {
  const mode = typeof options.permissionMode === 'string' ? options.permissionMode : '';
  return Boolean(options.skipPermissions || options.toolsSettings?.skipPermissions)
    || mode === 'bypassPermissions'
    || mode === 'dontAsk';
}

function readAgySessionIdFromLog(logText) {
  if (!logText) {
    return null;
  }

  const matches = [...logText.matchAll(/Print mode:\s+conversation=([0-9a-f-]{36}),\s+sending message/gi)];
  if (matches.length > 0) {
    return matches[matches.length - 1][1];
  }

  const createdMatches = [...logText.matchAll(/Created conversation\s+([0-9a-f-]{36})/gi)];
  return createdMatches.length > 0 ? createdMatches[createdMatches.length - 1][1] : null;
}

function normalizeAgyOutput(output) {
  return String(output || '').replace(/\r\n/g, '\n').trim();
}

async function readLogFile(logPath) {
  try {
    return await fs.readFile(logPath, 'utf8');
  } catch {
    return '';
  }
}

async function readTranscriptFinalAnswer(sessionId) {
  if (!sessionId) {
    return '';
  }

  const transcriptPath = path.join(
    os.homedir(),
    '.gemini',
    'antigravity-cli',
    'brain',
    sessionId,
    '.system_generated',
    'logs',
    'transcript.jsonl',
  );

  try {
    const transcript = await fs.readFile(transcriptPath, 'utf8');
    const assistantMessages = [];
    for (const rawLine of transcript.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }

      try {
        const entry = JSON.parse(line);
        const type = typeof entry.type === 'string' ? entry.type : '';
        const source = typeof entry.source === 'string' ? entry.source : '';
        const content = typeof entry.content === 'string' ? entry.content : '';
        if (content && (type === 'PLANNER_RESPONSE' || type === 'MODEL' || source === 'MODEL')) {
          assistantMessages.push(content);
        }
      } catch {
        // Ignore malformed transcript lines; the CLI stdout remains authoritative.
      }
    }

    return normalizeAgyOutput(assistantMessages[assistantMessages.length - 1] || '');
  } catch {
    return '';
  }
}

async function spawnAgy(command, options = {}, ws) {
  return new Promise((resolve, reject) => {
    const { sessionId, projectPath, cwd, model, sessionSummary } = options;
    const workingDir = cwd || projectPath || process.cwd();
    const processKey = sessionId || `agy-${Date.now()}`;
    let capturedSessionId = sessionId || processKey;
    let actualSessionId = sessionId || null;
    let sessionCreatedSent = false;
    let stdoutBuffer = '';
    let stderrBuffer = '';
    let terminalNotificationSent = false;
    let agyProcess = null;
    const logPath = path.join(os.tmpdir(), `cloudcli-agy-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);

    const notifyTerminalState = ({ code = null, error = null } = {}) => {
      if (terminalNotificationSent) {
        return;
      }

      terminalNotificationSent = true;
      const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
      if (code === 0 && !error) {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'agy',
          sessionId: finalSessionId,
          sessionName: sessionSummary,
          stopReason: 'completed',
        });
        return;
      }

      notifyRunFailed({
        userId: ws?.userId || null,
        provider: 'agy',
        sessionId: finalSessionId,
        sessionName: sessionSummary,
        error: error || `Agy CLI exited with code ${code}`,
      });
    };

    const registerVisibleSession = (nextSessionId) => {
      if (!nextSessionId || sessionCreatedSent) {
        return;
      }

      capturedSessionId = nextSessionId;
      sessionCreatedSent = true;
      if (agyProcess) {
        agyProcess.sessionId = capturedSessionId;
      }
      if (ws.setSessionId && typeof ws.setSessionId === 'function') {
        ws.setSessionId(capturedSessionId);
      }

      ws.send(createNormalizedMessage({
        kind: 'session_created',
        newSessionId: capturedSessionId,
        sessionId: capturedSessionId,
        provider: 'agy',
      }));
    };

    const registerActualSession = (nextSessionId) => {
      if (!nextSessionId) {
        return;
      }

      actualSessionId = nextSessionId;
      if (agyProcess) {
        activeAgyProcesses.delete(processKey);
        activeAgyProcesses.delete(capturedSessionId);
        activeAgyProcesses.set(nextSessionId, agyProcess);
        agyProcess.sessionId = nextSessionId;
      }

      try {
        sessionsDb.createSession(
          nextSessionId,
          'agy',
          workingDir,
          sessionSummary || command?.trim()?.slice(0, 120) || 'Agy Session',
          undefined,
          new Date().toISOString(),
          path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain', nextSessionId, '.system_generated', 'logs', 'transcript.jsonl'),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[Agy] Failed to index session:', message);
      }
    };

    void providerModelsService.resolveResumeModel('agy', sessionId, model).then((resolvedModel) => {
      const args = [
        '--print-timeout', resolvePrintTimeout(options),
        '--log-file', logPath,
      ];

      if (resolvedModel) {
        args.push('--model', resolvedModel);
      }

      if (sessionId) {
        args.push('--conversation', sessionId);
      }

      if (shouldBypassPermissions(options)) {
        args.push('--dangerously-skip-permissions');
      }

      if (workingDir) {
        args.push('--add-dir', workingDir);
      }

      if (command && command.trim()) {
        args.push('--print', command.trim());
      }

      agyProcess = spawnFunction('agy', args, {
        cwd: workingDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      });

      activeAgyProcesses.set(processKey, agyProcess);
      activeAgyProcesses.set(capturedSessionId, agyProcess);
      agyProcess.sessionId = capturedSessionId;
      registerVisibleSession(capturedSessionId);
      ws.send(createNormalizedMessage({
        kind: 'status',
        text: 'Thinking',
        sessionId: capturedSessionId || sessionId || null,
        provider: 'agy',
      }));

      agyProcess.stdout?.on('data', (data) => {
        stdoutBuffer += data.toString();
      });

      agyProcess.stderr?.on('data', (data) => {
        stderrBuffer += data.toString();
      });

      agyProcess.on('close', async (code) => {
        const logText = await readLogFile(logPath);
        const discoveredSessionId = readAgySessionIdFromLog(logText);
        if (discoveredSessionId) {
          registerActualSession(discoveredSessionId);
        }

        const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
        let finalOutput = normalizeAgyOutput(stdoutBuffer);
        if (code === 0 && !finalOutput) {
          finalOutput = await readTranscriptFinalAnswer(finalSessionId);
        }
        stdoutBuffer = '';

        if (code === 0 && finalOutput) {
          ws.send(createNormalizedMessage({
            kind: 'text',
            role: 'assistant',
            content: finalOutput,
            sessionId: capturedSessionId || sessionId || null,
            provider: 'agy',
          }));
        }

        activeAgyProcesses.delete(finalSessionId);
        activeAgyProcesses.delete(capturedSessionId);
        activeAgyProcesses.delete(processKey);

        ws.send(createNormalizedMessage({
          kind: 'stream_end',
          sessionId: capturedSessionId,
          provider: 'agy',
        }));

        ws.send(createNormalizedMessage({
          kind: 'complete',
          exitCode: code,
          isNewSession: !sessionId && !!command,
          sessionId: capturedSessionId,
          actualSessionId: finalSessionId !== capturedSessionId ? finalSessionId : undefined,
          provider: 'agy',
        }));

        void fs.unlink(logPath).catch(() => undefined);

        if (code === 0) {
          notifyTerminalState({ code });
          resolve();
          return;
        }

        if (code === 127 || code === null) {
          const installed = await providerAuthService.isProviderInstalled('agy');
          if (!installed) {
            ws.send(createNormalizedMessage({
              kind: 'error',
              content: 'Agy CLI is not installed. Install and authenticate Antigravity before using this provider.',
              sessionId: finalSessionId,
              provider: 'agy',
            }));
          }
        } else {
          const errorContent = normalizeAgyOutput(stderrBuffer || logText) || `Agy CLI exited with code ${code}`;
          ws.send(createNormalizedMessage({
            kind: 'error',
            content: errorContent,
            sessionId: finalSessionId,
            provider: 'agy',
          }));
        }

        notifyTerminalState({ code });
        reject(new Error(code === null ? 'Agy CLI process was terminated' : `Agy CLI exited with code ${code}`));
      });

      agyProcess.on('error', async (error) => {
        const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
        activeAgyProcesses.delete(finalSessionId);
        activeAgyProcesses.delete(capturedSessionId);
        activeAgyProcesses.delete(processKey);
        void fs.unlink(logPath).catch(() => undefined);

        const installed = await providerAuthService.isProviderInstalled('agy');
        const errorContent = !installed
          ? 'Agy CLI is not installed. Install and authenticate Antigravity before using this provider.'
          : error.message;

        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: finalSessionId,
          provider: 'agy',
        }));
        notifyTerminalState({ error });
        reject(error);
      });
    }).catch(reject);
  });
}

function abortAgySession(sessionId) {
  const process = activeAgyProcesses.get(sessionId);
  if (!process) {
    return false;
  }

  process.kill('SIGTERM');
  activeAgyProcesses.delete(sessionId);
  return true;
}

function isAgySessionActive(sessionId) {
  return activeAgyProcesses.has(sessionId);
}

function getActiveAgySessions() {
  return Array.from(activeAgyProcesses.keys());
}

export {
  spawnAgy,
  abortAgySession,
  isAgySessionActive,
  getActiveAgySessions,
};
