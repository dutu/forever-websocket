import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket, delay } from './helpers/fakeSocket.js'

function assertNoSocketListeners(socket) {
  assert.deepEqual(socket.eventNames(), [])
}

test('connect() called again while CONNECTING keeps the pending socket', async () => {
  let createdCount = 0
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => {
      createdCount += 1
      const socket = new FakeSocket(`socket${createdCount}`)
      sockets.push(socket)
      return socket
    },
  })

  await ws.connect()
  assert.equal(createdCount, 1)

  await ws.connect()

  assert.equal(createdCount, 1, 'the pending socket must not be torn down and recreated')
  assert.equal(sockets[0].terminatedCount, 0)
  assert.equal(sockets[0].closedCount, 0)
})

test('connect() invokes the factory once while it is pending', async () => {
  const { promise, resolve } = Promise.withResolvers()
  let createdCount = 0
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    createWebSocket: () => {
      createdCount += 1
      return promise
    },
  })

  const connecting = ws.connect()
  const duplicate = ws.connect()
  const socket = new FakeSocket()
  resolve(socket)
  await Promise.all([connecting, duplicate])

  assert.equal(createdCount, 1)
  assert.equal(ws.ws, socket)
})

for (const method of ['close', 'terminate']) {
  test(`${method}() resolves connect() when the factory never settles`, async () => {
    const ws = new ForeverWebSocket('ws://x', {
      automaticOpen: false,
      createWebSocket: () => new Promise(() => {}),
    })

    const connecting = ws.connect()
    ws[method]()

    assert.equal(await Promise.race([connecting, setImmediate('pending')]), undefined)
  })

  test(`${method}() discards a socket returned by a pending factory`, async () => {
    const { promise, resolve } = Promise.withResolvers()
    const ws = new ForeverWebSocket('ws://x', {
      automaticOpen: false,
      connectTimeout: 10,
      createWebSocket: () => promise,
    })
    let timeouts = 0
    ws.on('connectTimeout', () => { timeouts += 1 })

    const connecting = ws.connect()
    ws[method]()
    await connecting
    await delay(30)
    const socket = new FakeSocket()
    resolve(socket)
    await setImmediate()

    assert.equal(timeouts, 0)
    assert.equal(ws.readyState, undefined)
    assert.equal(socket.readyState, FakeSocket.CLOSED)
  })

  test(`connect() resumes retries after ${method}()`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })

    const original = new FakeSocket()
    const replacement = new FakeSocket()
    let attempts = 0
    const ws = new ForeverWebSocket('ws://x', {
      automaticOpen: false,
      reconnect: { initialDelay: 5, randomizeDelay: false },
      createWebSocket: () => {
        attempts += 1
        if (attempts === 1) return original
        if (attempts === 2) throw new Error('manual connection failed')
        return replacement
      },
    })
    const retries = []
    ws.on('connecting', (retryNumber) => retries.push(retryNumber))

    await ws.connect()
    original.simulateOpen()
    ws[method]()
    await Promise.resolve()
    t.mock.timers.tick(5)
    assert.equal(attempts, 1)

    await ws.connect()
    assert.equal(attempts, 2)
    t.mock.timers.tick(5)
    await Promise.resolve()

    assert.deepEqual(retries, [1])
    assert.equal(ws.ws, replacement)
    replacement.simulateOpen()
    ws.close()
  })
}

test('a late factory rejection leaves a newer connection in place', async () => {
  const { promise, reject } = Promise.withResolvers()
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    createWebSocket: () => promise,
  })
  const errors = []
  ws.on('error', (error) => errors.push(error))

  const oldConnect = ws.connect()
  ws.close()
  await oldConnect
  const socket = new FakeSocket()
  ws.updateOptions({ createWebSocket: () => socket })
  await ws.connect()
  reject(new Error('late factory rejection'))
  await setImmediate()

  assert.equal(ws.ws, socket)
  assert.deepEqual(errors, [])
})

for (const state of ['CLOSING', 'CLOSED']) {
  test(`a factory result in ${state} triggers a retry`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })

    const { promise, resolve } = Promise.withResolvers()
    const original = new FakeSocket()
    const replacement = new FakeSocket()
    let attempts = 0
    const ws = new ForeverWebSocket('ws://x', {
      automaticOpen: false,
      reconnect: { initialDelay: 5, randomizeDelay: false },
      createWebSocket: () => ++attempts === 1 ? promise : replacement,
    })
    t.after(() => ws.close())
    const retries = []
    ws.on('delay', (retry) => retries.push(retry))

    const connecting = ws.connect()
    if (state === 'CLOSED') {
      original.simulateClose()
    } else {
      original.readyState = FakeSocket.CLOSING
    }
    resolve(original)
    await connecting
    assert.equal(ws.ws, null)
    assert.equal(original.terminatedCount, state === 'CLOSING' ? 1 : 0)

    t.mock.timers.tick(5)
    await Promise.resolve()
    assert.equal(attempts, 2)
    assert.equal(ws.ws, replacement)
    assert.deepEqual(retries, [1])
  })
}

test('connect() rejects when an error listener closes the client and throws', async () => {
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    createWebSocket: async () => { throw new Error('factory failed') },
  })
  ws.on('error', () => {
    ws.close()
    throw new Error('error listener failed')
  })

  await assert.rejects(ws.connect(), /error listener failed/)
})

test('retryNumber increases across attempts and `reconnected` is emitted', async () => {
  const retryNumbers = []
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    reconnect: { initialDelay: 5, maxDelay: 5 },
    createWebSocket: () => {
      const socket = new FakeSocket(`socket${sockets.length + 1}`)
      sockets.push(socket)
      return socket
    },
  })
  ws.on('connecting', (retryNumber) => retryNumbers.push(retryNumber))
  let reconnectedArgs
  ws.on('reconnected', (retryNumber, lastConnectedMts) => {
    reconnectedArgs = { retryNumber, lastConnectedMts }
  })

  await delay(10)
  sockets[0].simulateOpen() // first connection: no `reconnected` yet
  sockets[0].simulateClose()
  await delay(30)
  sockets.at(-1).simulateOpen() // reconnect succeeds
  await delay(10)

  assert.deepEqual(retryNumbers, [1])
  assert.ok(reconnectedArgs, '`reconnected` must be emitted after a successful reconnect')
  assert.equal(reconnectedArgs.retryNumber, 1)
  assert.ok(reconnectedArgs.lastConnectedMts)
})

test('reconnect event timestamps identify the last successful connection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 1000
  t.mock.method(Date, 'now', () => now)

  const initial = new FakeSocket('initial')
  const failed = new FakeSocket('failed')
  const recovered = new FakeSocket('reconnected')
  const afterReconnect = new FakeSocket('after reconnect')
  const sockets = [initial, failed, recovered, afterReconnect]
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, maxDelay: 5, randomizeDelay: false },
    createWebSocket: () => sockets.shift(),
  })
  t.after(() => ws.close())

  const connectingArgs = []
  const reconnectedArgs = []
  ws.on('connecting', (retryNumber, lastConnectedMts) => {
    connectingArgs.push([retryNumber, lastConnectedMts])
  })
  ws.on('reconnected', (retryNumber, lastConnectedMts) => {
    reconnectedArgs.push([retryNumber, lastConnectedMts])
  })

  await ws.connect()
  assert.equal(ws.ws, initial)
  now = 2000
  initial.simulateOpen()

  now = 3000
  initial.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()
  assert.equal(ws.ws, failed)

  now = 4000
  failed.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()
  assert.equal(ws.ws, recovered)

  now = 5000
  recovered.simulateOpen()
  assert.deepEqual(connectingArgs, [[1, 2000], [2, 2000]])
  assert.deepEqual(reconnectedArgs, [[2, 2000]])

  now = 6000
  recovered.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()

  assert.equal(ws.ws, afterReconnect)
  assert.deepEqual(connectingArgs, [[1, 2000], [2, 2000], [1, 5000]])
})

test('an already-open replacement emits reconnected and resets the backoff', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const original = new FakeSocket()
  const failed = new FakeSocket()
  const replacement = new FakeSocket()
  const sockets = [original, failed, replacement]
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { strategy: 'exponential', initialDelay: 5, factor: 2, randomizeDelay: false },
    createWebSocket: () => sockets.shift(),
  })
  t.after(() => ws.close())
  const reconnected = []
  const delays = []
  ws.on('reconnected', (retry) => reconnected.push(retry))
  ws.on('delay', (retry, ms) => delays.push([retry, ms]))

  await ws.connect()
  original.simulateOpen()
  original.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()
  failed.simulateClose()

  replacement.simulateOpen()
  t.mock.timers.tick(10)
  await Promise.resolve()
  assert.equal(ws.ws, replacement)
  assert.deepEqual(reconnected, [2])

  replacement.simulateClose()
  assert.deepEqual(delays, [[1, 5], [2, 10], [1, 5]])
})

test('manual connect cancels a pending retry without emitting reconnected', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const original = new FakeSocket('original')
  const manual = new FakeSocket('manual')
  const sockets = [original, manual]
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => sockets.shift(),
  })
  t.after(() => ws.close())

  const connecting = []
  const reconnected = []
  ws.on('connecting', (retryNumber) => connecting.push(retryNumber))
  ws.on('reconnected', (retryNumber) => reconnected.push(retryNumber))

  await ws.connect()
  original.simulateOpen()
  original.simulateClose()
  await ws.connect()
  assertNoSocketListeners(original)

  t.mock.timers.tick(5)
  await Promise.resolve()
  manual.simulateOpen()

  assert.deepEqual(connecting, [])
  assert.deepEqual(reconnected, [])
})

test('an obsolete close handler cannot release the replacement or schedule another retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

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
  const retries = []
  ws.on('delay', (retry) => delays.push(retry))
  ws.on('connecting', (retry) => retries.push(retry))

  await ws.connect()
  const [original] = sockets
  original.simulateOpen()

  // Replace the socket before its internal close listener runs in this dispatch.
  let replacement
  original.prependOnceListener('close', () => { replacement = ws.connect() })
  original.simulateClose()
  await replacement
  assertNoSocketListeners(original)

  original.simulateClose()
  t.mock.timers.tick(5)
  await Promise.resolve()

  assert.equal(sockets.length, 2)
  assert.equal(ws.ws, sockets[1])
  assert.deepEqual(delays, [])
  assert.deepEqual(retries, [])
})

for (const method of ['close', 'terminate']) {
  test(`${method}() releases internal and application listeners after close delivery`, async () => {
    const sockets = []
    const ws = new ForeverWebSocket('ws://x', {
      automaticOpen: false,
      reconnect: null,
      createWebSocket: () => {
        const socket = new FakeSocket(`socket${sockets.length + 1}`)
        sockets.push(socket)
        return socket
      },
    })
    let closes = 0
    ws.on('close', () => { closes += 1 })

    await ws.connect()
    sockets[0].simulateOpen()
    ws[method]()
    await delay(1)

    assert.equal(closes, 1, 'close listeners must run before the socket is released')
    assert.equal(ws.ws, null)
    assertNoSocketListeners(sockets[0])
  })
}
