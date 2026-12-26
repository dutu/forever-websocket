/*
  Scenario: a listener of the `timeout` event throws. The exception escapes from a timer, which would
  make `node:test` fail the whole file, so this scenario runs in its own process and asserts that
  the inactive socket was still terminated.
*/
import assert from 'node:assert/strict'
import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket } from '../helpers/fakeSocket.js'

const expectedMessage = 'timeout listener boom'
const unexpectedErrors = []

// Only the throwing listener error is expected; anything else must fail the scenario
process.on('uncaughtException', (error) => {
  if (error?.message !== expectedMessage) {
    unexpectedErrors.push(error)
  }
})

let socket
const ws = new ForeverWebSocket('ws://x', {
  automaticOpen: false,
  reconnect: null,
  timeout: 20,
  createWebSocket: () => (socket = new FakeSocket()),
})

ws.on('timeout', () => {
  throw new Error(expectedMessage)
})

await ws.connect()
socket.simulateOpen()
await new Promise((resolve) => setTimeout(resolve, 80))

assert.deepEqual(unexpectedErrors, [], 'only the throwing listener error is expected')
assert.equal(socket.terminatedCount, 1, 'the socket must be terminated even though the timeout listener threw')
console.log(`SCENARIO_OK timeout terminatedCount=${socket.terminatedCount}`)
