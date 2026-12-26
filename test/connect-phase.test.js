import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket, delay } from './helpers/fakeSocket.js'
import { runScenario } from './helpers/runScenario.js'

test('without connectTimeout a socket stuck in CONNECTING produces no events and no retry', async () => {
  let createdCount = 0
  const ws = new ForeverWebSocket('ws://x', {
    timeout: 30,
    reconnect: { initialDelay: 10, maxDelay: 10 },
    createWebSocket: () => {
      createdCount += 1
      return new FakeSocket() // never opens, never closes
    },
  })
  let timeouts = 0
  let connecting = 0
  ws.on('timeout', () => {
    timeouts += 1
  })
  ws.on('connecting', () => {
    connecting += 1
  })

  await delay(120)

  assert.equal(ws.readyState, FakeSocket.CONNECTING)
  assert.equal(timeouts, 0, 'the inactivity timeout is not armed before `open`')
  assert.equal(connecting, 0)
  assert.equal(createdCount, 1)
})

test('connectTimeout aborts a stuck connection and reconnects', async (t) => {
  let createdCount = 0
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    connectTimeout: 30,
    reconnect: { initialDelay: 5, maxDelay: 5 },
    createWebSocket: () => {
      createdCount += 1
      const socket = new FakeSocket(`socket${createdCount}`)
      sockets.push(socket)
      return socket
    },
  })
  t.after(() => ws.close())
  let connectTimeouts = 0
  let connecting = 0
  ws.on('connectTimeout', () => {
    connectTimeouts += 1
  })
  ws.on('connecting', () => {
    connecting += 1
  })

  await delay(120)

  assert.ok(connectTimeouts > 0)
  assert.ok(connecting > 0)
  assert.ok(createdCount > 1)
  assert.ok(sockets[0].terminatedCount > 0, 'the pending socket must be forcibly closed')
})

test('connectTimeout detaches a timed-out socket before its replacement opens', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  class DelayedCloseSocket extends EventTarget {
    onclose = null

    constructor(readyState) {
      super()
      this.readyState = readyState
    }

    close() {
      if (this.readyState !== FakeSocket.CLOSED) this.readyState = FakeSocket.CLOSING
    }

    finishClose() {
      this.readyState = FakeSocket.CLOSED
      const event = new Event('close')
      this.dispatchEvent(event)
      this.onclose?.(event)
    }
  }

  const original = new DelayedCloseSocket(FakeSocket.CONNECTING)
  const replacement = new DelayedCloseSocket(FakeSocket.OPEN)
  let attempts = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    connectTimeout: 30,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => ++attempts === 1 ? original : replacement,
  })
  t.after(() => ws.close())

  const events = []
  ws.on('connectTimeout', () => events.push('connectTimeout'))
  ws.on('reconnected', () => events.push('reconnected'))
  ws.on('close', () => events.push('close'))
  ws.onclose = () => events.push('onclose')

  await ws.connect()
  t.mock.timers.tick(30)
  t.mock.timers.tick(5)
  await Promise.resolve()

  assert.equal(ws.ws, replacement)
  assert.deepEqual(events, ['connectTimeout', 'reconnected'])

  original.finishClose()
  assert.deepEqual(events, ['connectTimeout', 'reconnected'],
    'the timed-out socket must not emit close events after its replacement is active')
})

test('connectTimeout keeps a standalone Node.js retry alive while its factory is pending', () => {
  assert.match(runScenario('reconnect-after-factory-timeout.js'), /SCENARIO_OK reconnect after factory timeout/)
})

test('connectTimeout settles connect() while the factory is pending and retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { promise, resolve } = Promise.withResolvers()
  const replacement = new FakeSocket('replacement')
  let createdCount = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    connectTimeout: 30,
    reconnect: { initialDelay: 5, maxDelay: 5, randomizeDelay: false },
    createWebSocket: () => {
      createdCount += 1
      return createdCount === 1 ? promise : replacement
    },
  })
  let timeouts = 0
  ws.on('connectTimeout', () => { timeouts += 1 })

  const connecting = ws.connect()
  t.mock.timers.tick(30)
  assert.equal(timeouts, 1)
  assert.equal(await Promise.race([connecting, setImmediate('pending')]), undefined)
  assert.equal(createdCount, 1)

  t.mock.timers.tick(5)
  await Promise.resolve()
  assert.equal(createdCount, 2)
  assert.equal(ws.ws, replacement)
  replacement.simulateOpen()
  assert.equal(ws.readyState, FakeSocket.OPEN)

  const lateSocket = new FakeSocket('late socket')
  resolve(lateSocket)
  await Promise.resolve()

  assert.equal(ws.ws, replacement)
  assert.equal(lateSocket.readyState, FakeSocket.CLOSED)
})

test('connectTimeout shares one deadline between factory creation and the handshake', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { promise, resolve } = Promise.withResolvers()
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => promise,
  })
  let timeouts = 0
  ws.on('connectTimeout', () => { timeouts += 1 })

  const connecting = ws.connect()
  ws.updateOptions({ connectTimeout: 30 })
  t.mock.timers.tick(20)
  const socket = new FakeSocket()
  resolve(socket)
  await connecting
  assert.equal(timeouts, 0)

  t.mock.timers.tick(10)
  assert.equal(timeouts, 1)
  assert.equal(socket.readyState, FakeSocket.CLOSED)
})

test('connectTimeout can be disabled at runtime', async () => {
  let createdCount = 0
  const ws = new ForeverWebSocket('ws://x', {
    connectTimeout: 30,
    reconnect: { initialDelay: 5, maxDelay: 5 },
    createWebSocket: () => {
      createdCount += 1
      return new FakeSocket()
    },
  })
  let connectTimeouts = 0
  ws.on('connectTimeout', () => {
    connectTimeouts += 1
  })

  ws.updateOptions({ connectTimeout: null })
  await delay(100)

  assert.equal(connectTimeouts, 0)
  assert.equal(createdCount, 1)
})
