import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket, { WebSocketServer } from 'ws'
import { ForeverWebSocket } from 'forever-websocket'

const HOST = '127.0.0.1'

function eventOnce(emitter, event) {
  return new Promise((resolve) => {
    emitter.once(event, (...args) => resolve(args))
  })
}

async function openServer(options = {}, onConnection) {
  const server = new WebSocketServer({ host: HOST, port: 0, ...options })
  if (onConnection) server.on('connection', onConnection)
  await eventOnce(server, 'listening')
  return server
}

async function closeServer(server) {
  for (const socket of server.clients) socket.terminate()

  let listening
  try {
    listening = Boolean(server.address())
  } catch {
    listening = false
  }
  if (!listening) return

  await new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

function websocketUrl(server, path = '') {
  return `ws://${HOST}:${server.address().port}${path}`
}

function echo(peer) {
  peer.on('message', (data, isBinary) => {
    peer.send(data, { binary: isBinary })
  })
}

async function assertTextEcho(client, peer, message) {
  const serverMessage = eventOnce(peer, 'message')
  const clientMessage = eventOnce(client, 'message')
  client.send(message)

  const [received, serverBinary] = await serverMessage
  const [reply, clientBinary] = await clientMessage
  assert.equal(received.toString(), message)
  assert.equal(serverBinary, false)
  assert.equal(reply.toString(), message)
  assert.equal(clientBinary, false)
}

test('reconnects after a real server restarts and resumes traffic', { timeout: 5000 }, async (t) => {
  const servers = []
  let client
  t.after(async () => {
    client?.terminate()
    await Promise.all(servers.map(closeServer))
  })

  let server = await openServer({}, echo)
  servers.push(server)
  const port = server.address().port

  client = new ForeverWebSocket(websocketUrl(server), {
    automaticOpen: false,
    reconnect: { initialDelay: 10, maxDelay: 10, randomizeDelay: false },
  })
  const firstConnection = eventOnce(server, 'connection')
  const firstOpen = eventOnce(client, 'open')
  await client.connect()
  const [[firstPeer]] = await Promise.all([firstConnection, firstOpen])
  await assertTextEcho(client, firstPeer, 'before restart')

  const reconnected = eventOnce(client, 'reconnected')
  await closeServer(server)

  const replacementConnection = Promise.withResolvers()
  server = await openServer({ port }, (peer) => {
    echo(peer)
    replacementConnection.resolve(peer)
  })
  servers.push(server)

  const [replacementPeer, [retryNumber, lastConnectedMts]] = await Promise.all([
    replacementConnection.promise,
    reconnected,
  ])
  assert.ok(retryNumber > 0)
  assert.equal(typeof lastConnectedMts, 'number')
  await assertTextEcho(client, replacementPeer, 'after restart')
})

test('both real close listeners run when the first one reconnects', { timeout: 5000 }, async (t) => {
  const server = await openServer()
  const client = new ForeverWebSocket(websocketUrl(server), { automaticOpen: false, reconnect: null })
  t.after(async () => {
    client.terminate()
    await closeServer(server)
  })

  const connection = eventOnce(server, 'connection')
  const open = eventOnce(client, 'open')
  await client.connect()
  const [[peer]] = await Promise.all([connection, open])
  const original = client.ws

  const calls = []
  client.once('close', (code) => {
    calls.push(['first', code])
    client.connect()
  })
  client.once('close', function (code) {
    calls.push(['second', code, this === original])
  })

  const replacementOpen = eventOnce(client, 'open')
  peer.close(1000)
  await replacementOpen

  assert.notEqual(client.ws, original)
  assert.deepEqual(calls, [['first', 1000], ['second', 1000, true]])
  assert.equal(client.listenerCount('close'), 0)
})

test('negotiates a WebSocket subprotocol during the real handshake', { timeout: 5000 }, async (t) => {
  let requestedProtocols
  const server = await openServer({
    handleProtocols(protocols) {
      requestedProtocols = [...protocols]
      return 'chat.v2'
    },
  })
  let client
  t.after(async () => {
    client?.terminate()
    await closeServer(server)
  })

  client = new ForeverWebSocket(websocketUrl(server), ['chat.v1', 'chat.v2'], {
    automaticOpen: false,
    reconnect: null,
  })
  const connection = eventOnce(server, 'connection')
  const open = eventOnce(client, 'open')
  await client.connect()
  const [[peer]] = await Promise.all([connection, open])

  assert.deepEqual(requestedProtocols, ['chat.v1', 'chat.v2'])
  assert.equal(client.protocol, 'chat.v2')
  assert.equal(peer.protocol, 'chat.v2')
})

test('exchanges ping and pong frames with a real server', { timeout: 5000 }, async (t) => {
  const heartbeat = 'é'.repeat(62) + 'a'
  const connected = Promise.withResolvers()
  const firstPing = Promise.withResolvers()
  const firstPong = Promise.withResolvers()
  const server = await openServer({}, (peer) => {
    peer.once('ping', (data) => firstPing.resolve(data))
    connected.resolve(peer)
  })
  let client
  t.after(async () => {
    client?.terminate()
    await closeServer(server)
  })

  client = new ForeverWebSocket(websocketUrl(server), {
    automaticOpen: false,
    reconnect: null,
    ping: { interval: 25, data: heartbeat, pingFrame: true },
  })
  client.on('pong', (data) => firstPong.resolve(data))
  const open = eventOnce(client, 'open')
  await client.connect()
  await open
  const peer = await connected.promise

  const [pingData, pongData] = await Promise.all([firstPing.promise, firstPong.promise])
  assert.equal(pingData.toString(), heartbeat)
  assert.equal(pongData.toString(), heartbeat)

  const serverPong = eventOnce(peer, 'pong')
  peer.ping('server-probe')
  const [serverPongData] = await serverPong
  assert.equal(serverPongData.toString(), 'server-probe')
})

test('connectTimeout aborts a stalled real WebSocket handshake', { timeout: 5000 }, async (t) => {
  const accepted = Promise.withResolvers()
  const sockets = new Set()
  const tcpServer = createNetServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    accepted.resolve(socket)
  })
  let client
  t.after(async () => {
    client?.terminate()
    for (const socket of sockets) socket.destroy()
    if (tcpServer.listening) {
      await new Promise((resolve) => tcpServer.close(resolve))
    }
  })

  const listening = eventOnce(tcpServer, 'listening')
  tcpServer.listen(0, HOST)
  await listening

  client = new ForeverWebSocket(`ws://${HOST}:${tcpServer.address().port}`, {
    automaticOpen: false,
    reconnect: null,
    connectTimeout: 75,
  })
  const timedOut = eventOnce(client, 'connectTimeout')
  const connecting = client.connect()
  const acceptedSocket = await accepted.promise
  await connecting
  const stalledSocket = client.ws
  await timedOut
  await delay(0)

  assert.ok(acceptedSocket)
  assert.equal(stalledSocket.readyState, WebSocket.CLOSED)
  assert.equal(client.readyState, undefined)
})

test('inactivity timeout terminates a silent real connection', { timeout: 5000 }, async (t) => {
  const connected = Promise.withResolvers()
  const server = await openServer({}, connected.resolve)
  let client
  t.after(async () => {
    client?.terminate()
    await closeServer(server)
  })

  client = new ForeverWebSocket(websocketUrl(server), {
    automaticOpen: false,
    reconnect: null,
    timeout: 50,
  })
  const timedOut = eventOnce(client, 'timeout')
  const clientClosed = eventOnce(client, 'close')
  const open = eventOnce(client, 'open')
  await client.connect()
  await open
  const peer = await connected.promise
  const peerClosed = eventOnce(peer, 'close')

  const [[lastActiveMts], [clientCloseCode], [peerCloseCode]] = await Promise.all([
    timedOut,
    clientClosed,
    peerClosed,
  ])
  assert.equal(typeof lastActiveMts, 'number')
  assert.equal(clientCloseCode, 1006)
  assert.equal(peerCloseCode, 1006)
  assert.equal(client.readyState, undefined)
})

test('updateOptions enables live ping frames and disables them without reconnecting', { timeout: 5000 }, async (t) => {
  let pingCount = 0
  const firstPing = Promise.withResolvers()
  const connected = Promise.withResolvers()
  const server = await openServer({}, (peer) => {
    peer.on('ping', (data) => {
      pingCount += 1
      if (data.toString() === 'live') firstPing.resolve()
    })
    connected.resolve(peer)
  })
  let client
  t.after(async () => {
    client?.terminate()
    await closeServer(server)
  })

  client = new ForeverWebSocket(websocketUrl(server), {
    automaticOpen: false,
    reconnect: null,
  })
  const open = eventOnce(client, 'open')
  await client.connect()
  await open
  const peer = await connected.promise

  client.updateOptions({ ping: { interval: 25, data: 'live', pingFrame: true } })
  await firstPing.promise

  client.updateOptions({ ping: null })
  await delay(100)
  const countAfterDisable = pingCount
  await delay(100)
  assert.equal(pingCount, countAfterDisable)

  const timedOut = eventOnce(client, 'timeout')
  const peerClosed = eventOnce(peer, 'close')
  client.updateOptions({ timeout: 40 })
  const [[lastActiveMts], [closeCode]] = await Promise.all([timedOut, peerClosed])
  assert.equal(typeof lastActiveMts, 'number')
  assert.equal(closeCode, 1006)
})

test('createWebSocket supplies connection-specific URLs and headers across reconnect', { timeout: 5000 }, async (t) => {
  const requests = []
  const server = await openServer({
    verifyClient({ req }, done) {
      const attempt = req.headers['x-websocket-attempt']
      requests.push({ attempt, url: req.url })
      done(Boolean(attempt) && req.url === `/session-${attempt}`)
    },
  }, echo)
  let client
  t.after(async () => {
    client?.terminate()
    await closeServer(server)
  })

  let attempts = 0
  client = new ForeverWebSocket(websocketUrl(server, '/fallback'), {
    automaticOpen: false,
    reconnect: { initialDelay: 10, maxDelay: 10, randomizeDelay: false },
    createWebSocket() {
      attempts += 1
      const attempt = String(attempts)
      return new WebSocket(websocketUrl(server, `/session-${attempt}`), {
        headers: { 'x-websocket-attempt': attempt },
      })
    },
  })

  const firstConnection = eventOnce(server, 'connection')
  const firstOpen = eventOnce(client, 'open')
  await client.connect()
  const [[firstPeer]] = await Promise.all([firstConnection, firstOpen])
  assert.equal(client.url, websocketUrl(server, '/session-1'))
  await assertTextEcho(client, firstPeer, 'first session')

  const secondConnection = eventOnce(server, 'connection')
  const secondOpen = eventOnce(client, 'open')
  const reconnected = eventOnce(client, 'reconnected')
  client.refresh()
  const [[secondPeer], [retryNumber]] = await Promise.all([
    secondConnection,
    reconnected,
    secondOpen,
  ])

  assert.equal(retryNumber, 1)
  assert.equal(attempts, 2)
  assert.equal(client.url, websocketUrl(server, '/session-2'))
  assert.deepEqual(requests, [
    { attempt: '1', url: '/session-1' },
    { attempt: '2', url: '/session-2' },
  ])
  await assertTextEcho(client, secondPeer, 'second session')
})

test('default binaryType matches the Node transport throughout the connection lifecycle', { timeout: 5000 }, async (t) => {
  const server = await openServer()
  const client = new ForeverWebSocket(websocketUrl(server), { automaticOpen: false, reconnect: null })
  t.after(async () => {
    client.terminate()
    await closeServer(server)
  })

  const beforeConnect = client.binaryType
  const open = eventOnce(client, 'open')
  await client.connect()
  await open
  const whileConnected = client.binaryType
  assert.equal(client.ws.binaryType, 'nodebuffer')

  const closed = eventOnce(client, 'close')
  client.close()
  await closed
  assert.equal(client.ws, null)
  assert.deepEqual([beforeConnect, whileConnected, client.binaryType], ['nodebuffer', 'nodebuffer', 'nodebuffer'])
})

test('binary sends and live settings work across real connections', { timeout: 5000 }, async (t) => {
  const server = await openServer()
  const connection = eventOnce(server, 'connection')
  const client = new ForeverWebSocket(websocketUrl(server), {
    reconnect: { initialDelay: 5, randomizeDelay: false },
  })
  t.after(() => {
    client.terminate()
    return closeServer(server)
  })
  let opens = 0
  client.onopen = () => opens++
  const [[peer]] = await Promise.all([connection, eventOnce(client.ws, 'open')])
  assert.equal(opens, 1)

  client.binaryType = 'arraybuffer'
  const bytes = new Uint8Array([10, 20, 30])
  for (const data of [bytes.buffer, bytes, new DataView(bytes.buffer, 1, 2), new Blob([bytes]), Buffer.from(bytes)]) {
    const message = eventOnce(peer, 'message')
    client.send(data)
    const [received, binary] = await message
    assert.equal(binary, true)
    assert.deepEqual(received, Buffer.from(data instanceof DataView ? bytes.subarray(1) : bytes))
  }

  const text = eventOnce(peer, 'message')
  client.send({ ok: true })
  const [json, binary] = await text
  assert.equal(binary, false)
  assert.equal(json.toString(), '{"ok":true}')

  const messages = []
  client.onmessage = (event) => messages.push([...new Uint8Array(event.data)])
  const initialMessage = eventOnce(client.ws, 'message')
  peer.send(bytes)
  await initialMessage

  const replacementConnection = eventOnce(server, 'connection')
  const replacementOpen = eventOnce(client, 'open')
  client.refresh()
  const [[replacement]] = await Promise.all([replacementConnection, replacementOpen])
  assert.equal(opens, 2)
  assert.equal(client.binaryType, 'arraybuffer')

  const replacementMessage = eventOnce(client.ws, 'message')
  replacement.send(bytes)
  await replacementMessage
  assert.deepEqual(messages, [[10, 20, 30], [10, 20, 30]])

  client.onmessage = null
  const finalMessage = eventOnce(client.ws, 'message')
  replacement.send(bytes)
  await finalMessage
  assert.equal(messages.length, 2)
})
