import test from 'node:test'
import assert from 'node:assert/strict'
import { ForeverWebSocket } from 'forever-websocket'
import { createPingFactory } from '../src/factories/ping.js'
import { FakeSocket, delay } from './helpers/fakeSocket.js'

test('constructor and runtime options reject invalid timer and backoff values', () => {
  const ws = new ForeverWebSocket('ws://x', { automaticOpen: false })
  const unsafeDelays = [Infinity, -Infinity, NaN, 2 ** 31, 0.5, '100']
  const assertInvalid = (options, property) => {
    const error = { name: 'RangeError', message: new RegExp(`^${property.replaceAll('.', '\\.')}`) }
    assert.throws(() => new ForeverWebSocket('ws://x', {
      ...options,
      createWebSocket: () => assert.fail('invalid options must be rejected before connecting'),
    }), error)
    assert.throws(() => ws.updateOptions(options), error)
  }

  for (const delay of unsafeDelays) {
    assertInvalid({ reconnect: { initialDelay: delay } }, 'reconnect.initialDelay')
    assertInvalid({ reconnect: { maxDelay: delay } }, 'reconnect.maxDelay')
    assertInvalid({ timeout: delay }, 'timeout')
    assertInvalid({ connectTimeout: delay }, 'connectTimeout')
    assertInvalid({ ping: { interval: delay } }, 'ping.interval')
  }

  assertInvalid({ ping: {} }, 'ping.interval')
  assertInvalid({ ping: { interval: 0 } }, 'ping.interval')
  assertInvalid({ reconnect: { initialDelay: 0 } }, 'reconnect.initialDelay')
  for (const factor of [0.5, NaN, Infinity, '2']) {
    assertInvalid({ reconnect: { strategy: 'exponential', factor } }, 'reconnect.factor')
  }
  for (const strategy of ['exponental', 'toString', null]) {
    assertInvalid({ reconnect: { strategy } }, 'reconnect.strategy')
  }
})

test('timer boundaries and timeout disabling work with null-prototype runtime options', () => {
  const maxDelay = 2 ** 31 - 1
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    timeout: maxDelay,
    connectTimeout: 1,
    reconnect: { initialDelay: 1, maxDelay, factor: 1 },
    ping: { interval: maxDelay },
  })

  assert.doesNotThrow(() => ws.updateOptions({
    __proto__: null,
    reconnect: { maxDelay },
    timeout: 0,
    connectTimeout: -1,
    ping: { interval: 1 },
  }))
})

test('an invalid runtime update leaves running timers intact', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const socket = new FakeSocket()
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    timeout: 30,
    ping: { interval: 10, data: 'heartbeat' },
    createWebSocket: () => socket,
  })
  t.after(() => ws.close())
  await ws.connect()
  socket.simulateOpen()

  assert.throws(() => ws.updateOptions({ timeout: null, ping: { interval: Infinity } }), /ping\.interval/)

  t.mock.timers.tick(10)
  assert.deepEqual(socket.sentMessages, ['heartbeat'])
  t.mock.timers.tick(20)
  assert.equal(socket.terminatedCount, 1)
})

test('updateOptions({ timeout }) enables the timeout on an instance which had none', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
  })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  assert.doesNotThrow(() => ws.updateOptions({ timeout: 30 }))

  await ws.connect()
  socket.simulateOpen()
  await delay(80)

  assert.ok(timeouts > 0)
})

test('updateOptions({ timeout }) changes an already running timeout', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    timeout: 5000,
    createWebSocket: () => (socket = new FakeSocket()),
  })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket.simulateOpen()
  ws.updateOptions({ timeout: 30 })
  await delay(100)

  assert.ok(timeouts > 0, 'the shortened timeout must take effect')
})

test('updateOptions({ ping }) enables pings on an instance which had none', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
  })

  assert.doesNotThrow(() => ws.updateOptions({ ping: { interval: 10, data: 'D' } }))

  await ws.connect()
  socket.simulateOpen()
  await delay(60)

  assert.ok(socket.sentMessages.length > 0)
})

test('updateOptions({ reconnect }) enables reconnection on an instance constructed with reconnect: null', async () => {
  let createdCount = 0
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    reconnect: null,
    createWebSocket: () => {
      createdCount += 1
      const socket = new FakeSocket(`socket${createdCount}`)
      sockets.push(socket)
      return socket
    },
  })

  assert.equal(createdCount, 1)
  await delay(10)
  ws.updateOptions({ reconnect: { initialDelay: 5, maxDelay: 5 } })
  sockets[0].simulateOpen()
  sockets[0].simulateClose()
  await delay(60)

  assert.ok(createdCount > 1, 'reconnection must have been enabled')
})

test('enabling reconnection on an open socket preserves its original connection timestamp', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  t.mock.method(Date, 'now', () => now)

  const initial = new FakeSocket('initial')
  const replacement = new FakeSocket('replacement')
  const sockets = [initial, replacement]
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => sockets.shift(),
  })
  t.after(() => ws.close())
  const connecting = []
  const reconnected = []
  ws.on('connecting', (...args) => connecting.push(args))
  ws.on('reconnected', (...args) => reconnected.push(args))

  await ws.connect()
  initial.simulateOpen()

  now = 2000
  ws.updateOptions({ reconnect: { initialDelay: 5, randomizeDelay: false } })
  initial.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()

  now = 3000
  replacement.simulateOpen()
  assert.deepEqual(connecting, [[1, 1000]])
  assert.deepEqual(reconnected, [[1, 1000]])
})

test('updating reconnect options during backoff keeps the pending retry and updates subsequent delays', async (t) => {
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => {
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => ws.close())
  const delays = []
  ws.on('delay', (retryNumber, ms) => delays.push([retryNumber, ms]))

  await ws.connect()
  sockets[0].simulateOpen()
  sockets[0].simulateClose()
  ws.updateOptions({ reconnect: { initialDelay: 1000 } })
  await delay(40)

  assert.equal(sockets.length, 2)
  sockets[1].simulateClose()
  assert.deepEqual(delays, [[1, 5], [2, 1000]])
})

test('updateOptions({ ping: null }) disables pings at runtime', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    ping: { interval: 10, data: 'D' },
    createWebSocket: () => (socket = new FakeSocket()),
  })

  await ws.connect()
  socket.simulateOpen()
  await delay(40)
  const sentBeforeDisable = socket.sentMessages.length
  assert.ok(sentBeforeDisable > 0)

  assert.doesNotThrow(() => ws.updateOptions({ ping: null }))
  await delay(40)

  assert.equal(socket.sentMessages.length, sentBeforeDisable, 'no pings after disabling')
})

test('updateOptions({ reconnect: null }) disables reconnection at runtime', async () => {
  let createdCount = 0
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    createWebSocket: () => {
      createdCount += 1
      const socket = new FakeSocket(`socket${createdCount}`)
      sockets.push(socket)
      return socket
    },
  })

  await delay(10)
  ws.updateOptions({ reconnect: null })
  sockets[0].simulateOpen()
  sockets[0].simulateClose()
  await delay(60)

  assert.equal(createdCount, 1, 'no reconnect after disabling reconnection')
})

test('updateOptions({ timeout: null }) disables the timeout at runtime', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    timeout: 20,
    createWebSocket: () => (socket = new FakeSocket()),
  })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket.simulateOpen()
  assert.doesNotThrow(() => ws.updateOptions({ timeout: null }))
  await delay(60)

  assert.equal(timeouts, 0, 'the timeout must be disabled, not turned into an immediate one')
})

test('updateOptions({ ping }) starts pings on an already open connection', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
  })

  await ws.connect()
  socket.simulateOpen()
  ws.updateOptions({ ping: { interval: 10, data: 'D' } })
  await delay(60)

  assert.ok(socket.sentMessages.length > 0)
})

test('updateOptions({ timeout }) arms the timeout on an already open connection', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
  })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket.simulateOpen()
  ws.updateOptions({ timeout: 30 })
  await delay(80)

  assert.ok(timeouts > 0)
})

test('updateOptions({ timeout }) applied while disconnected does not fire before the connection is open', async () => {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
  })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  ws.updateOptions({ timeout: 20 })
  await delay(60)
  assert.equal(timeouts, 0, 'the timeout must not be armed before the connection is open')

  await ws.connect()
  socket.simulateOpen()
  await delay(60)
  assert.ok(timeouts > 0)
})

test('pingFactory.update() does not start a stopped manager', async () => {
  let pings = 0
  const factory = createPingFactory({ interval: 10 }, () => {
    pings += 1
  })

  factory.update({ interval: 10 })
  await delay(30)
  assert.equal(pings, 0, 'update() must not start a stopped manager')

  factory.start()
  await delay(30)
  factory.stop()
  assert.ok(pings > 0)
})
