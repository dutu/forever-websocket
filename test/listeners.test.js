import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket, delay } from './helpers/fakeSocket.js'

function createInstance(options = {}) {
  let socket
  const ws = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => (socket = new FakeSocket()),
    ...options,
  })
  return { ws, socket: () => socket }
}

function createReconnectingInstance() {
  const sockets = []
  const ws = new ForeverWebSocket('ws://x', {
    reconnect: { initialDelay: 5, maxDelay: 5 },
    createWebSocket: () => {
      const socket = new FakeSocket(`socket${sockets.length + 1}`)
      sockets.push(socket)
      return socket
    },
  })
  return { ws, sockets }
}

async function createRealConnection(t, WebSocketClient) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  let ws
  t.after(() => {
    ws?.terminate()
    for (const peer of server.clients) peer.terminate()
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')

  const url = `ws://127.0.0.1:${server.address().port}`
  ws = new ForeverWebSocket(url, {
    automaticOpen: false,
    reconnect: { initialDelay: 5, maxDelay: 5, randomizeDelay: false },
    createWebSocket: WebSocketClient && (() => new WebSocketClient(url)),
  })
  async function connect(start) {
    const connection = once(server, 'connection')
    const open = new Promise((resolve) => ws.once('open', resolve))
    const [[peer]] = await Promise.all([connection, open, start()])
    return peer
  }

  return { ws, peer: await connect(() => ws.connect()), reconnect: () => connect(() => ws.refresh()) }
}

async function ping(peer, payload) {
  const pong = once(peer, 'pong')
  peer.ping(payload)
  await pong
}

async function sendMessage(ws, peer, message) {
  const received = once(ws.ws, 'message')
  peer.send(message)
  await received
}

test('once fires for the first ping across real connections', { timeout: 5000 }, async (t) => {
  const { ws, peer, reconnect } = await createRealConnection(t)
  const pings = []
  const listener = function (data) {
    assert.equal(this, ws.ws)
    pings.push(data.toString())
  }

  ws.once('ping', listener)
  assert.deepEqual(ws.listeners('ping'), [listener])
  await ping(peer, 'first')
  await ping(peer, 'second')
  const replacement = await reconnect()
  await ping(replacement, 'after reconnect')

  assert.deepEqual(pings, ['first'])
  assert.deepEqual(ws.listeners('ping'), [])
})

test('a pending EventTarget one-shot listener survives a real reconnect', { timeout: 5000 }, async (t) => {
  const { ws, reconnect } = await createRealConnection(t)
  const messages = []
  const listener = (event) => messages.push(event.data)
  ws.addEventListener('message', listener, { once: true })
  ws.addEventListener('message', listener, { once: true })

  const replacement = await reconnect()
  await sendMessage(ws, replacement, 'first')
  await sendMessage(ws, replacement, 'second')

  assert.deepEqual(messages, ['first'])
  assert.equal(ws.listenerCount('message'), 0)
})

test('abort removes only its registration from a live EventTarget socket and future sockets', { timeout: 5000 }, async (t) => {
  const { ws, peer, reconnect } = await createRealConnection(t, WebSocket)
  const controller = new AbortController()
  const messages = []
  const listener = (event) => messages.push(event.data)
  ws.addEventListener('message', listener, { signal: controller.signal })
  ws.addEventListener('message', listener, true)
  await sendMessage(ws, peer, 'before abort')

  controller.abort()
  assert.deepEqual(ws.listeners('message'), [listener])
  await sendMessage(ws, peer, 'after abort')
  const replacement = await reconnect()
  await sendMessage(ws, replacement, 'after reconnect')

  assert.deepEqual(messages, ['before abort', 'before abort', 'after abort', 'after reconnect'])
})

test('removeEventListener matches capture on the live and replacement sockets', { timeout: 5000 }, async (t) => {
  const { ws, peer, reconnect } = await createRealConnection(t)
  const messages = []
  const listener = (event) => messages.push(event.data)
  ws.addEventListener('message', listener, false)
  ws.addEventListener('message', listener, { capture: true })
  await sendMessage(ws, peer, 'both registrations')

  ws.removeEventListener('message', listener)
  await sendMessage(ws, peer, 'one registration')

  const replacement = await reconnect()
  ws.removeEventListener('message', listener, { capture: false })
  await sendMessage(ws, replacement, 'remaining registration')
  ws.removeEventListener('message', listener, true)
  await sendMessage(ws, replacement, 'no registration')

  assert.deepEqual(messages, [
    'both registrations',
    'both registrations',
    'one registration',
    'remaining registration',
  ])
  assert.equal(ws.listenerCount('message'), 0)
})

test('removeEventListener detaches the capturing registration on an EventTarget socket', async () => {
  const socket = new EventTarget()
  const { ws } = createInstance({ createWebSocket: () => socket })
  await ws.connect()

  let messages = 0
  const listener = () => { messages += 1 }
  ws.addEventListener('message', listener)
  ws.addEventListener('message', listener, true)
  ws.removeEventListener('message', listener, { capture: true })
  socket.dispatchEvent(new Event('message'))
  assert.equal(messages, 1)

  ws.removeEventListener('message', listener)
  socket.dispatchEvent(new Event('message'))
  assert.equal(messages, 1)
})

for (const [socketType, WebSocketClient] of [['ws', undefined], ['EventTarget', WebSocket]]) {
  test(`off removes one duplicate registration (${socketType})`, { timeout: 5000 }, async (t) => {
    const { ws, peer, reconnect } = await createRealConnection(t, WebSocketClient)
    const messages = []
    const listener = function (message) {
      assert.equal(this, typeof message === 'string' ? ws : ws.ws)
      messages.push(message instanceof MessageEvent ? message.data : message.toString())
    }
    ws.on('message', listener)
    ws.on('message', listener)
    await sendMessage(ws, peer, 'both registrations')

    ws.off('message', listener)
    assert.deepEqual(ws.listeners('message'), [listener])
    ws.emit('message', 'wrapper')
    await sendMessage(ws, peer, 'current socket')

    const replacement = await reconnect()
    await sendMessage(ws, replacement, 'replacement socket')
    ws.off('message', listener)
    await sendMessage(ws, replacement, 'after removal')

    assert.deepEqual(messages, [
      'both registrations',
      'both registrations',
      'wrapper',
      'current socket',
      'replacement socket',
    ])
    assert.deepEqual(ws.listeners('message'), [])
  })
}

test('removeAllListeners clears scoped and unscoped registrations across real connections', { timeout: 5000 }, async (t) => {
  const { ws, peer, reconnect } = await createRealConnection(t)
  const messages = []
  const pings = []
  ws.on('message', (data) => messages.push(data.toString()))
  ws.addEventListener('message', (event) => messages.push(event.data))
  ws.on('ping', (data) => pings.push(data.toString()))
  await sendMessage(ws, peer, 'before removal')

  assert.equal(ws.removeAllListeners('message'), ws)
  assert.equal(ws.listenerCount('message'), 0)
  await sendMessage(ws, peer, 'after removal')
  const replacement = await reconnect()
  await sendMessage(ws, replacement, 'after reconnect')
  await ping(replacement, 'before removing all')

  assert.deepEqual(messages, ['before removal', 'before removal'])
  assert.deepEqual(pings, ['before removing all'])

  assert.equal(ws.removeAllListeners(), ws)
  assert.deepEqual(ws.eventNames(), [])
  await ping(replacement, 'after removing all')
  await ping(await reconnect(), 'after reconnect')
  assert.deepEqual(pings, ['before removing all'])
})

test('a one-shot listener is removed before a reentrant emit', async () => {
  const { ws, socket } = createInstance()
  const messages = []
  const listener = (data) => {
    messages.push(data)
    if (data === 'first') ws.emit('message', 'reentrant')
  }
  ws.once('message', listener)
  await ws.connect()

  ws.emit('message', 'first')
  socket().simulateMessage('from socket')

  assert.deepEqual(messages, ['first'])
})

test('addListener registers the listener on the underlying WebSocket', async () => {
  const { ws, socket } = createInstance()
  let fired = 0

  const returned = ws.addListener('message', () => {
    fired += 1
  })

  assert.equal(returned, ws, 'addListener must return the instance')

  await ws.connect()
  socket().simulateOpen()
  socket().simulateMessage('hello')

  assert.equal(fired, 1, 'a listener added with addListener must receive socket messages')
})

test('removeListener stops delivery on the live WebSocket', async () => {
  const { ws, socket } = createInstance()
  let fired = 0
  const listener = () => {
    fired += 1
  }

  ws.addListener('message', listener)
  await ws.connect()
  socket().simulateOpen()
  socket().simulateMessage('first')

  assert.equal(ws.removeListener('message', listener), ws, 'removeListener must return the instance')

  socket().simulateMessage('second')

  assert.equal(fired, 1, 'a listener removed with removeListener must not receive further messages')
})

test('listeners added with addListener are re-attached after a reconnect', async () => {
  const { ws, sockets } = createReconnectingInstance()
  let fired = 0
  ws.addListener('message', () => {
    fired += 1
  })

  await delay(10)
  sockets[0].simulateOpen()
  sockets[0].simulateClose()
  await delay(40)
  sockets.at(-1).simulateOpen()
  sockets.at(-1).simulateMessage('after reconnect')

  assert.equal(fired, 1, 'the listener must still be registered on the new socket')
})

test('listeners removed with removeListener are not re-attached after a reconnect', async () => {
  const { ws, sockets } = createReconnectingInstance()
  let fired = 0
  const listener = () => {
    fired += 1
  }

  ws.addListener('message', listener)
  await delay(10)
  sockets[0].simulateOpen()
  sockets[0].simulateMessage('before removal')
  ws.removeListener('message', listener)

  sockets[0].simulateClose()
  await delay(40)
  sockets.at(-1).simulateOpen()
  sockets.at(-1).simulateMessage('after reconnect')

  assert.equal(fired, 1, 'the removed listener must not be registered on the new socket')
})
