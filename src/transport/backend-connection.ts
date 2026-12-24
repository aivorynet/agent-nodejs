import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { AgentConfig } from '../config';
import { ExceptionCapture } from '../capture/exception-handler';
import { scrub, scrubText } from '../scrub';

// eslint-disable-next-line @typescript-eslint/no-var-requires
export const AGENT_VERSION: string = require('../../package.json').version;

interface Message {
  type: string;
  payload: unknown;
  timestamp: number;
}

export interface BreakpointPayload {
  id: string;
  file_path: string;
  line_number: number;
  condition?: string;
}

export interface BackendConnectionEvents {
  'set_breakpoint': (payload: BreakpointPayload) => void;
  'remove_breakpoint': (payload: { id: string }) => void;
}

/**
 * WebSocket connection to the AIVory backend.
 */
export class BackendConnection extends EventEmitter {
  private config: AgentConfig;
  private ws: WebSocket | null = null;
  private connected = false;
  private authenticated = false;
  private reconnectAttempts = 0;
  private stopped = false;
  private reconnectDelay = 1000;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private messageQueue: { key: string; json: string }[] = [];

  constructor(config: AgentConfig) {
    super();
    this.config = config;
  }

  /**
   * Connects to the backend.
   */
  connect(): void {
    if (this.connected) {
      return;
    }

    try {
      this.ws = new WebSocket(this.config.backendUrl, {
        headers: {
          'Authorization': `Bearer ${this.config.apiKey}`
        }
      });

      this.ws.on('open', () => {
        if (this.config.debug) {
          console.log('[AIVory Monitor] WebSocket connected');
        }
        this.connected = true;
        // The agent must not keep a program alive that has nothing more to do.
        (this.ws as unknown as { _socket?: { unref(): void } })._socket?.unref();
        this.authenticate();
      });

      this.ws.on('message', (data) => {
        this.handleMessage(data.toString());
      });

      this.ws.on('close', (code, reason) => {
        if (this.config.debug) {
          console.log(`[AIVory Monitor] WebSocket closed: ${code} - ${reason}`);
        }
        this.connected = false;
        this.authenticated = false;
        this.stopHeartbeat();
        this.scheduleReconnect();
      });

      this.ws.on('error', (error) => {
        if (this.config.debug) {
          console.error('[AIVory Monitor] WebSocket error:', error.message);
        }
      });

    } catch (error) {
      if (this.config.debug) {
        console.error('[AIVory Monitor] Failed to connect:', error);
      }
      this.scheduleReconnect();
    }
  }

  /**
   * Disconnects from the backend.
   */
  disconnect(): void {
    this.stopped = true;
    this.stopHeartbeat();

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    this.connected = false;
    this.authenticated = false;
  }

  /**
   * Waits until each queued message is sent. Resolves to false when the time is over first.
   */
  async flush(timeoutMs = 3000): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (this.messageQueue.length > 0 || (this.ws?.bufferedAmount ?? 0) > 0) {
      if (this.stopped || Date.now() >= end) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return true;
  }

  /**
   * Sends an exception capture to the backend.
   */
  sendException(capture: ExceptionCapture): void {
    const payload: Record<string, unknown> = {
      exception_type: capture.exceptionType,
      message: scrubText(capture.message),
      fingerprint: capture.fingerprint,
      stack_trace: capture.stackTrace.map(frame => ({
        class_name: frame.className,
        method_name: frame.methodName,
        file_name: frame.fileName,
        file_path: frame.filePath,
        line_number: frame.lineNumber,
        column_number: frame.columnNumber,
        is_native: frame.isNative,
        source_available: frame.sourceAvailable
      })),
      local_variables: scrub(capture.localVariables),
      context: scrub(capture.context),
      captured_at: capture.capturedAt,
      agent_id: this.config.agentId,
      environment: this.config.environment,
      ...this.config.getRuntimeInfo()
    };

    // Attach cached git context (built at startup from env vars / init config)
    if (this.config.gitContext) {
      payload.git_context = this.config.gitContext;
    }

    this.send('exception', payload);
  }

  /**
   * Sends a breakpoint hit notification.
   */
  sendBreakpointHit(breakpointId: string, data: Record<string, unknown>): void {
    this.send('breakpoint_hit', {
      breakpoint_id: breakpointId,
      agent_id: this.config.agentId,
      ...data
    });
  }

  private send(type: string, payload: unknown): void {
    const message: Message = {
      type,
      payload,
      timestamp: Date.now()
    };

    const json = JSON.stringify(message);

    if (this.config.debug) {
      console.log(`[AIVory Monitor] Sending ${type}, ws=${!!this.ws}, readyState=${this.ws?.readyState}, auth=${this.authenticated}`);
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.authenticated) {
      this.ws.send(json);
      if (this.config.debug) {
        console.log(`[AIVory Monitor] Sent ${type} message`);
      }
    } else {
      this.enqueue(type, payload, json);
      if (this.config.debug) {
        console.log(`[AIVory Monitor] Queued ${type} message (queue size: ${this.messageQueue.length})`);
      }
    }
  }

  /** Keeps at most 100 messages. In a full queue a repeat goes first, so a flood of one error hides no other error. */
  private enqueue(type: string, payload: unknown, json: string): void {
    const error = payload as { exception_type?: string; stack_trace?: { file_path?: string; line_number?: number }[] };
    const place = error.stack_trace?.[0];
    const key = JSON.stringify([type, error.exception_type, place?.file_path, place?.line_number]);
    if (this.messageQueue.length >= 100) {
      const seen = new Map<string, number>();
      this.messageQueue.forEach((m) => seen.set(m.key, (seen.get(m.key) ?? 0) + 1));
      if (seen.has(key)) {
        return;
      }
      this.messageQueue.splice(Math.max(0, this.messageQueue.findIndex((m) => seen.get(m.key)! > 1)), 1);
    }
    this.messageQueue.push({ key, json });
  }

  private authenticate(): void {
    const payload: Record<string, unknown> = {
      api_key: this.config.apiKey,
      agent_id: this.config.agentId,
      hostname: this.config.hostname,
      environment: this.config.environment,
      agent_version: AGENT_VERSION,
      ...this.config.getRuntimeInfo()
    };

    // Include release context in registration so backend knows agent's version
    if (this.config.gitContext) {
      payload.git_context = this.config.gitContext;
    }

    const message: Message = {
      type: 'register',
      payload,
      timestamp: Date.now()
    };

    if (this.ws) {
      this.ws.send(JSON.stringify(message));
    }
  }

  private handleMessage(data: string): void {
    try {
      const message = JSON.parse(data);
      const type = message.type;

      if (this.config.debug) {
        console.log(`[AIVory Monitor] Received: ${type}`);
      }

      switch (type) {
        case 'registered':
          this.handleRegistered();
          break;
        case 'error':
          this.handleError(message.payload);
          break;
        case 'heartbeat_ack':
          break;
        case 'set_breakpoint':
          this.handleSetBreakpoint(message.payload);
          break;
        case 'remove_breakpoint':
          this.handleRemoveBreakpoint(message.payload);
          break;
        default:
          if (this.config.debug) {
            console.log(`[AIVory Monitor] Unhandled message type: ${type}`);
          }
      }
    } catch (error) {
      if (this.config.debug) {
        console.error('[AIVory Monitor] Error parsing message:', error);
      }
    }
  }

  private handleRegistered(): void {
    this.authenticated = true;
    this.reconnectAttempts = 0;
    this.startHeartbeat();

    // Send queued messages
    while (this.messageQueue.length > 0 && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(this.messageQueue.shift()!.json);
    }

    if (this.config.debug) {
      console.log('[AIVory Monitor] Agent registered');
    }
  }

  private handleError(payload: { code?: string; message?: string }): void {
    console.error(`[AIVory Monitor] Backend error: ${payload.code} - ${payload.message}`);

    if (payload.code === 'auth_error' || payload.code === 'invalid_api_key') {
      console.error('[AIVory Monitor] Authentication failed, disabling reconnect');
      this.disconnect();
    }
  }

  private handleSetBreakpoint(payload: BreakpointPayload): void {
    // Emit event for InspectorManager to handle
    this.emit('set_breakpoint', payload);
  }

  private handleRemoveBreakpoint(payload: { id: string }): void {
    // Emit event for InspectorManager to handle
    this.emit('remove_breakpoint', payload);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();

    this.heartbeatInterval = setInterval(() => {
      this.send('heartbeat', {
        timestamp: Date.now(),
        agent_id: this.config.agentId
      });
    }, 30000);
    this.heartbeatInterval.unref();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private scheduleReconnect(): void {
    // No limit: an agent that gives up during an outage stays silent until the next restart.
    if (this.stopped) {
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(this.reconnectDelay * Math.pow(2, Math.min(this.reconnectAttempts - 1, 6)), 60000);

    if (this.config.debug) {
      console.log(`[AIVory Monitor] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);
    }

    setTimeout(() => {
      this.connect();
    }, delay).unref();
  }

  isConnected(): boolean {
    return this.connected && this.authenticated;
  }
}
