# forever-websocket

[![CI](https://github.com/dutu/forever-websocket/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/dutu/forever-websocket/actions/workflows/ci.yml)

WebSocket client, reconnecting and isomorphic. A simple implementation.

## Features
* Uses the native WebSocket in browsers and `ws` in Node.js.
  
  See the [MDN WebSocket API](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket) and the [Node.js `ws` API](https://github.com/websockets/ws/blob/master/doc/ws.md) for transport-specific features.
* Reconnecting, if connection drops 
* Configurable reconnecting timers 
* Configurable timeouts and reconnects when no message received
* Configurable pings to keep connection alive
* Allows changing URL and parameters between reconnections

## Installation and usage

Install with `npm install forever-websocket`.

On Node.js 22.13.0 or later, use the named ESM export:

```js
import { ForeverWebSocket } from 'forever-websocket'
```

In CommonJS, Node.js loads the same class through its native ESM support:

```js
const { ForeverWebSocket } = require('forever-websocket')
```

Browser bundlers that honor the `browser` field published by the
`isomorphic-ws` dependency use the same named import and select the browser's
native WebSocket as the underlying transport.
For browser socket events such as `open` and `message`, use
`addEventListener()`, `on()`, `once()`, or the corresponding `onopen` and
`onmessage` properties. Event handler assignments take effect on the current
socket and carry over to future connections. The client's `binaryType` setting
also carries over.

### Upgrading to v2

Support for Node.js versions below 22.13.0 has been dropped. The package now
ships native ESM. The v2 browser entry exports the named `ForeverWebSocket`
class and has no default export. In v1, the browser entry exported the
underlying native WebSocket constructor as its default export. Browser
consumers using that default must switch to the named import:

```js
import { ForeverWebSocket } from 'forever-websocket'
```

## Constructor

### `new ForeverWebSocket(address[, protocol][, options])`
Parameters:

| Name                               | 	Type      | 	Attributes  | 	Default        |	Description|
|------------------------------------|---------------|--------------|-----------------|-------------|
| `address`                          | string        |              |                 |  The URL to which to connect|
| `protocol`                         | string \| string[]      | \<optional\> |                 | The list of subprotocols|
| `options`                          | object        | \<optional\> |                 | Options[^1]|
| `options.automaticOpen`            | boolean       | \<optional\> | `true`         | Controls if WebSocket should be created and connected automatically to the server. See also [`connect()`](#method-connect)|
| `options.reconnect`                | object \| `null`        | \<optional\> | `{}`            | Parameters for reconnecting. Reconnection is enabled with default values when omitted. If `null`, no reconnection will reoccur |
| `options.reconnect.strategy`       | `'fibonacci'` \| `'exponential'` | \<optional\> | `'fibonacci'`   | Backoff strategy|
| `options.reconnect.initialDelay`   | number        | \<optional\> | `50`            | Initial delay in milliseconds|
| `options.reconnect.factor`         | number        | \<optional\> | `1.5`           | Multiplicative factor for `'exponential'` backoff strategy|
| `options.reconnect.maxDelay`       | number        | \<optional\> | `10000`         | Maximum delay in milliseconds|
| `options.reconnect.randomizeDelay` | boolean       | \<optional\> | `true`          | Whether to apply up to 20% randomized jitter while keeping the delay within `maxDelay`|
|  `options.timeout`                 | number        | \<optional\> | no timeout      | Timeout in milliseconds after which the websockets reconnects when no messages are received|
|  `options.connectTimeout`          | number        | \<optional\> | no connect timeout | Timeout in milliseconds for establishing the connection, including time spent waiting for `createWebSocket`. See the [`connectTimeout` event](#event-connecttimeout). In Node.js, the underlying `ws` `handshakeTimeout` option is also passed through to the WebSocket|
| `options.ping`                     | object        | \<optional\> | no ping         | Controls how ping are sent to websocket server|
| `options.ping.interval`            | number        | \<optional\> |                 | Ping interval value in milliseconds|
| `options.ping.data`                | array \| number \| object \| string \| ArrayBuffer \| buffer | \<optional\> |                 | The data to send in the ping frame|
| `options.ping.pingFrame`           | boolean       | \<optional\> | `false`         | Specifies whether ping should be sent as a ping frame. `frame` is accepted as an alias|
| `options.ping.mask`                | boolean       | \<optional\> |  | Specifies whether `data` should be masked or not|
| `options.createWebSocket`          | function      | \<optional\> |                 | Factory that returns a new WebSocket or a promise for one. It runs whenever a new socket is needed and can supply connection-specific parameters such as a URL or headers|

If the factory returns an already-open socket, the configured pings and inactivity timeout start as soon as the client attaches it. A factory result in `CLOSING` or `CLOSED` is treated as a failed connection attempt and retried if reconnection is enabled.

In Node.js, a scheduled retry or an active `connectTimeout` keeps the process alive. Call `close()` or `terminate()` to cancel the connection attempt and automatic retries.

[^1]: Standard WebSocket options are supported, in addition options described here are implemented


## Methods

The client forwards transport methods where available and adds the methods below.


### Method: `connect()`
Starts a WebSocket connection. Call it to start the first connection when
`automaticOpen` is `false`.

`await connect()` waits for socket setup. The socket can still be `CONNECTING`
when the promise resolves. If `close()`, `terminate()`, or `connectTimeout`
cancels the attempt while the factory is pending, the promise resolves with
`undefined`. Automatic retries after a timeout proceed independently. To send
as soon as the connection opens, register an `open` listener before calling
`connect()`.

```js
const ws = new ForeverWebSocket('wss://example.com', { automaticOpen: false })
ws.once('open', () => ws.send('hello'))
await ws.connect()
```

>The method has no effect while the socket factory is pending or while the WebSocket is connecting or open.
>Use [`refresh()`](#method-refreshcode-reason) to replace an existing socket.

Calling `connect()` manually while a retry is waiting cancels that retry and resets the backoff.
Automatic retries preserve their retry number and scheduled delay.

After `close()` or `terminate()`, calling `connect()` starts a new connection
and re-enables automatic retries if reconnect is configured. A failure during
that first attempt can trigger a retry.

<br>

### Method: `send(data)`
Calls WebSocket `send()`. Strings and binary payloads such as `ArrayBuffer`,
typed arrays and `Blob` are passed to the transport directly. Other objects
are serialized as JSON.


<br>

### Method: `refresh(code, reason)`
Calls Websocket `close()`. When event `close` is emitted, WebSocket is re-newed if `reconnect` option is active.  


<br>

### Method: `close(code, reason)`
Calls Websocket `close()`. Reconnection is not attempted.

Calling `close()` from a `delay` or `connecting` listener cancels that retry.

If the socket factory is pending, the attempt is cancelled and any socket it later returns is closed.

<br>

### Method: `terminate()`
Calls Websocket `terminate()`. Reconnection is not attempted.
> Some WebSocket implementations do not support `terminate()`, in such case `close()` is called instead.

If the socket factory is pending, the attempt is cancelled and any socket it later returns is terminated or closed.

<br>

### Method: `updateOptions(options)`
Selectively updates configuration options at runtime. Options for features which were not configured in the constructor are created on demand, so e.g. `updateOptions({ timeout: 30000 })` enables the timeout, and `updateOptions({ ping: { interval: 1000 } })` enables pings.

Passing an object as `options.reconnect` preserves any pending retry and its scheduled delay. The new settings apply to subsequent delays.

Passing `null` disables a feature: it stops and removes the corresponding manager. For `timeout` and `connectTimeout`, a non-positive value has the same effect as `null`.

| Name                   | Type          | Description|
|------------------------|---------------|-------------|
| `options.reconnect`    | object \| `null` | Reconnection parameters. `null` disables reconnection|
| `options.timeout`      | number \| `null` | Inactivity timeout. `null` or `0` disables it|
| `options.connectTimeout` | number \| `null` | Connect timeout. `null` or `0` disables it|
| `options.ping`         | object \| `null` | Ping parameters. `null` disables pings|
| `options.createWebSocket` | function   | Custom WebSocket factory used when a new WebSocket is needed|


<br>

### Methods: `addListener(eventName, listener)` / `removeListener(eventName, listener)`
Aliases of [`on()`](https://nodejs.org/api/events.html#emitteroneventname-listener) and [`off()`](https://nodejs.org/api/events.html#emitteroffeventname-listener) which also register the listener on the underlying WebSocket, so that it is attached again when the WebSocket is renewed at reconnect.

Listeners registered with `on()` or `addEventListener()` are also carried across reconnects. A listener registered with `once()` or `addEventListener()` with `{ once: true }` stays registered until its first invocation, even if the socket reconnects first.

Pass `{ signal }` to `addEventListener()` to remove the registration from the client and current socket when the signal aborts. An already-aborted signal skips registration.

Each call to `on()` registers a separate listener, even when the callback is the same. Each call to `off(eventName, listener)` removes one registration.

`removeEventListener(eventName, listener, options)` matches an `addEventListener()` registration by event name, callback, and capture value. Pass a boolean or an options object with a `capture` property. Capture defaults to `false`.

### Method: `removeAllListeners([eventName])`

Removes listeners registered through the client for the given event from the current socket and future connections. Omit `eventName` to remove listeners for every event. The client's internal WebSocket handlers continue to run.

<br>

## Events

WebSocket events are delivered to registered listeners with their original parameters. In Node.js, socket errors are handled internally so that a failed handshake can proceed to `close` and retry when reconnection is enabled, even without an application `error` listener.

**In addition**, the following events are emitted:

### Event: `connecting`
* `retryNumber` - The retry number
* `lastConnectedMts` - Millisecond timestamp when the WebSocket last connected successfully, or `undefined` if it has not connected yet

It is emitted just before WebSocket tries to reconnect again.


<br>

### Event: `delay`
* `retryNumber` - The retry number that will be attempted next
* `delay` - Period of delay in milliseconds until the next connection attempt 

It is emitted when a connection attempt has failed and there needs to be a delay until the next retry.  


<br>

### Event: `reconnected`
* `retryNumber` - The number of retries needed to reconnect
* `lastConnectedMts` - Millisecond timestamp when the WebSocket last connected successfully before the outage, or `undefined` if there was no earlier successful connection

Emitted when a retry succeeds, including when a factory returns a socket that is already open. A native `open` event is forwarded if the socket emits it after attachment.


<br>

### Event: `timeout`
* lastRefreshMts - Millisecond timestamp when WebSocket connection was last refreshed, which is when connection was open or last message was received.

Emitted when the inactivity timeout expires. The client calls `terminate()` on the underlying socket when available, or requests a graceful close otherwise. If reconnection is enabled, the retry is scheduled immediately and follows the configured backoff, even if the old socket is still closing.

If the close handshake is still in progress when the retry starts, use `timeout` as the disconnect notification. The client detaches the old socket when the retry starts and ignores its eventual `close` event.


<br>

### Event: `connectTimeout`
Fires when the connection deadline expires, including while the socket factory is pending. The attempt is cancelled and a reconnect is attempted if reconnection is enabled. A pending factory can still finish, and the client closes any socket it returns after cancellation.
Once the deadline expires, the client detaches the timed-out socket so its late events cannot affect a replacement connection.

## Development

Run the same checks as CI from the repository root.

```sh
npm ci
npm test
npm run test:package
```

`npm test` includes the WebSocket integration tests, which use local servers.
`npm run test:package` lists the package contents with `npm pack --dry-run`,
then installs the tarball in a temporary project and checks its ESM and
CommonJS exports. `npm publish` runs the source test suite before publishing.
