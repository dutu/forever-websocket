import test from 'node:test'
import assert from 'node:assert/strict'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket, delay } from './helpers/fakeSocket.js'

function createInstance(options) {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
    ...options,
  })
  return { ws, socket: () => socket }
}

test('a factory that returns an open socket starts liveness timers', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })

  const socket = new FakeSocket()
  const { ws } = createInstance({
    createWebSocket: async () => {
      socket.simulateOpen()
      return socket
    },
    connectTimeout: 5,
    ping: { interval: 10, data: 'heartbeat' },
    timeout: 30,
  })
  let connectTimeouts = 0
  let timeouts = 0
  ws.on('connectTimeout', () => { connectTimeouts += 1 })
  ws.on('timeout', () => { timeouts += 1 })

  await ws.connect()
  t.mock.timers.tick(10)

  assert.equal(connectTimeouts, 0)
  assert.deepEqual(socket.sentMessages, ['heartbeat'])
  assert.equal(timeouts, 0)

  t.mock.timers.tick(20)

  assert.equal(timeouts, 1)
  assert.equal(socket.terminatedCount, 1)
})

test('ping.pingFrame sends a WebSocket ping frame', async () => {
  const { ws, socket } = createInstance({ ping: { interval: 10, data: 'D', pingFrame: true } })
  await ws.connect()
  socket().simulateOpen()
  await delay(50)

  assert.ok(socket().pingCount > 0)
  assert.equal(socket().sentMessages.length, 0)
})

test('ping.frame is still accepted as an alias', async () => {
  const { ws, socket } = createInstance({ ping: { interval: 10, data: 'D', frame: true } })
  await ws.connect()
  socket().simulateOpen()
  await delay(50)

  assert.ok(socket().pingCount > 0)
})

test('configured protocol ping payloads must fit in 125 bytes', () => {
  const textAtLimit = 'é'.repeat(62) + 'a'
  const textOverLimit = 'é'.repeat(63)
  const buffer = new ArrayBuffer(256)
  for (const data of [textOverLimit, Buffer.alloc(126), new Uint16Array(buffer, 2, 63), new Blob([buffer])]) {
    assert.throws(() => createInstance({ ping: { interval: 10, data, frame: true } }), /125 bytes/)
  }

  const { ws } = createInstance({ ping: { interval: 10, data: textOverLimit, frame: true, pingFrame: false } })
  assert.throws(() => ws.updateOptions({ ping: { pingFrame: true } }), /125 bytes/)
  ws.updateOptions({ ping: { pingFrame: true, data: textAtLimit } })
  assert.throws(() => ws.updateOptions({ ping: { data: textOverLimit } }), /125 bytes/)
  ws.updateOptions({ ping: { data: new DataView(buffer, 2, 125) } })
  ws.updateOptions({ ping: { data: undefined } })
})

test('inbound ping frames reset the inactivity timeout', async () => {
  const { ws, socket } = createInstance({ timeout: 40 })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket().simulateOpen()
  const intervalId = setInterval(() => socket().simulatePing(Buffer.from('heartbeat')), 10)
  await delay(150)
  clearInterval(intervalId)

  assert.equal(timeouts, 0)
})

test('inbound pong frames reset the inactivity timeout', async () => {
  const { ws, socket } = createInstance({ timeout: 40 })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket().simulateOpen()
  const intervalId = setInterval(() => socket().simulatePong(Buffer.from('heartbeat')), 10)
  await delay(150)
  clearInterval(intervalId)

  assert.equal(timeouts, 0)
})

test('the inactivity timeout still fires when nothing is received', async () => {
  const { ws, socket } = createInstance({ timeout: 30 })
  let timeouts = 0
  ws.on('timeout', () => {
    timeouts += 1
  })

  await ws.connect()
  socket().simulateOpen()
  await delay(90)

  assert.ok(timeouts > 0)
})
