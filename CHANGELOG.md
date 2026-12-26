# Changelog

## 2.0.0

### Breaking Changes
* Node.js 22.13.0 or later is now required.
* The package is now distributed as native ESM. The Babel toolchain, generated CommonJS build, and separate browser shim have been removed. CommonJS consumers on Node.js 22.13.0 or later load the named export through Node.js's native ESM support.
* Browser consumers must replace the previous default import, which exposed the underlying WebSocket constructor, with the named `ForeverWebSocket` export.

### Added
* Full browser `EventTarget` support, including `onopen`, `onmessage`, `onerror`, and `onclose` handlers; `EventListener` objects; `{ once }`, `{ capture }`, and `{ signal }` listener options; `dispatchEvent()`; and preservation of event handlers and `binaryType` across reconnects.
* `removeAllListeners([eventName])`, which removes client listeners from the current socket and all future connections without removing the client's internal WebSocket handlers.
* Package-level tests that install the generated tarball and verify both ESM and CommonJS exports, plus a GitHub Actions matrix covering the minimum supported Node.js version through Node.js 26.

### Changed
* `connect()` now tracks a specific connection attempt and resolves after socket setup or when that attempt is cancelled, including while an asynchronous `createWebSocket` factory is pending.
* `options.connectTimeout` now covers both `createWebSocket` and the WebSocket handshake. A timed-out socket is detached before retrying so late events cannot affect its replacement.
* `send()` passes binary payloads directly to the transport and only serializes other objects as JSON.
* Binary and browser events are delivered through the same listener registration system as Node.js transport events, with listener identity, capture, duplicate registration, and one-shot semantics preserved across reconnects.
* Updates to reconnect options preserve a pending retry and apply the new settings to subsequent delays.
* The test suite now includes real WebSocket integration tests and uses npm instead of Yarn.

### Fixed
* Rejected Node.js WebSocket handshakes now close and retry even when the application has no `error` listener.
* Reconnect retry numbers and `reconnected` events are emitted reliably, with each event reporting the last successful connection time. This also applies when a factory returns an already-open socket.
* Randomized reconnect delays are now kept within `maxDelay`.
* Scheduled retries and pending `connectTimeout` deadlines keep the Node.js process alive until they complete or are cancelled.
* Calling `connect()` during reconnect backoff cancels the pending retry and resets the backoff. Calling `connect()` after `close()` or `terminate()` restarts retries after a failed first attempt.
* Duplicate `connect()` calls no longer invoke a pending socket factory more than once, and late factory results or rejections cannot disrupt a newer connection.
* `close()` and `terminate()` cancel pending factories, resolve the associated `connect()` promise, and close or terminate sockets returned after cancellation.
* Inactivity timeouts can start a retry while an old socket is still closing; the old socket is detached and its eventual `close` event cannot schedule a duplicate retry.
* Closed and superseded sockets release their internal connection handlers and application listener registrations.
* Throwing event listeners no longer prevent reconnect scheduling, socket cleanup, or other recovery actions.
* `addEventListener()` abort signals remove only their registration from the client, the current socket, and future sockets.

## 1.1.0

### Fixed
* `addListener()` and `removeListener()` now register and detach listeners on the underlying WebSocket. Previously they were inherited from the EventEmitter and bypassed that logic, so `addListener()` never received socket messages and `removeListener()` did not stop delivery.
* Recovery actions (reconnect scheduling, `refresh()`, `connect()`) now run even when a listener of the `error`, `connecting`, `timeout` or `delay` event throws. Previously a throwing listener silently cancelled the self-healing.
* `updateOptions()` can now enable a feature which was not configured in the constructor (`reconnect`, `timeout`, `ping`, `connectTimeout`) and can disable a feature by passing `null` (or a non-positive value for the timeouts).
* `options.ping.pingFrame` is now honored. Previously only the undocumented `ping.frame` option was read.
* `updateOptions({ timeout })` now takes effect. The timeout manager used Node's `timer.refresh()`, which re-armed the timer with the previous duration.
* Throwing `error` listeners no longer leave `this.ws` pointing at a failed socket.
* Replicated WebSocket properties (`url`, `protocol`, `bufferedAmount`, `extensions`, `binaryType`) return sane defaults instead of throwing before a socket exists (e.g. with `automaticOpen: false`, or while a socket is being recreated). A `binaryType` set before connecting is applied to the WebSocket.
* The reconnection retry counter now increases across attempts and the `reconnected` event is emitted again. `connect()` no longer resets the reconnect manager before the connection is open.
* A late `close` event from a socket which has already been superseded no longer schedules an extra reconnect.
* The inactivity timeout is reset by inbound `ping` frames as well as `pong` frames and messages.
* `terminate()` now stops the connection managers, as documented. It was shadowed by the replicated WebSocket method.

### Added
* `options.connectTimeout` and the `connectTimeout` event. A connection which is not established in time is closed and a reconnect is attempted (if reconnection is enabled).
* `connect()` is now a no-op while the connection is `CONNECTING`; use `refresh()` to force a new connection.
* `test/` suite using the built-in `node:test` runner, and a post-build step which makes the emitted CommonJS entry point resolvable.

### Changed
* The declared Node.js requirement is now `>=18` (it previously said `>=10`, which the source never supported).
* Documentation corrected: `randomizeDelay` is a boolean which defaults to `true`, `reconnect` is enabled by default (only `null` disables it), and `createWebSocket` is the documented option name.
* Removed the unused `lodash` and `@babel/register` dependencies.
