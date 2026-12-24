# Changelog

All notable changes to the AIVory Monitor Node.js Agent will be documented in this file.

This project adheres to [Semantic Versioning](https://semver.org/).

## [1.1.0] - 2026-12-23

### Added
- The agent removes passwords, tokens, keys and cookies before data leaves the process
- `flush(timeoutMs)` waits until each captured error is sent

### Fixed
- At most 100 reports wait. When more come, repeats of a waiting error go first, so a flood of one error hides no other error
- The agent does not stop to reconnect after 10 attempts. An error during an outage arrives after the outage
- The agent sends an error that ends the process before the process ends
- `shutdown()` removes only the listeners of the agent, not those of your application
- The agent does not keep the process alive
- The agent ends the process on SIGTERM and SIGINT only when your application has no own handler

### Changed
- The default of `maxDepth` is 3

## [1.0.3] - 2026-04-02

### Fixed
- Updated default WebSocket endpoint from `/monitor/agent` to `/ws/agent` to match backend routing

## [1.0.2] - 2026-02-27

### Changed
- Updated WebSocket endpoint to `wss://api.aivory.net/monitor/agent`

## [1.0.1] - 2026-02-17

### Fixed
- Release workflow and publish pipeline fixes

## [1.0.0] - 2026-02-16

### Added
- V8 Inspector Protocol integration for breakpoint support
- Automatic capture of uncaught exceptions and unhandled rejections
- AsyncLocalStorage-based request context tracking
- Source map resolution for TypeScript and transpiled code
- WebSocket connection to AIVory backend with automatic reconnection
- Configurable sampling rate, capture depth, and rate limiting
- Require hook for zero-code initialization (`node -r @aivory/monitor`)
- Express, Fastify, and NestJS middleware/plugin integrations
- Full TypeScript type definitions included
- Heartbeat and metrics reporting
