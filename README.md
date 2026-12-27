# forever-websocket

[![CI](https://github.com/dutu/forever-websocket/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/dutu/forever-websocket/actions/workflows/ci.yml)

A lightweight WebSocket client for Node.js with automatic reconnection, configurable backoff, heartbeats and timeouts.

## Contents

* [Installation](#installation)
* [Quick start](#quick-start)
* [Configuration](#configuration)
* [Methods](#methods)
* [Event listeners](#event-listeners)
* [Events](#events)
* [Node.js transport](#nodejs-transport)
* [Migrating to v2](#migrating-to-v2)
* [Advanced usage](#advanced-usage)
* [Development](#development)
* [Release history](#release-history)
* [License](#license)

## Installation

Version 2 targets Node.js exclusively and requires Node.js 22.13.0 or later.

```sh
npm install forever-websocket
```

The package exports the named `ForeverWebSocket` class as a native ES module:

```js
import { ForeverWebSocket } from 'forever-websocket'
```

CommonJS applications on supported Node.js versions can load the same class:

```js
const { ForeverWebSocket } = require('forever-websocket')
```

## Quick start

### Connect and exchange messages

Replace `wss://example.com/ws` with the URL of your WebSocket server.

```js
import { ForeverWebSocket } from 'forever-websocket'

const ws = new ForeverWebSocket('wss://example.com/ws', {
  automaticOpen: false,
  connectTimeout: 10000
})

ws.on('open', () => {
  console.log('Connected')
  ws.send('hello')
})

ws.on('message', (data, isBinary) => {
  console.log(isBinary ? data : data.toString())
})

ws.on('error', (error) => {
  console.error('WebSocket error', error)
})

ws.on('delay', (retryNumber, delay) => {
  console.log(`Retry ${retryNumber} in ${delay} ms`)
})

await ws.connect()
```

Connections open automatically by default. Setting `automaticOpen: false` lets you register handlers before starting the first connection. `await ws.connect()` waits for socket setup, **not** for the connection to open. Send messages from an `open` handler or when the socket is open.

If the connection drops, the client creates a new WebSocket automatically. Registered listeners remain active across reconnections. The `open` handler runs whenever the transport emits an `open` event, including after a normal reconnection.

### Restore application state after reconnecting

WebSocket reconnection does not restore server-side subscriptions or authentication. Send subscription messages again on `open` (after authentication, if required by the server). For example, on a server that accepts JSON subscriptions:

```js
ws.on('open', () => {
  ws.send({ action: 'subscribe', channel: 'updates' })
})
```

Register this handler before connecting. Adapt the message to your server's protocol. Objects passed to `send()` are serialized to JSON; incoming messages are not automatically parsed. Messages sent while disconnected are not buffered or replayed.

### Stop the connection

```js
ws.close()
```

This stops automatic reconnection. Call `connect()` to start again. Use `refresh()` instead if you want to close the current socket and reconnect automatically.

## Configuration

### Constructor

`new ForeverWebSocket(address[, protocol][, options])`

* `address` — WebSocket URL.
* `protocol` — optional subprotocol string or array of strings.
* `options` — optional configuration object. If no subprotocol is needed, pass it as the second argument.

All durations are in milliseconds. Reconnection is enabled by default; timeouts and heartbeats are opt-in.

| Option | Description | Default |
| --- | --- | --- |
| `automaticOpen` | Start connecting on construction | `true` |
| `reconnect` | Reconnection options; `null` disables automatic retries | Enabled |
| `connectTimeout` | Maximum time allowed for socket creation and connection establishment | Disabled |
| `timeout` | Maximum inactivity period on an open connection | Disabled |
| `ping` | Periodic heartbeat options; `null` disables heartbeats | Disabled |
| `createWebSocket` | Custom function returning a new socket or a promise for one | Built-in transport |

Use finite timer durations of at least 1 ms when enabled. Set `timeout` or `connectTimeout` to `null` or a finite non-positive number to disable it. See [configuration limits](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#configuration-limits) for validation rules.

Additional constructor options are passed to the default transport as [`ws` client options](https://github.com/websockets/ws/blob/master/doc/ws.md#new-websocketaddress-protocols-options), including headers and `handshakeTimeout`. A custom factory is responsible for configuring its own socket.

### Reconnection

| `reconnect` option | Description | Default |
| --- | --- | --- |
| `strategy` | `'fibonacci'` or `'exponential'` backoff | `'fibonacci'` |
| `initialDelay` | Initial retry delay | `50` |
| `maxDelay` | Maximum retry delay | `10000` |
| `factor` | Multiplier for exponential backoff (finite number of at least 1) | `1.5` |
| `randomizeDelay` | Apply up to 20% jitter without exceeding `maxDelay` | `true` |

The backoff resets after a successful connection. Retries continue until a connection succeeds or reconnection is stopped or disabled. Use `reconnect: null` for a single connection attempt.

### Timeouts and heartbeats

`connectTimeout` covers the time spent creating the socket (including an asynchronous factory) and waiting for it to open. `timeout` monitors activity **after** the connection opens. Incoming messages reset the inactivity timer, as do incoming ping and pong frames. Choose an inactivity timeout appropriate for your server; quiet but healthy connections can otherwise be closed.

For example, to send an application-level heartbeat every 20 seconds and recover from inactivity after 60 seconds:

```js
const ws = new ForeverWebSocket('wss://example.com/ws', {
  connectTimeout: 10000,
  timeout: 60000,
  reconnect: { initialDelay: 1000, maxDelay: 30000 },
  ping: { interval: 20000, data: { type: 'ping' } }
})
```

Use a heartbeat payload recognized by your server. Heartbeats only run while the socket is open; sending a ping does not itself reset the inactivity timer.

| `ping` option | Description | Default |
| --- | --- | --- |
| `interval` | Time between heartbeats; required when enabling ping | None |
| `data` | Payload to send, up to 125 bytes for a protocol ping | None |
| `pingFrame` | Send a WebSocket protocol ping frame | `false` |
| `mask` | Optional masking flag for protocol ping frames | Transport default |

`frame` is accepted as an alias for `pingFrame`. See [Advanced usage](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#heartbeats-and-inactivity) for protocol-level heartbeat behavior.

## Methods

The client forwards the public transport properties and methods listed under [Node.js transport](#nodejs-transport).

| Method | Description |
| --- | --- |
| `connect()` | Start a connection; resolves when socket setup finishes or is cancelled, not necessarily when open |
| `send(data)` | Send strings, binary data or JSON-serialized objects on the current open socket |
| `refresh([code, reason])` | Close the current socket; reconnect if enabled |
| `close([code, reason])` | Close gracefully and stop all automatic retries |
| `terminate()` | Forcibly close the current socket and stop retries |
| `updateOptions(options)` | Change connection-management options at runtime |

`readyState` reflects the current transport's state, or is `undefined` if there is no socket. `send()` does not queue messages when offline. Call it only when the connection is open.

### Update options at runtime

```js
ws.updateOptions({
  timeout: 60000,
  reconnect: { maxDelay: 30000 }
})
```

Supported keys are `reconnect`, `timeout`, `connectTimeout`, `ping` and `createWebSocket`. Passing `null` disables reconnection, timeouts or heartbeats. See [runtime configuration](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#runtime-configuration) for details.

## Event listeners

### EventEmitter API (recommended)

`ForeverWebSocket` extends Node.js `EventEmitter`. Use the following methods to manage function listeners on the client rather than registering them directly on the underlying socket.

| Method | Description |
| --- | --- |
| `on(eventName, listener)` | Register a listener that persists across reconnects |
| `once(eventName, listener)` | Register a listener that runs at most once, even across reconnects |
| `off(eventName, listener)` | Remove the last matching registration |
| `addListener(eventName, listener)` | Alias of `on()` |
| `removeListener(eventName, listener)` | Alias of `off()` |
| `removeAllListeners([eventName])` | Remove client listener registrations for one event or all events |
| `listeners(eventName)` | Return the registered callback functions |
| `listenerCount(eventName[, listener])` | Count client listener registrations |
| `eventNames()` | List events with listeners registered on the client |

Listeners registered through `on()`, `once()` and `addListener()` are automatically attached to each replacement socket for transport events. Removed listeners are not attached again. Removing all listeners does not remove internal connection handlers, listeners added directly to the transport or event handler properties.

The full inherited EventEmitter API is **not** forwarded to the socket. In particular, `prependListener()` and `prependOnceListener()` register listeners on the client only and must not be used to subscribe to transport events. `emit()` emits locally on the client, not on the transport or over the network. The [advanced event handling guide](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#other-eventemitter-methods) explains this distinction.

### WebSocket-style API

For the transport's `open`, `message`, `error` and `close` events, you can alternatively use:

* `addEventListener(eventName, listener[, { once }])` — register a function receiving a WebSocket event object. Pass `{ once: true }` to invoke it at most once.
* `removeEventListener(eventName, listener)` — remove the matching WebSocket-style registration.

For example, to receive just the first message, even if a reconnect occurs before it arrives:

```js
ws.addEventListener('message', (event) => {
  console.log(event.data)
}, { once: true })
```

Only the `once` option is supported. Use the EventEmitter API for other transport events, connection-management events and factory errors.

The `onopen`, `onmessage`, `onerror` and `onclose` properties also accept function callbacks and persist across reconnects. Assign `null` to clear them.

## Events

### Transport events

With `on()` or `once()`, transport events use the native [`ws` event arguments](https://github.com/websockets/ws/blob/master/doc/ws.md#class-websocket).

| Event | Listener arguments | When emitted |
| --- | --- | --- |
| `open` | None | A connection opens |
| `message` | `data`, `isBinary` | A message arrives |
| `error` | `error` | A transport error occurs; factory failures can also emit this event on the client |
| `close` | `code`, `reason` | The current transport emits a close event |
| `ping` | `data` | A protocol ping frame arrives |
| `pong` | `data` | A protocol pong frame arrives |

Other native `ws` events can also be handled using `on()` or `once()`. Incoming message data is not automatically decoded or parsed as JSON. For text messages, use `data.toString()`. The `close` reason is a Buffer. For timeouts, listen to the dedicated events below; a timeout may release the socket before its `close` event is delivered.

### Connection-management events

Handle the following client events using `on()` or `once()`.

| Event | Arguments | When emitted |
| --- | --- | --- |
| `connecting` | `retryNumber`, `lastConnectedMts` | Just before an automatic retry starts |
| `delay` | `retryNumber`, `delay` | When scheduling the next automatic retry |
| `reconnected` | `retryNumber`, `lastConnectedMts` | When an automatic retry connects successfully, before the client's `open` listeners |
| `timeout` | `lastRefreshMts` | When the inactivity timeout expires |
| `connectTimeout` | None | When the connection establishment deadline expires |

Retry numbers start at `1`. `lastConnectedMts` is the timestamp of the previous successful connection in the current connection lifecycle, or `undefined` if none has succeeded. `lastRefreshMts` is the timestamp when the inactivity timer was last reset. Both timestamps are Unix milliseconds.

Use `open` for authentication and restoring subscriptions, and `reconnected` for reconnect-specific notifications. See [connection lifecycle](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#connection-lifecycle) for event ordering and the already-open factory case.

## Node.js transport

The client uses [`ws`](https://github.com/websockets/ws/blob/master/doc/ws.md) directly. It exposes `ping()`, `pong()`, `pause()`, `resume()`, `binaryType`, `bufferedAmount`, `extensions`, `isPaused`, `protocol`, `readyState`, `url`, the ready-state constants and the four WebSocket event handler properties. The active transport is accessible through `ws.ws`.

With the built-in transport, `binaryType` defaults to `'nodebuffer'`, including when no socket is attached. Values assigned through the client persist across reconnects.

A custom factory can return a `ws` instance or a compatible Node.js transport. See [the transport requirements](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md#custom-websocket-factories).

## Migrating to v2

* Node.js 22.13.0 or later is required.
* The package ships native ESM only. CommonJS can still use the named export through native Node.js ESM interoperability.

## Advanced usage

See [ADVANCED_USAGE.md](https://github.com/dutu/forever-websocket/blob/master/ADVANCED_USAGE.md) for custom WebSocket factories, reconnect lifecycle details, event handling, timeouts and transport options.

## Development

See [DEVELOPMENT.md](https://github.com/dutu/forever-websocket/blob/master/DEVELOPMENT.md) for development setup, tests, package verification and CI.

## Release history

See [GitHub Releases](https://github.com/dutu/forever-websocket/releases).

## License

[MIT](LICENSE)
