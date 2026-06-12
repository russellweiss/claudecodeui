import { WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import type { RealtimeClientConnection } from '@/shared/types.js';

/**
 * Thin transport adapter that gives WebSocket connections the same interface as
 * SSE writers used by API routes (`send`, `setSessionId`, `getSessionId`).
 */
export class WebSocketWriter {
  ws: RealtimeClientConnection;
  sessionId: string | null;
  userId: string | number | null;
  isWebSocketWriter: boolean;
  pendingCriticalMessages: unknown[];

  constructor(ws: RealtimeClientConnection, userId: string | number | null = null) {
    this.ws = ws;
    this.sessionId = null;
    this.userId = userId;
    this.isWebSocketWriter = true;
    this.pendingCriticalMessages = [];
  }

  send(data: unknown): void {
    if (this.ws.readyState === WS_OPEN_STATE) {
      this.ws.send(JSON.stringify(data));
      return;
    }

    const messageKind =
      typeof data === 'object' && data !== null && 'kind' in data
        ? (data as { kind?: unknown }).kind
        : undefined;
    if (messageKind === 'complete' || messageKind === 'error') {
      console.warn(`[WebSocketWriter] Critical "${String(messageKind)}" message dropped while socket was closed. Queuing for reconnect.`);
      this.pendingCriticalMessages.push(data);
    }
  }

  updateWebSocket(newRawWs: RealtimeClientConnection): void {
    this.ws = newRawWs;
    if (this.pendingCriticalMessages.length > 0 && newRawWs.readyState === WS_OPEN_STATE) {
      console.log(`[WebSocketWriter] Flushing ${this.pendingCriticalMessages.length} queued critical message(s)`);
      for (const message of this.pendingCriticalMessages) {
        newRawWs.send(JSON.stringify(message));
      }
      this.pendingCriticalMessages = [];
    }
  }

  setSessionId(sessionId: string): void {
    this.sessionId = sessionId;
  }

  getSessionId(): string | null {
    return this.sessionId;
  }
}
