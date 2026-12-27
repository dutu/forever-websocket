# Advanced usage

See the [README](README.md) for installation, quick start and the main API reference.

## Contents

* [Connection lifecycle](#connection-lifecycle)
* [Custom WebSocket factories](#custom-websocket-factories)
* [Heartbeats and inactivity](#heartbeats-and-inactivity)
* [Configuration limits](#configuration-limits)
* [Runtime configuration](#runtime-configuration)
* [Event listeners](#event-listeners)
* [Errors and application recovery](#errors-and-application-recovery)

## Connection lifecycle

The client owns one current transport. When a connection closes and automatic reconnection is enabled, it schedules a retry using the configured backoff. Each retry creates a new transport.

* `connect()` starts a connection when no factory is pending and no socket is connecting or open. While a connection attempt is pending, another call has no effect; it does not wait for that existing attempt.
* `await connect()` waits for socket setup, not the WebSocket handshake. A cancelled attempt can resolve without a socket. Wait for `open` before sending, unless you explicitly supplied an already-open factory result.
* Calling `connect()` manually while a retry is waiting cancels that retry and restarts the backoff. A manual connection is not reported as an automatic `reconnected` event.
* `refresh()` closes the current socket so the normal `close` event initiates reconnection when enabled. It is not a request to cancel a pending factory or to start a connection when no transport exists. Use `close()` or `terminate()` to cancel a pending attempt.
* `close()` and `terminate()` stop retries and cancel pending attempts. If a custom factory later returns a socket, the client closes or terminates that socket. Call `connect()` to restart, with retries enabled if configured.

The `connecting` event is specific to automatic retries, not the initial connection. `delay` announces each scheduled retry. Both can be used to cancel a retry by calling `close()` inside the listener.

On a successful automatic retry, the client updates its connection state, resets the backoff and emits `reconnected` **before** `open` listeners registered on the client are invoked. If a custom factory returns an already-open socket, the client emits `reconnected` without replaying `open`. Use `open` for authentication and restoring subscriptions, and `reconnected` for monitoring or reconnect-specific notifications. Avoid performing the same setup in both handlers.

The `lastConnectedMts` argument of `connecting` and `reconnected` refers to the previous successful connection, including connections established before reconnection was enabled. A manual `connect()` that starts a new attempt resets this timestamp history. Until a connection succeeds in that lifecycle, the value is `undefined`.

`ws.ws` refers to the current underlying transport if one exists. Prefer the public client methods. Registrations made directly on the transport do not automatically carry over to future sockets. `readyState` may become `undefined` after a closed transport is released.

In Node.js, scheduled reconnect delays and active `connectTimeout` deadlines keep the process alive. Call `close()` or `terminate()` when shutting down an application.

## Custom WebSocket factories

Use `createWebSocket` when the URL, headers or authentication credentials need to change between connection attempts.

The factory is called without arguments whenever a new socket is needed, including on the initial connection. It can return a fresh WebSocket or a promise resolving to one. The factory is responsible for all transport constructor parameters; the wrapper does not pass its address, protocol or additional constructor options to the factory.

Return a `ws` instance or a compatible Node.js transport. Compatible sockets use `ws` ready-state values and implement the Node.js EventEmitter methods `on()`, `once()` and `removeListener()`, with the same event arguments as `ws`. The client uses `send()`, `close()`, `terminate()` and `ping()` for transport operations. Implement the corresponding `ws` methods and properties for any other API you use, including `addEventListener()` and `removeEventListener()` for WebSocket-style listeners.

### Dynamic URL or headers

To construct sockets with `ws` in application code, install it as a direct dependency:

```sh
npm install ws
```

```js
import { ForeverWebSocket } from 'forever-websocket'
import WebSocket from 'ws'

const address = 'wss://example.com/ws'
const ws = new ForeverWebSocket(address, {
  automaticOpen: false,
  connectTimeout: 10000,
  createWebSocket: () => new WebSocket(address, {
    headers: {
      Authorization: `Bearer ${process.env.WS_TOKEN}`
    }
  })
})

ws.on('error', (error) => console.error('Connection error', error.message))
ws.on('open', () => console.log('Connected'))

await ws.connect()
```

Replace the URL and authorization scheme with those used by your server. Set `WS_TOKEN` before running the example; never commit credentials. For an expiring token, obtain a fresh token inside an asynchronous factory before constructing the socket.

### Factory deadlines and already-open sockets

`connectTimeout` applies to the whole attempt, including the time spent waiting for the factory. A timeout releases the pending `connect()` call and triggers a retry if enabled. It does not cancel the factory's own asynchronous work; any socket returned after cancellation is discarded. Arrange cancellation of external token requests or other resources yourself if necessary.

Prefer returning a newly created socket before it opens. If the factory returns an already-open socket, the client starts its configured ping and inactivity timers immediately. A successful automatic retry emits `reconnected`, but an earlier `open` event is not replayed. A socket returned in `CLOSING` or `CLOSED` is treated as a failed attempt.

## Heartbeats and inactivity

There are two distinct heartbeat mechanisms:

* Application-level heartbeat: `ping.data` is sent using the normal `send()` method, including JSON serialization of objects. Configure the payload and interval according to the server's protocol.
* Protocol-level WebSocket control frame: set `ping.pingFrame: true` to send a WebSocket ping frame using the transport's `ping()` method. The payload can be up to 125 bytes (measured in UTF-8 bytes for strings). This limit does not apply to application-level heartbeat messages.

To enable protocol-level ping/pong:

```js
import { ForeverWebSocket } from 'forever-websocket'

const ws = new ForeverWebSocket('wss://example.com/ws', {
  ping: { interval: 20000, pingFrame: true },
  timeout: 60000
})
```

`ping.mask` is forwarded to the Node.js `ping()` method if supplied. `frame` is an alias for `pingFrame`; the `pingFrame` option takes precedence when both are supplied.

The inactivity timer starts when the connection opens and resets on incoming messages and incoming ping and pong frames. It does not validate the contents of heartbeat responses. On expiry, the client emits `timeout`, terminates the transport, and schedules recovery according to the backoff when enabled. The old socket can still be closing when recovery starts; listen to `timeout` as the disconnect notification in this case, rather than assuming a `close` event will always be delivered.

A connection establishment timeout emits `connectTimeout`, cancels the attempt and detaches the timed-out socket, so late events from it do not affect the replacement. Neither `timeout` nor `connectTimeout` enables automatic reconnects if `reconnect` is disabled.

## Configuration limits

The same validation rules apply to constructor options and runtime updates:

* `reconnect.initialDelay`, `reconnect.maxDelay`, `ping.interval` and enabled `timeout` or `connectTimeout` values must be finite numbers between 1 and 2,147,483,647 ms, inclusive (Node.js's maximum supported timer delay).
* `timeout` and `connectTimeout` can be disabled with `null` or a finite non-positive number. Disable automatic retries or heartbeats with `reconnect: null` or `ping: null`, respectively.
* `reconnect.factor`, when supplied, must be a finite number of at least 1.
* `reconnect.strategy`, when supplied, must be `'fibonacci'` or `'exponential'`.
* Protocol ping payloads cannot exceed 125 bytes. See [Heartbeats and inactivity](#heartbeats-and-inactivity).

Invalid timer values, backoff factors, reconnect strategies and oversized protocol ping payloads throw a `RangeError`. Runtime updates are validated against the merged settings before they take effect, so a rejected validation leaves the existing settings and active timers unchanged.

## Runtime configuration

`updateOptions(options)` changes selected connection-management options on the existing client. Unspecified options remain unchanged. Supported keys:

| Key | Behaviour |
| --- | --- |
| `reconnect` | Merge new backoff settings; `null` disables retries and cancels a pending retry |
| `timeout` | Set or disable the inactivity timer; a positive value starts or resets it if the socket is open |
| `connectTimeout` | Set or disable the connection deadline; a positive value restarts the deadline if an attempt is pending or connecting |
| `ping` | Merge heartbeat settings; `null` stops heartbeats |
| `createWebSocket` | Replace the factory used for future attempts |

Specify `ping.interval` when enabling heartbeats. Later heartbeat updates can omit it to keep the current interval. See [configuration limits](#configuration-limits) for option validation.

Updating `reconnect` with an object preserves an already scheduled retry and its delay; the backoff calculation restarts with the updated settings for subsequent delays. Features that were disabled at construction can be enabled later. Enabling reconnection on a disconnected client does not itself initiate a new connection; use `connect()`.

```js
ws.updateOptions({ ping: { interval: 15000, data: { type: 'ping' } } })
ws.updateOptions({ timeout: 45000 })
ws.updateOptions({ ping: null, timeout: null })
```

Constructor-only options such as the subprotocol and default transport headers are not changed by `updateOptions()`. Use a custom factory to change transport parameters on subsequent attempts.

## Event listeners

### EventEmitter callbacks

Use `on()` (or its alias `addListener()`) for persistent listeners and `once()` for one-shot listeners. Both APIs accept functions. The [README](README.md#eventemitter-api-recommended) lists the supported listener-management and inspection methods.

Transport callbacks receive the native `ws` arguments, rather than a WebSocket event object. For example, text messages are typically delivered as a Buffer, with `isBinary` set to `false`:

```js
ws.on('message', (data, isBinary) => {
  console.log(isBinary ? data : data.toString())
})
```

Connection-management events (such as `delay`, `reconnected` and `timeout`) are emitted on the client, with the positional arguments in the [README](README.md#connection-management-events). A factory failure also emits `error` on the client with an Error rather than a WebSocket event object.

For a regular function callback, `this` is the underlying transport when it emits the event, and the `ForeverWebSocket` instance when the client emits the event. Use the client reference for reconnection-aware operations, not the callback's `this`.

### WebSocket-style callbacks

For `open`, `message`, `error` and `close` emitted by the transport, `addEventListener()` delivers a `ws` event object. For example, a message event exposes `event.data`, a close event exposes `event.code`, `event.reason` and `event.wasClean`, and an error event exposes `event.error` and `event.message`.

```js
ws.addEventListener('message', (event) => {
  console.log(event.data)
}, { once: true })
```

The optional `{ once: true }` removes the registration before its first invocation. Without it, the listener remains registered until removed. Only function callbacks and the `once` option are supported; there is no `handleEvent()`, `capture`, `passive` or `signal` support. This is a convenience API for Node.js, not a browser EventTarget implementation.

The `onopen`, `onmessage`, `onerror` and `onclose` properties receive the same transport event objects. They each hold one function and are preserved across replacement sockets. Assign `null` to clear a property. Use `on()` instead for client lifecycle events, factory errors and other `ws` events.

### Listener lifetime and removal

All listeners registered through the supported listener APIs are retained across reconnects until removed. A one-shot registration is removed before its first invocation, whether the event is emitted by the client or its transport.

* `on()` and `addListener()` create a new registration each time, including for the same callback. `once()` also creates a separate registration.
* `off(eventName, listener)` and `removeListener(eventName, listener)` remove the most recent matching registration; this can also remove a WebSocket-style registration. Omitting the listener removes all client registrations for that event.
* `addEventListener()` keeps one WebSocket-style registration per event and callback, even if called again with a different `once` option.
* `removeEventListener(eventName, listener)` removes only the matching WebSocket-style registration.
* `removeAllListeners([eventName])` removes client listener registrations for one event or for all events if omitted, without stopping internal connection management. It does not clear event handler properties or listeners independently registered on `ws.ws`.

To remove a specific registration, keep a reference to the original callback:

```js
const onMessage = (data) => console.log(data.toString())

ws.on('message', onMessage)
ws.off('message', onMessage)
```

### Other EventEmitter methods

The client inherits from Node.js EventEmitter but does not proxy every inherited method to its transport.

| Method | Scope and behaviour |
| --- | --- |
| `listeners(eventName)` | Returns the original callback functions registered on the client, including pending one-shot and WebSocket-style registrations |
| `listenerCount(eventName[, listener])` | Counts matching client registrations; duplicate registrations count separately |
| `eventNames()` | Returns names of events with client listeners |
| `emit(eventName, ...args)` | Emits synchronously on the client only; useful for application-defined events, not for sending messages or simulating transport state |
| `prependListener()`, `prependOnceListener()` | Inherited methods that register on the client only; they are not attached to the transport, including after reconnects. Do not use them to listen for socket events |
| `setMaxListeners()`, `getMaxListeners()` | Apply to the client emitter, not the underlying transport |
| `rawListeners(eventName)` | Exposes internal registration wrappers; use `listeners()` for application callbacks |

The listener inspection methods describe the client registry, not the underlying socket's complete listener list. They do not include internal transport handlers, separately assigned event handler properties or listeners registered directly on the socket.

Node.js `newListener` and `removeListener` notifications concern registrations on the client itself. An explicit `emit()` uses the arguments supplied by the caller and does not create WebSocket event objects. Unlike the native EventEmitter, emitting `error` on the client with no registered error listener returns `false` rather than throwing. User callback exceptions can still propagate.

## Errors and application recovery

Listen for `error`, `timeout`, `connectTimeout` and `close` as appropriate for your application. Node.js `ws` socket errors are internally handled so that a failed handshake can proceed through `close` and normal retry handling even without an application error listener. A failed factory can emit `error` directly, and retries proceed when configured. An exception thrown by a user listener can still propagate; handle errors within application callbacks.

The client restores the connection and registered listeners, not the application protocol. Applications are responsible for:

* Re-authentication and restoring subscriptions after reconnecting.
* Refreshing snapshots or recovering missed updates when required.
* Correlating replies and deciding whether an unacknowledged request should be retried.
* Preventing duplicate processing. `send()` does not buffer or automatically resend messages after a reconnect.

Check the state of the remote service before retrying operations whose outcome is uncertain; a request may already have been processed before the connection failed.
