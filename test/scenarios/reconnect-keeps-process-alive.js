import { ForeverWebSocket } from 'forever-websocket'
import { FakeSocket } from '../helpers/fakeSocket.js'

let attempts = 0
const ws = new ForeverWebSocket('ws://x', {
  automaticOpen: false,
  reconnect: { initialDelay: 5, randomizeDelay: false },
  createWebSocket() {
    attempts += 1
    if (attempts === 1) throw new Error('first attempt failed')

    const socket = new FakeSocket()
    socket.simulateOpen()
    return socket
  },
})

await ws.connect()
process.on('exit', () => {
  if (ws.readyState === FakeSocket.OPEN) console.log('SCENARIO_OK reconnected')
})
