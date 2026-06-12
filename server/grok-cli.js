import { spawn } from 'child_process';

import crossSpawn from 'cross-spawn';

import { sessionsDb } from './modules/database/index.js';
import { sessionsService } from './modules/providers/services/sessions.service.js';
import { providerAuthService } from './modules/providers/services/provider-auth.service.js';
import { providerModelsService } from './modules/providers/services/provider-models.service.js';
import { notifyRunFailed, notifyRunStopped } from './services/notification-orchestrator.js';
import { createNormalizedMessage } from './shared/utils.js';

const spawnFunction = process.platform === 'win32' ? crossSpawn : spawn;
const activeGrokProcesses = new Map();

function readGrokSessionId(event) {
  if (!event || typeof event !== 'object') {
    return null;
  }

  return event.sessionId || event.sessionID || null;
}

function pushArrayFlags(args, flag, values) {
  if (!Array.isArray(values)) {
    return;
  }

  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      args.push(flag, value.trim());
    }
  }
}

function resolvePermissionMode(options, toolsSettings) {
  if (toolsSettings?.skipPermissions || options.skipPermissions) {
    return 'bypassPermissions';
  }

  const mode = typeof options.permissionMode === 'string' ? options.permissionMode : '';
  if (['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'].includes(mode)) {
    return mode;
  }

  return 'auto';
}

async function spawnGrok(command, options = {}, ws) {
  return new Promise((resolve, reject) => {
    const { sessionId, projectPath, cwd, model, sessionSummary } = options;
    const workingDir = cwd || projectPath || process.cwd();
    const processKey = sessionId || `grok-${Date.now()}`;
    let capturedSessionId = sessionId || processKey;
    let actualSessionId = sessionId || null;
    let sessionCreatedSent = false;
    let stdoutLineBuffer = '';
    let terminalNotificationSent = false;
    let grokProcess = null;
    let sawStreamEnd = false;
    let lastThoughtStatusAt = 0;

    const notifyTerminalState = ({ code = null, error = null } = {}) => {
      if (terminalNotificationSent) {
        return;
      }

      terminalNotificationSent = true;
      const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
      if (code === 0 && !error) {
        notifyRunStopped({
          userId: ws?.userId || null,
          provider: 'grok',
          sessionId: finalSessionId,
          sessionName: sessionSummary,
          stopReason: 'completed',
        });
        return;
      }

      notifyRunFailed({
        userId: ws?.userId || null,
        provider: 'grok',
        sessionId: finalSessionId,
        sessionName: sessionSummary,
        error: error || `Grok CLI exited with code ${code}`,
      });
    };

    const registerVisibleSession = (nextSessionId) => {
      if (!nextSessionId || sessionCreatedSent) {
        return;
      }

      capturedSessionId = nextSessionId;
      sessionCreatedSent = true;
      if (grokProcess) {
        grokProcess.sessionId = capturedSessionId;
      }
      if (ws.setSessionId && typeof ws.setSessionId === 'function') {
        ws.setSessionId(capturedSessionId);
      }

      ws.send(createNormalizedMessage({
        kind: 'session_created',
        newSessionId: capturedSessionId,
        sessionId: capturedSessionId,
        provider: 'grok',
      }));
    };

    const registerActualSession = (nextSessionId) => {
      if (!nextSessionId) {
        return;
      }

      actualSessionId = nextSessionId;
      if (grokProcess) {
        activeGrokProcesses.delete(processKey);
        activeGrokProcesses.delete(capturedSessionId);
        activeGrokProcesses.set(nextSessionId, grokProcess);
        grokProcess.sessionId = nextSessionId;
      }

      try {
        sessionsDb.createSession(
          nextSessionId,
          'grok',
          workingDir,
          sessionSummary || command?.trim()?.slice(0, 120) || 'Grok Session',
          undefined,
          new Date().toISOString(),
          null,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[Grok] Failed to index session:', message);
      }
    };

    const processGrokOutputLine = (line) => {
      if (!line || !line.trim()) {
        return;
      }

      let response;
      try {
        response = JSON.parse(line);
      } catch {
        ws.send(createNormalizedMessage({
          kind: 'stream_delta',
          content: line,
          sessionId: capturedSessionId || sessionId || null,
          provider: 'grok',
        }));
        return;
      }

      const eventSessionId = readGrokSessionId(response);
      if (eventSessionId) {
        registerActualSession(eventSessionId);
      }

      if (response.type === 'thought') {
        const now = Date.now();
        if (now - lastThoughtStatusAt > 5_000) {
          lastThoughtStatusAt = now;
          ws.send(createNormalizedMessage({
            kind: 'status',
            text: 'Thinking',
            sessionId: capturedSessionId || sessionId || null,
            provider: 'grok',
          }));
        }
        return;
      }

      try {
        const normalized = sessionsService.normalizeMessage(
          'grok',
          response,
          capturedSessionId || sessionId || null,
        );
        for (const msg of normalized) {
          if (msg.kind === 'stream_end') {
            sawStreamEnd = true;
          }
          ws.send(msg);
        }
      } catch (error) {
        const errorContent = error instanceof Error ? error.message : String(error);
        console.error('[Grok] Failed to process JSON output:', errorContent);
        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: capturedSessionId || sessionId || null,
          provider: 'grok',
        }));
      }
    };

    void providerModelsService.resolveResumeModel('grok', sessionId, model).then((resolvedModel) => {
      const args = [
        '--cwd', workingDir,
        '--no-alt-screen',
        '--output-format', 'streaming-json',
        '--permission-mode', resolvePermissionMode(options, options.toolsSettings),
      ];

      if (resolvedModel) {
        args.push('--model', resolvedModel);
      }

      if (sessionId) {
        args.push('--resume', sessionId);
      }

      if (options.disableWebSearch === true) {
        args.push('--disable-web-search');
      }

      if (Number.isFinite(options.maxTurns) && Number(options.maxTurns) > 0) {
        args.push('--max-turns', String(Math.floor(Number(options.maxTurns))));
      }

      pushArrayFlags(args, '--allow', options.toolsSettings?.allowedTools);
      pushArrayFlags(args, '--deny', options.toolsSettings?.disallowedTools);

      if (command && command.trim()) {
        args.push('--verbatim', '-p', command.trim());
      }

      grokProcess = spawnFunction('grok', args, {
        cwd: workingDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env },
      });

      activeGrokProcesses.set(processKey, grokProcess);
      activeGrokProcesses.set(capturedSessionId, grokProcess);
      grokProcess.sessionId = capturedSessionId;
      registerVisibleSession(capturedSessionId);
      grokProcess.stdin.end();

      grokProcess.stdout.on('data', (data) => {
        stdoutLineBuffer += data.toString();
        const completeLines = stdoutLineBuffer.split(/\r?\n/);
        stdoutLineBuffer = completeLines.pop() || '';

        completeLines.forEach((line) => {
          processGrokOutputLine(line.trim());
        });
      });

      grokProcess.stderr.on('data', (data) => {
        const stderrText = data.toString();
        if (!stderrText.trim()) {
          return;
        }

        ws.send(createNormalizedMessage({
          kind: 'error',
          content: stderrText,
          sessionId: capturedSessionId || sessionId || null,
          provider: 'grok',
        }));
      });

      grokProcess.on('close', async (code) => {
        if (stdoutLineBuffer.trim()) {
          processGrokOutputLine(stdoutLineBuffer.trim());
          stdoutLineBuffer = '';
        }

        const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
        activeGrokProcesses.delete(finalSessionId);
        activeGrokProcesses.delete(capturedSessionId);
        activeGrokProcesses.delete(processKey);

        if (!sawStreamEnd) {
          ws.send(createNormalizedMessage({
            kind: 'stream_end',
            sessionId: capturedSessionId,
            provider: 'grok',
          }));
        }

        ws.send(createNormalizedMessage({
          kind: 'complete',
          exitCode: code,
          isNewSession: !sessionId && !!command,
          sessionId: capturedSessionId,
          actualSessionId: finalSessionId !== capturedSessionId ? finalSessionId : undefined,
          provider: 'grok',
        }));

        if (code === 0) {
          notifyTerminalState({ code });
          resolve();
          return;
        }

        if (code === 127 || code === null) {
          const installed = await providerAuthService.isProviderInstalled('grok');
          if (!installed) {
            ws.send(createNormalizedMessage({
              kind: 'error',
              content: 'Grok CLI is not installed. Install and authenticate Grok before using this provider.',
              sessionId: finalSessionId,
              provider: 'grok',
            }));
          }
        }

        notifyTerminalState({ code });
        reject(new Error(code === null ? 'Grok CLI process was terminated' : `Grok CLI exited with code ${code}`));
      });

      grokProcess.on('error', async (error) => {
        const finalSessionId = actualSessionId || capturedSessionId || sessionId || processKey;
        activeGrokProcesses.delete(finalSessionId);
        activeGrokProcesses.delete(capturedSessionId);
        activeGrokProcesses.delete(processKey);

        const installed = await providerAuthService.isProviderInstalled('grok');
        const errorContent = !installed
          ? 'Grok CLI is not installed. Install and authenticate Grok before using this provider.'
          : error.message;

        ws.send(createNormalizedMessage({
          kind: 'error',
          content: errorContent,
          sessionId: finalSessionId,
          provider: 'grok',
        }));
        notifyTerminalState({ error });
        reject(error);
      });
    }).catch(reject);
  });
}

function abortGrokSession(sessionId) {
  const process = activeGrokProcesses.get(sessionId);
  if (!process) {
    return false;
  }

  process.kill('SIGTERM');
  activeGrokProcesses.delete(sessionId);
  return true;
}

function isGrokSessionActive(sessionId) {
  return activeGrokProcesses.has(sessionId);
}

function getActiveGrokSessions() {
  return Array.from(activeGrokProcesses.keys());
}

export {
  spawnGrok,
  abortGrokSession,
  isGrokSessionActive,
  getActiveGrokSessions,
};
