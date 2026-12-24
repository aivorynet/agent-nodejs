/**
 * AIVory Monitor Node.js Agent
 *
 * Usage:
 * ```javascript
 * // At the very beginning of your application
 * require('@aivorynet/monitor-agent-nodejs').init({
 *   apiKey: 'your-api-key',
 *   environment: 'production'
 * });
 * ```
 */

import { AgentConfig, ConfigOptions } from './config';
import { ExceptionHandler } from './capture/exception-handler';
import { InspectorManager } from './inspector/inspector-manager';
import { AGENT_VERSION, BackendConnection } from './transport/backend-connection';

let initialized = false;
let config: AgentConfig;
let connection: BackendConnection | null = null;
let exceptionHandler: ExceptionHandler | null = null;
let inspectorManager: InspectorManager | null = null;

/**
 * Initializes the AIVory Monitor agent.
 */
export function init(options: ConfigOptions): void {
  if (initialized) {
    console.warn('[AIVory Monitor] Agent already initialized');
    return;
  }

  config = new AgentConfig(options);

  if (!config.apiKey) {
    console.error('[AIVory Monitor] API key is required. Set AIVORY_API_KEY or pass apiKey in options.');
    return;
  }

  console.log(`[AIVory Monitor] Initializing agent v${AGENT_VERSION}`);
  console.log(`[AIVory Monitor] Environment: ${config.environment}`);

  // Initialize backend connection
  connection = new BackendConnection(config);

  // Initialize V8 inspector for local variable capture and breakpoints
  // V8 Inspector is always enabled to capture local variables on exceptions
  inspectorManager = new InspectorManager(config, connection);
  inspectorManager.enable();

  // Initialize exception handler with inspector reference
  exceptionHandler = new ExceptionHandler(config, connection);
  exceptionHandler.setInspectorManager(inspectorManager);
  exceptionHandler.install();

  // Connect to backend
  connection.connect();

  // Register cleanup (NOT on 'exit' - that's synchronous and kills pending I/O)
  process.once('beforeExit', () => {
    flush().then(shutdown);
  });

  // With another listener, the program has its own shutdown. The agent must not cut it off.
  for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]] as const) {
    process.on(signal, () => {
      if (process.listenerCount(signal) === 1) {
        flush().then(() => {
          shutdown();
          process.exit(code);
        });
      }
    });
  }

  initialized = true;
  console.log('[AIVory Monitor] Agent initialized successfully');
}

/**
 * Manually capture an exception.
 */
export function captureException(error: unknown, context?: Record<string, unknown>): void {
  if (!initialized || !exceptionHandler) {
    console.warn('[AIVory Monitor] Agent not initialized');
    return;
  }

  exceptionHandler.capture(error, context);
}

/**
 * Waits until each captured error is sent. Resolves to false when the time is over first.
 */
export async function flush(timeoutMs = 3000): Promise<boolean> {
  if (!connection) {
    return true;
  }
  const end = Date.now() + timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
  await Promise.race([exceptionHandler?.settled(), timeout]);
  clearTimeout(timer);
  return connection.flush(Math.max(0, end - Date.now()));
}

/**
 * Set a custom context that will be sent with all captures.
 */
export function setContext(context: Record<string, unknown>): void {
  if (!initialized || !config) {
    console.warn('[AIVory Monitor] Agent not initialized');
    return;
  }

  config.setCustomContext(context);
}

/**
 * Set the current user for context.
 */
export function setUser(user: { id?: string; email?: string; username?: string }): void {
  if (!initialized || !config) {
    console.warn('[AIVory Monitor] Agent not initialized');
    return;
  }

  config.setUser(user);
}

/**
 * Shuts down the agent.
 */
export function shutdown(): void {
  if (!initialized) {
    return;
  }

  console.log('[AIVory Monitor] Shutting down agent');

  if (exceptionHandler) {
    exceptionHandler.uninstall();
  }

  if (inspectorManager) {
    inspectorManager.disable();
  }

  if (connection) {
    connection.disconnect();
  }

  initialized = false;
}

/**
 * Check if the agent is initialized.
 */
export function isInitialized(): boolean {
  return initialized;
}

// Express middleware
export function expressErrorHandler() {
  return (err: Error, req: any, res: any, next: any) => {
    captureException(err, {
      request: {
        method: req.method,
        url: req.url,
        headers: req.headers,
        query: req.query,
        body: req.body
      }
    });
    next(err);
  };
}

// Re-export types
export { ConfigOptions } from './config';
