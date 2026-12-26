import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { ForeverWebSocket } from 'forever-websocket'

test('EventTarget sockets support EventEmitter listeners and EventListener objects', async () => {
  const socket = new EventTarget()
  const client = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: null,
    createWebSocket: () => socket,
  })
  const calls = []
  const listener = {
    handleEvent(event) {
      assert.equal(this, listener)
      calls.push(event.data)
    },
  }
  const removed = () => calls.push('removed listener')
  client.addEventListener('message', null)
  client.addEventListener('message', listener)
  client.on('message', removed)
  client.off('message', removed)
  await client.connect()

  client.once('message', (event) => calls.push('once: ' + event.data))
  socket.dispatchEvent(new MessageEvent('message', { data: 'first' }))
  client.removeEventListener('message', listener)
  socket.dispatchEvent(new MessageEvent('message', { data: 'second' }))

  assert.deepEqual(calls, ['first', 'once: first'])
})

test('aborting before connecting removes the listener from the client registry', () => {
  const client = new ForeverWebSocket('ws://x', { automaticOpen: false })
  const controller = new AbortController()
  const listener = () => assert.fail('aborted listener was called')

  client.addEventListener('message', listener, { signal: controller.signal })
  controller.signal.dispatchEvent(new Event('abort'))
  assert.deepEqual(client.listeners('message'), [listener])
  controller.abort()
  client.addEventListener('message', listener, { signal: controller.signal })

  assert.deepEqual(client.listeners('message'), [])
  assert.equal(client.listenerCount('message'), 0)
  assert.deepEqual(client.eventNames(), [])
  assert.equal(client.emit('message'), false)
  client.dispatchEvent(new Event('message'))
})

test('dispatchEvent delivers before connecting and preserves cancellation on a live socket', async () => {
  const socket = new EventTarget()
  const client = new ForeverWebSocket('ws://x', {
    automaticOpen: false,
    reconnect: { initialDelay: 5, randomizeDelay: false },
    createWebSocket: () => socket,
  })
  const callback = (event) => event.preventDefault()
  let delays = 0
  client.on('delay', () => delays++)
  client.addEventListener('close', callback)

  assert.equal(client.dispatchEvent(new Event('close', { cancelable: true })), false)
  await client.connect()
  assert.equal(client.dispatchEvent(new Event('close', { cancelable: true })), false)
  assert.equal(delays, 0)
})

test('off removes listeners when Array.findLast is unavailable', () => {
  const client = new ForeverWebSocket('ws://x', { automaticOpen: false })
  const listener = () => {}
  const findLast = Array.prototype.findLast
  client.on('message', listener)
  try {
    Array.prototype.findLast = undefined
    client.off('message', listener)
  } finally {
    Array.prototype.findLast = findLast
  }
  assert.deepEqual(client.listeners('message'), [])
})

test('binary sends and live settings work across real connections', { timeout: 5000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  let client
  t.after(() => {
    client?.terminate()
    for (const peer of server.clients) peer.terminate()
    return new Promise((resolve) => server.close(resolve))
  })
  await once(server, 'listening')

  const connection = once(server, 'connection')
  client = new ForeverWebSocket(`ws://127.0.0.1:${server.address().port}`, {
    reconnect: { initialDelay: 5, randomizeDelay: false },
  })
  let opens = 0
  client.onopen = () => opens++
  const [[peer]] = await Promise.all([connection, once(client.ws, 'open')])
  assert.equal(opens, 1)

  client.binaryType = 'arraybuffer'
  const bytes = new Uint8Array([10, 20, 30])
  for (const data of [bytes.buffer, bytes, new DataView(bytes.buffer, 1, 2), new Blob([bytes]), Buffer.from(bytes)]) {
    const message = once(peer, 'message')
    client.send(data)
    const [received, binary] = await message
    assert.equal(binary, true)
    assert.deepEqual(received, Buffer.from(data instanceof DataView ? bytes.subarray(1) : bytes))
  }

  const text = once(peer, 'message')
  client.send({ ok: true })
  const [json, binary] = await text
  assert.equal(binary, false)
  assert.equal(json.toString(), '{"ok":true}')

  const messages = []
  client.onmessage = (event) => messages.push([...new Uint8Array(event.data)])
  const initialMessage = once(client.ws, 'message')
  peer.send(bytes)
  await initialMessage

  const replacementConnection = once(server, 'connection')
  const replacementOpen = new Promise((resolve) => client.once('open', resolve))
  client.refresh()
  const [[replacement]] = await Promise.all([replacementConnection, replacementOpen])
  assert.equal(opens, 2)
  assert.equal(client.binaryType, 'arraybuffer')

  const replacementMessage = once(client.ws, 'message')
  replacement.send(bytes)
  await replacementMessage
  assert.deepEqual(messages, [[10, 20, 30], [10, 20, 30]])

  client.onmessage = null
  const finalMessage = once(client.ws, 'message')
  replacement.send(bytes)
  await finalMessage
  assert.equal(messages.length, 2)
})
