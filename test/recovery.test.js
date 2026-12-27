import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { ForeverWebSocket } from 'forever-websocket'
import { createReconnectFactory } from '../src/factories/reconnect.js'
import { FakeSocket, delay } from './helpers/fakeSocket.js'
import { runScenario } from './helpers/runScenario.js'

test('a Node.js client retries even when the backoff timer is its only active handle', () => {
  assert.match(runScenario('reconnect-keeps-process-alive.js'), /SCENARIO_OK reconnected/)
})

test('rejected handshakes close and retry without an error listener', { timeout: 5000 }, async (t) => {
  let attempts = 0
  const server = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient: (_info, done) => {
      attempts += 1
      done(attempts > 2, 403)
    },
  })
  let ws
  t.after(() => {
    ws?.terminate()
    for (const client of server.clients) {
      client.terminate()
    }
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')

  ws = new ForeverWebSocket(`ws://127.0.0.1:${server.address().port}`, {
    reconnect: { initialDelay: 5, maxDelay: 5, randomizeDelay: false },
  })
  const closeCodes = []
  const retries = []
  ws.on('error', () => assert.fail('the removed error listener was called'))
  ws.removeAllListeners('error')
  ws.on('close', (code) => closeCodes.push(code))
  ws.on('connecting', (retryNumber) => retries.push(retryNumber))

  // events.once() would also register an error listener on the client.
  await new Promise((resolve) => ws.once('open', resolve))

  assert.equal(attempts, 3)
  assert.deepEqual(closeCodes, [1006, 1006])
  assert.deepEqual(retries, [1, 2])
})

test('inactivity reconnects when the peer does not answer a close handshake', { timeout: 5000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.once('connection', (socket) => socket.pause())
  let ws
  t.after(() => {
    ws?.terminate()
    for (const socket of server.clients) socket.terminate()
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')

  ws = new ForeverWebSocket(`ws://127.0.0.1:${server.address().port}`, {
    timeout: 20,
    closeTimeout: 10000,
    reconnect: { initialDelay: 5, randomizeDelay: false },
  })
  const [retryNumber] = await once(ws, 'reconnected')
  assert.equal(retryNumber, 1)
  assert.equal(ws.readyState, FakeSocket.OPEN)
})

test('timeout signals disconnect when a retry replaces a socket still closing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  class DelayedCloseSocket extends FakeSocket {
    terminate() {
      if (this.readyState !== FakeSocket.CLOSED) this.readyState = FakeSocket.CLOSING
    }
  }

  const original = new DelayedCloseSocket()
  const replacement = new DelayedCloseSocket()
  original.readyState = replacement.readyState = FakeSocket.OPEN
  let attempts = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    timeout: 20,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => ++attempts === 1 ? original : replacement,
  })
  t.after(() => ws.close())
  const retries = []
  const events = []
  ws.on('delay', (retry) => retries.push(retry))
  ws.on('timeout', () => events.push('timeout'))
  ws.on('reconnected', () => events.push('reconnected'))
  ws.on('close', () => events.push('close'))
  ws.onclose = () => events.push('onclose')

  await ws.connect()
  t.mock.timers.tick(20)
  assert.equal(original.readyState, FakeSocket.CLOSING)
  assert.deepEqual(events, ['timeout'])

  t.mock.timers.tick(5)
  await Promise.resolve()
  assert.equal(ws.ws, replacement)

  original.simulateClose()
  assert.deepEqual(events, ['timeout', 'reconnected'])
  assert.deepEqual(retries, [1])

  replacement.simulateClose()
  assert.deepEqual(events, ['timeout', 'reconnected', 'close', 'onclose'])
})

test('close() from an inactivity timeout listener cancels recovery', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const socket = new FakeSocket()
  let attempts = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    timeout: 20,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket() {
      attempts += 1
      return socket
    },
  })
  ws.on('timeout', () => ws.close())

  await ws.connect()
  socket.simulateOpen()
  t.mock.timers.tick(20)
  await Promise.resolve()
  t.mock.timers.tick(5)

  assert.equal(attempts, 1)
  assert.equal(socket.closedCount, 1)
  assert.equal(socket.terminatedCount, 0)
})

test('a throwing `error` listener does not cancel recovery', async () => {
  let attempts = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, maxDelay: 5 },
    createWebSocket: () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('createWebSocket boom')
      }
      return new FakeSocket(`socket${attempts}`)
    },
  })

  ws.on('error', () => {
    throw new Error('error listener boom')
  })

  await assert.rejects(ws.connect(), /error listener boom/)
  assert.equal(ws.ws, null, '`this.ws` must be reset even though the error listener threw')

  await delay(60)
  assert.ok(attempts > 1, 'a reconnect must have been scheduled')
})

test('a throwing transport error listener does not strand a closing socket', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const original = new FakeSocket()
  const replacement = new FakeSocket()
  let attempts = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => ++attempts === 1 ? original : replacement,
  })
  t.after(() => ws.terminate())
  ws.once('error', () => { throw new Error('application error') })

  await ws.connect()
  original.readyState = FakeSocket.CLOSING
  assert.throws(() => {
    original.emit('error', new Error('handshake failed'))
    original.simulateClose()
  }, /application error/)

  await Promise.resolve()
  t.mock.timers.tick(5)
  await Promise.resolve()

  assert.equal(ws.ws, replacement)
  assert.deepEqual(original.eventNames(), [])
  assert.deepEqual(ws.listeners('error'), [])
})

test('randomized reconnect delays stay below maxDelay when jitter would exceed the cap', (t) => {
  t.mock.method(Math, 'random', () => 0.999)
  const delays = []

  for (const initialDelay of [90, 100]) {
    const manager = createReconnectFactory(
      { initialDelay, maxDelay: 100, randomizeDelay: true },
      () => {},
      (_retryNumber, delay) => delays.push(delay)
    )
    manager.scheduleNextConnect()
    manager.stop()
  }

  assert.deepEqual(delays, [92, 80])
  assert.ok(delays.every((delay) => delay <= 100))
  assert.ok(delays.every((delay) => delay < 100), 'jitter near the cap must not converge on the maximum')
})

test('a throwing `delay` listener does not prevent the retry from being scheduled', async () => {
  let connectAttempts = 0
  const manager = createReconnectFactory(
    { initialDelay: 5, maxDelay: 5 },
    () => {
      connectAttempts += 1
    },
    () => {
      throw new Error('delay listener boom')
    }
  )

  assert.throws(() => manager.scheduleNextConnect(), /delay listener boom/)

  await delay(40)
  assert.equal(connectAttempts, 1)
})

test('a throwing `connecting` listener does not cancel the reconnection', () => {
  const output = runScenario('connecting-listener-throws.js')
  assert.match(output, /SCENARIO_OK connecting createdCount=\d+/)
})

for (const event of ['delay', 'connecting']) {
  for (const [action, cancel] of [
    ['close()', (ws) => ws.close()],
    ['terminate()', (ws) => ws.terminate()],
    ['disabling reconnection', (ws) => ws.updateOptions({ reconnect: null })],
  ]) {
    test(`${action} from a \`${event}\` listener cancels the retry`, async (t) => {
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
      let connectingEvents = 0
      ws.on('connecting', () => { connectingEvents += 1 })
      ws.on(event, () => cancel(ws))

      await ws.connect()
      sockets[0].simulateOpen()
      sockets[0].simulateClose()
      await delay(40)

      assert.equal(sockets.length, 1)
      assert.equal(connectingEvents, event === 'delay' ? 0 : 1)
    })
  }
}

test('a throwing `timeout` listener does not prevent the inactive socket from being terminated', () => {
  const output = runScenario('timeout-listener-throws.js')
  assert.match(output, /SCENARIO_OK timeout terminatedCount=1/)
})
