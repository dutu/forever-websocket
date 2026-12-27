import { EventEmitter } from 'node:events'

/**
 * Minimal ws-compatible transport for deterministic connection tests.
 */
export class FakeSocket extends EventEmitter {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3

  constructor(name = 'socket') {
    super()
    this.name = name
    this.readyState = FakeSocket.CONNECTING
    this.binaryType = 'blob'
    this.url = 'ws://fake'
    this.protocol = ''
    this.bufferedAmount = 0
    this.extensions = ''
    this.terminatedCount = 0
    this.closedCount = 0
    this.pingCount = 0
    this.sentMessages = []
  }

  // Test helpers to simulate events coming from the server
  simulateOpen() {
    this.readyState = FakeSocket.OPEN
    this.emit('open')
  }

  simulateMessage(data) {
    this.emit('message', data)
  }

  simulatePing(data) {
    this.emit('ping', data)
  }

  simulatePong(data) {
    this.emit('pong', data)
  }

  simulateClose(code = 1006, reason = Buffer.alloc(0)) {
    this.readyState = FakeSocket.CLOSED
    this.emit('close', code, reason)
    this.onclose?.({ code, reason: reason.toString() })
  }

  // WebSocket API
  ping(data, mask) {
    this.pingCount += 1
    return true
  }

  send(data) {
    this.sentMessages.push(data)
  }

  close(code, reason) {
    this.closedCount += 1
    this.readyState = FakeSocket.CLOSED
    queueMicrotask(() => this.simulateClose(code, reason))
  }

  terminate() {
    this.terminatedCount += 1
    this.readyState = FakeSocket.CLOSED
    queueMicrotask(() => this.simulateClose())
  }
}

/**
 * Resolves after `ms` milliseconds.
 */
export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
