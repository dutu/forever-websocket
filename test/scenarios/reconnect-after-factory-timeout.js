import assert from 'node:assert/strict'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket } from '../helpers/fakeSocket.js'

let attempts = 0
const ws = new ForeverWebSocket('ws://x', {
  automaticOpen: false,
  connectTimeout: 20,
  reconnect: { initialDelay: 5, randomizeDelay: false },
  createWebSocket() {
    attempts += 1
    if (attempts === 1) throw new Error('first attempt failed')
    if (attempts === 2) return new Promise(() => {})

    const socket = new FakeSocket()
    socket.simulateOpen()
    return socket
  },
})

let timeouts = 0
ws.on('connectTimeout', () => { timeouts += 1 })
ws.once('reconnected', (retryNumber) => {
  assert.equal(retryNumber, 2)
  assert.equal(timeouts, 1)
  assert.equal(ws.readyState, FakeSocket.OPEN)
  console.log('SCENARIO_OK reconnect after factory timeout')
})

await ws.connect()
