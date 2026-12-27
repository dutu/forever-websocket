import { isAnyArrayBuffer } from 'node:util/types'
import { isObject } from './isObject.js'

const maxTimerDelay = 2 ** 31 - 1
const maxPingPayload = 125

function validateDelay(name, value, allowDisabled = false) {
  if (allowDisabled && (value == null || (Number.isFinite(value) && value <= 0))) return
  if (!Number.isFinite(value) || value < 1 || value > maxTimerDelay) {
    throw new RangeError(`${name} must be a finite number between 1 and ${maxTimerDelay} ms`)
  }
}

function pingPayloadSize(data) {
  if (typeof data === 'number') data = String(data)
  if (!data) return 0
  if (typeof data === 'string') return Buffer.byteLength(data)
  if (ArrayBuffer.isView(data) || isAnyArrayBuffer(data)) return data.byteLength
  if (data instanceof Blob) return data.size
  return Buffer.from(data).byteLength
}

export function validateOptions({ reconnect, ping, timeout, connectTimeout }) {
  if (isObject(reconnect)) {
    const { initialDelay, maxDelay, factor, strategy } = reconnect
    if (initialDelay !== undefined) validateDelay('reconnect.initialDelay', initialDelay)
    if (maxDelay !== undefined) validateDelay('reconnect.maxDelay', maxDelay)
    if (factor !== undefined && (!Number.isFinite(factor) || factor < 1)) {
      throw new RangeError('reconnect.factor must be a finite number greater than or equal to 1')
    }
    if (strategy !== undefined && strategy !== 'fibonacci' && strategy !== 'exponential') {
      throw new RangeError("reconnect.strategy must be 'fibonacci' or 'exponential'")
    }
  }

  validateDelay('timeout', timeout, true)
  validateDelay('connectTimeout', connectTimeout, true)

  if (isObject(ping)) {
    validateDelay('ping.interval', ping.interval)
    if ((ping.pingFrame ?? ping.frame) && pingPayloadSize(ping.data) > maxPingPayload) {
      throw new RangeError(`ping.data must be at most ${maxPingPayload} bytes for a WebSocket ping frame`)
    }
  }
}
