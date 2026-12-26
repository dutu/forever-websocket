import WebSocket from 'isomorphic-ws'
import EventEmitter from 'eventemitter3'
import { isMethod } from './utils/isMethod.js'
import { isObject } from './utils/isObject.js'
import { createReconnectFactory } from './factories/reconnect.js'
import { createPingFactory } from './factories/ping.js'
import { createTimeoutFactory} from './factories/timeout.js'
import { createConnectTimeoutFactory } from './factories/connectTimeout.js'

function getCapture(options) {
  return typeof options === 'boolean' ? options : Boolean(options?.capture)
}

const eventHandlerNames = ['onopen', 'onmessage', 'onerror', 'onclose']

/**
 * This class represents a reconnecting WebSocket client. It extends the EventEmitter.
 *
 * The class forwards WebSocket properties and methods to the current socket.
 * WebSocket client https://github.com/websockets/ws
 */
export class ForeverWebSocket extends EventEmitter {
// Property names for `options`
  #optionsExtendedPropertyNames = ['automaticOpen', 'reconnect', 'timeout', 'ping', 'createWebSocket', 'connectTimeout']
  // stores constructor parameter - the URL to which to connect
  #address
  // stores constructor parameter - the URL to which to connect#address
  #protocol
  #optionsExtended = {
    automaticOpen: true,
  }
  #optionsWebSocket
  #reconnectManager
  #timeoutManager
  #pingManager
  #connectTimeoutManager
  #pendingConnect
  // stores WebSocket registered listeners, which will be re-registered when a new WebSocket connection is established at reconnect
  #listenersWebSocket = new Map()
  #propertyValues = {}
  #dispatchedEvents = new WeakSet()
  #connectionManagerDisposer

  /**
   * Constructs a new WebSocket connection with enhanced features like automatic reconnection, ping management, and connection timeout handling.
   * This constructor initializes the WebSocket connection based on the provided address, optional protocols, and a set of custom options.
   * It extends the basic WebSocket functionality with support for automatic reconnection, periodic ping messages, and connection timeout detection.
   *
   * @param {string} address - The URL to which the WebSocket should connect.
   * @param {string|string[]} [protocol] - Optional. One or more subprotocols as a string or array of strings.
   * @param {object} [options] - An optional object containing configuration options. This includes both standard WebSocket options and extended options for reconnection, ping, and timeout management.
   *
   * @param {boolean} [options.automaticOpen=true] - Whether to automatically open the WebSocket connection upon instantiation.
   *
   * @param {object} [options.reconnect={}] - Configuration for automatic reconnection. If omitted, reconnection is enabled with default values. If `null`, reconnection is disabled.
   * @param {'fibonacci'|'exponential'} [options.reconnect.strategy='fibonacci'] - The strategy to use for calculating reconnection delay.
   * @param {number} [options.reconnect.initialDelay=50] - The initial delay in milliseconds before attempting a reconnection.
   * @param {number} [options.reconnect.maxDelay=10000] - The maximum delay in milliseconds between reconnection attempts.
   * @param {number} [options.reconnect.factor=1.5] - The multiplicative factor for calculating the next delay in the 'exponential' strategy.
   * @param {boolean} [options.reconnect.randomizeDelay=true] - Whether to apply up to 20% randomized jitter while keeping the delay within `maxDelay`.
   *
   * @param {number} [options.timeout] - The timeout in milliseconds for detecting loss of connection. A timeout event is triggered if no messages are received within this period.
   *
   * @param {number} [options.connectTimeout] - The timeout in milliseconds for establishing the connection. If the connection is not open within this period a `connectTimeout` event is emitted, the pending connection is closed and a reconnect is attempted (if reconnection is enabled). When omitted, no connect timeout is applied. In Node.js the underlying `ws` `handshakeTimeout` option can be used as well, and is passed through to the WebSocket.
   *
   * @param {object} [options.ping] - Configuration for sending ping messages to maintain the connection.
   * @param {number} [options.ping.interval] - The interval in milliseconds at which ping messages are sent.
   * @param {any} [options.ping.data] - The data to send in the ping message.
   * @param {boolean} [options.ping.pingFrame=false] - Whether to send the ping as a WebSocket ping frame. `frame` is accepted as an alias.
   * @param {boolean} [options.ping.mask] - Whether to mask the ping data.
   *
   * @param {function} [options.createWebSocket] - A function that returns a new WebSocket instance or a promise for one.
   *
   * @example
   * const ws = new ForeverWebSocket('ws://example.com', 'protocol', {
   *   automaticOpen: true,
   *   reconnect: {
   *     strategy: 'fibonacci',
   *     initialDelay: 100,
   *     maxDelay: 5000,
   *     randomizeDelay: true
   *   },
   *   ping: {
   *     interval: 2000,
   *     data: 'ping',
   *     pingFrame: true
   *   },
   *   timeout: 30000
   * });
   *
   * ws.on('connecting', (retryNumber, lastConnectionTimestamp) => console.log(`Reconnecting attempt #${retryNumber} since ${lastConnectionTimestamp}`));
   * ws.on('delay', (retryNumber, delay) => console.log(`Delaying next reconnect attempt by ${delay}ms (Attempt #${retryNumber})`));
   * ws.on('timeout', (lastActiveMts) => console.log(`Connection timed out. Last activity at ${lastActiveMts}`));
   */
  constructor(address, protocol, options) {
    super()
    this.#initializeClassParameters(address, protocol, options)
    this.#replicateWebSocketProperties()
    this.#setupReconnectManager()
    this.#setupPingManager()
    this.#setupTimeoutManager()
    this.#setupConnectTimeoutManager()
    if (this.#optionsExtended.automaticOpen) {
      this.connect()
    }
  }

  /**
   * Returns the readyState of the underlying WebSocket or `undefined` if it does not exist.
   * When the underlying WebSocket object does not exist it returns `undefined`
   *
   * @returns {number|null}
   */
  get readyState() {
    return this.ws?.readyState
  }

  on(eventName, listener, options) {
    return this.#registerEventListener(eventName, listener, options, 'on')
  }

  /**
   * Alias for `on()`. Registers the listener so that it is re-attached when a new WebSocket is created at reconnect.
   *
   * @returns {this}
   */
  addListener(eventName, listener, options) {
    return this.on(eventName, listener, options)
  }

  addEventListener(eventName, listener, options) {
    if (listener == null || options?.signal?.aborted) return this

    return this.#registerEventListener(eventName, listener, options, 'addEventListener')
  }

  dispatchEvent(event) {
    const socket = this.ws
    if (typeof socket?.dispatchEvent === 'function') {
      if (this.#dispatchedEvents.has(event)) return socket.dispatchEvent(event)

      this.#dispatchedEvents.add(event)
      try {
        return socket.dispatchEvent(event)
      } finally {
        this.#dispatchedEvents.delete(event)
      }
    }

    // Use EventTarget's propagation and cancellation rules even without a native socket.
    const target = new EventTarget()
    const registrations = this.#listenersWebSocket.get(event?.type)
    for (const registration of registrations ?? []) {
      target.addEventListener(event.type, (...args) => {
        if (registrations.has(registration)) registration.emitterCallback.apply(this, args)
      }, registration.method === 'addEventListener' ? registration.options : undefined)
    }
    const handlerName = 'on' + event?.type
    const handler = eventHandlerNames.includes(handlerName) && this[handlerName]
    if (typeof handler === 'function') {
      target.addEventListener(event.type, (event) => {
        if (handler.call(this, event) === false) event.preventDefault()
      })
    }
    return target.dispatchEvent(event)
  }

  once(eventName, listener, options) {
    return this.#registerEventListener(eventName, listener, options, 'on', true)
  }

  listeners(eventName) {
    return Array.from(this.#listenersWebSocket.get(eventName) ?? [], ({ listener }) => listener)
  }

  off(eventName, listener) {
    if (!listener) return this.removeAllListeners(eventName)

    const registrations = this.#listenersWebSocket.get(eventName)
    const registration = registrations && [...registrations].reverse().find((entry) => entry.listener === listener)
    if (registration) {
      this.#removeEventListenerRegistration(eventName, registration)
    }
    return this
  }

  /**
   * Alias for `off()`. Deregisters the listener so that it is no longer re-attached at reconnect.
   *
   * @returns {this}
   */
  removeListener(eventName, listener) {
    return this.off(eventName, listener)
  }

  removeEventListener(eventName, listener, options) {
    const registrations = this.#listenersWebSocket.get(eventName)
    if (!registrations) return this

    const capture = getCapture(options)
    for (const registration of [...registrations]) {
      if (registration.method === 'addEventListener' && registration.listener === listener &&
          registration.capture === capture) {
        this.#removeEventListenerRegistration(eventName, registration)
      }
    }
    return this
  }

  removeAllListeners(eventName) {
    const names = eventName === undefined ? [...this.#listenersWebSocket.keys()] : [eventName]
    for (const name of names) {
      for (const registration of [...(this.#listenersWebSocket.get(name) ?? [])]) {
        this.#removeEventListenerRegistration(name, registration)
      }
    }
    return this
  }

  /**
   * Sends text or binary data to the WebSocket server. Other objects are sent as JSON.
   *
   * Note: Calling `send` while the connection is still establishing (CONNECTING state) or
   * if the WebSocket object does not exist (e.g., not initialized or already closed) will result in an exception.
   *
   * @param {string|ArrayBuffer|ArrayBufferView|Blob|Object} data - The data to send to the server.
   * @throws {Error} If the WebSocket connection is not open or the WebSocket object does not exist.
   */
  send(data) {
    if (typeof data === 'object') {
      const type = Object.prototype.toString.call(data)
      const binary = ArrayBuffer.isView(data) || type === '[object ArrayBuffer]' ||
        type === '[object SharedArrayBuffer]' || type === '[object Blob]' || type === '[object File]'
      if (!binary) data = JSON.stringify(data)
    }
    this.ws.send(data)
  }

  /**
   * Initiates a connection to the WebSocket server. If a socket factory is pending or the socket
   * is already connecting or open, the function returns early. Use `refresh()` to replace an
   * existing socket.
   *
   * @returns {Promise<void>} A promise for socket setup when starting a new connection.
   *                          The socket can still be `CONNECTING` when the promise resolves.
   *                          The promise also resolves if the attempt is cancelled while waiting for the factory.
   *
   * @example
   * const ws = new ForeverWebSocket('wss://example.com', { automaticOpen: false })
   * ws.once('open', () => ws.send('hello'))
   * await ws.connect()
   */
  connect() {
    return this.#connect(false)
  }

  async #connect(preserveReconnectState) {
    if (this.#pendingConnect || this.#isWebSocketOpen() || this.ws?.readyState === WebSocket.CONNECTING) {
      return
    }

    // Check if old WebSocket exists
    if (this.ws) {
      this.#cleanupWebSocket()
    }

    if (!preserveReconnectState) {
      this.#reconnectManager?.reset()
    }

    this.#stopConnectionManagers()
    return new Promise((resolve, reject) => {
      const attempt = { resolveOnCancel: resolve }
      this.#pendingConnect = attempt
      this.#connectTimeoutManager?.start()
      this.#createAndAttachSocket(attempt).then(resolve, reject)
    })
  }

  async #createAndAttachSocket(attempt) {
    let socket
    try {
      if (this.#optionsExtended.createWebSocket) {
        socket = await this.#optionsExtended.createWebSocket()
      } else {
        socket = new WebSocket(this.#address, this.#protocol, this.#optionsWebSocket)
      }
    } catch (error) {
      if (this.#pendingConnect !== attempt) return

      // The factory has finished. Preserve errors thrown by a listener that closes the client.
      attempt.resolveOnCancel = undefined
      try {
        this.emit('error', error)
      } finally {
        // An error listener can close this attempt and start another one.
        if (this.#pendingConnect === attempt) {
          this.#pendingConnect = undefined
          this.#handleConnectFailure()
        }
      }

      return
    }

    if (this.#pendingConnect !== attempt) {
      this.#abortSocket(socket)
      return
    }

    this.#pendingConnect = undefined
    const readyState = socket.readyState
    if (readyState === WebSocket.CLOSING || readyState === WebSocket.CLOSED) {
      try {
        this.#handleConnectFailure()
      } finally {
        if (readyState === WebSocket.CLOSING) this.#abortSocket(socket)
      }
      return
    }

    this.ws = socket
    this.#reattachConnectionManagers()
    this.#reattachEventListeners()
    this.#applyPropertyValues()
    if (this.#isWebSocketOpen()) {
      this.#handleSocketOpen()
    }
  }

  /**
   * Refreshes the WebSocket connection by closing the current connection and triggering a reconnection.
   * This can be used to manually reset the connection with optional closure code and reason.
   *
   * @param {number} [code] - Optional status code indicating why the connection is being closed.
   * @param {string} [reason] - Optional human-readable string explaining why the connection is closing.
   */
  refresh(code, reason) {
    this.ws?.close(code, reason)
  }

  /**
   * Closes the current WebSocket connection and halts any further attempts to reconnect.
   * Use this method to intentionally disconnect and clean up resources.
   *
   * @param {number} [code] - An optional numeric value indicating the status code explaining why the connection is being closed.
   * @param {string} [reason] - An optional string providing a human-readable explanation of why the connection is closing.
   */
  close(code, reason) {
    this.#cancelPendingConnect()
    this.#stopConnectionManagers()
    this.#reconnectManager?.stop()
    this.ws?.close(code, reason)
  }

  /**
   * Terminates the WebSocket (forcibly closes the connection) and stops reconnecting.
   *
   * For some browser WebSocket implementation this method is not available, in which case internally this calls `WebSocket.close()`.
   */
  terminate() {
    this.#cancelPendingConnect()
    this.#stopConnectionManagers()
    this.#reconnectManager?.stop()
    if (typeof this.ws?.terminate === 'function') {
      this.ws?.terminate()
    } else {
      this.ws?.close()
    }
  }

  /**
   * Selectively updates configuration options for the instance.
   *
   * Features which were not configured at construction are created on demand. Passing `null` disables
   * a feature at runtime: it stops and removes the corresponding manager. For `timeout` and
   * `connectTimeout` a non-positive value has the same effect as `null`.
   *
   * @param {object} [options] - An optional object containing configuration options. This includes both standard WebSocket options and extended options for reconnection, ping, and timeout management.
   *
   * @param {object|null} [options.reconnect] - Configuration for automatic reconnection. Pass `null` to disable reconnection.
   * @param {number|null} [options.timeout] - The timeout in milliseconds for detecting loss of connection. A timeout event is triggered if no messages are received within this period. Pass `null` or `0` to disable it.
   * @param {number|null} [options.connectTimeout] - The timeout in milliseconds for establishing the connection. Pass `null` or `0` to disable it.
   * @param {object|null} [options.ping] - Configuration for sending ping messages to maintain the connection. Pass `null` to disable pings.
   * @param {function} [options.createWebSocket] - A function that returns a new WebSocket instance or a promise for one.
   */
  updateOptions(options) {
    if (!isObject(options)) {
      return
    }

    if (options.hasOwnProperty('reconnect')) {
      if (options.reconnect === null) {
        this.#disposeReconnectManager()
        this.#optionsExtended.reconnect = null
      } else {
        const reconnectOptions = {
          ...(isObject(this.#optionsExtended.reconnect) ? this.#optionsExtended.reconnect : {}),
          ...options.reconnect,
        }
        this.#optionsExtended.reconnect = reconnectOptions
        this.#ensureReconnectManager().update(reconnectOptions)
      }
    }

    if (options.hasOwnProperty('timeout')) {
      if (!(options.timeout > 0)) {
        this.#disposeTimeoutManager()
        this.#optionsExtended.timeout = null
      } else {
        this.#optionsExtended.timeout = options.timeout
        this.#ensureTimeoutManager().update({ timeout: options.timeout })
        if (this.#isWebSocketOpen()) {
          this.#timeoutManager.start()
        }
      }
    }

    if (options.hasOwnProperty('connectTimeout')) {
      if (!(options.connectTimeout > 0)) {
        this.#disposeConnectTimeoutManager()
        this.#optionsExtended.connectTimeout = null
      } else {
        this.#optionsExtended.connectTimeout = options.connectTimeout
        this.#ensureConnectTimeoutManager().update({ timeout: options.connectTimeout })
        if (this.#pendingConnect || this.ws?.readyState === WebSocket.CONNECTING) {
          this.#connectTimeoutManager.start()
        }
      }
    }

    if (options.hasOwnProperty('ping')) {
      if (options.ping === null) {
        this.#disposePingManager()
        this.#optionsExtended.ping = null
      } else {
        const pingOptions = {
          ...(isObject(this.#optionsExtended.ping) ? this.#optionsExtended.ping : {}),
          ...options.ping,
        }
        this.#optionsExtended.ping = pingOptions
        this.#ensurePingManager().update({ interval: pingOptions.interval })
        if (this.#isWebSocketOpen()) {
          this.#pingManager.start()
        }
      }
    }

    if (options.hasOwnProperty('createWebSocket')) {
      this.#optionsExtended.createWebSocket = options.createWebSocket
    }
  }

  #registerEventListener(eventName, listener, options, method, once = options?.once) {
    const eventTarget = method === 'addEventListener'
    if (typeof listener !== 'function' && !(eventTarget && typeof listener === 'object')) {
      throw new TypeError('The listener must be a function')
    }

    const registrations = this.#listenersWebSocket.get(eventName) ?? new Set()
    const capture = eventTarget && getCapture(options)
    if (eventTarget) {
      for (const registration of registrations) {
        if (registration.method === method && registration.listener === listener &&
            registration.capture === capture && !registration.options?.signal?.aborted) {
          return this
        }
      }

      options = { capture, once, passive: options?.passive, signal: options?.signal }
    }

    const signal = eventTarget && options.signal
    const owner = this
    const onCallback = once ? emitterCallback : listener
    const registration = { listener, options, method, capture, emitterCallback, onCallback }
    function emitterCallback(...args) {
      if (signal?.aborted) return

      // Consume this registration before invoking it, including on a reentrant emit.
      if (!once || owner.#removeEventListenerRegistration(eventName, registration)) {
        if (typeof listener === 'function') {
          listener.apply(this, args)
        } else {
          listener.handleEvent(...args)
        }
      }
    }

    this.#attachEventListener(eventName, registration)
    this.#listenersWebSocket.set(eventName, registrations)
    registrations.add(registration)
    super.on(eventName, emitterCallback)

    if (signal) {
      const abort = () => {
        if (signal.aborted) this.#removeEventListenerRegistration(eventName, registration)
      }
      registration.removeAbortListener = () => signal.removeEventListener('abort', abort)
      if (signal.aborted) {
        abort()
      } else {
        signal.addEventListener('abort', abort)
      }
    }
    return this
  }

  #removeEventListenerRegistration(eventName, registration) {
    const registrations = this.#listenersWebSocket.get(eventName)
    if (!registrations?.delete(registration)) return false

    if (registrations.size === 0) this.#listenersWebSocket.delete(eventName)
    super.off(eventName, registration.emitterCallback)
    registration.removeAbortListener?.()
    this.#detachEventListener(eventName, registration)
    return true
  }

  #attachEventListener(eventName, { emitterCallback, onCallback, options, method }) {
    const socket = this.ws
    if (method === 'on' && typeof socket?.on === 'function') {
      socket.on(eventName, onCallback, options)
    } else if (typeof eventName !== 'symbol') {
      // Use a distinct callback per registration because EventTarget deduplicates callbacks.
      socket?.addEventListener(eventName, emitterCallback, method === 'addEventListener' ? options : undefined)
    }
  }

  #detachEventListener(eventName, { emitterCallback, onCallback, capture, method }, socket = this.ws) {
    if (!socket) return

    if (method === 'on' && typeof socket.on === 'function') {
      const off = socket.off ?? socket.removeListener
      off?.call(socket, eventName, onCallback)
    } else if (typeof eventName !== 'symbol') {
      socket.removeEventListener(eventName, emitterCallback, { capture })
    }
  }

  #isWebSocketOpen() {
    return this.ws?.readyState === WebSocket.OPEN
  }

  #reattachConnectionManagers() {
    // Capture the socket these handlers belong to, so events coming from a socket which has
    // been superseded in the meantime (e.g. by `connect()`) are ignored.
    const socket = this.ws
    const disposers = []
    this.#connectionManagerDisposer = { socket, disposers }

    const addEventListener = (eventName, listener) => {
      disposers.push(() => socket.removeEventListener(eventName, listener))
      socket.addEventListener(eventName, listener)
    }
    const addEmitterListener = (eventName, listener) => {
      socket.on(eventName, listener)
      const off = socket.off ?? socket.removeListener
      if (typeof off === 'function') {
        disposers.push(() => off.call(socket, eventName, listener))
      }
    }

    addEventListener('open', (event) => {
      if (this.ws !== socket || this.#dispatchedEvents.has(event)) return

      this.#handleSocketOpen()
    })

    // When a message is received, reset timeout manager
    addEventListener('message', (event) => {
      if (this.ws !== socket || this.#dispatchedEvents.has(event)) return
      this.#timeoutManager?.reset()
    })

    // When a ping or pong frame is received, refresh timeout manager
    // Note: Not all WebSocket implementations support `on()` method and `ping`/`pong` events
    if (typeof socket.on === 'function') {
      // Node's ws emits 'error' before 'close' on handshake failure. Keep the error
      // handled so 'close' can drive reconnection even without a user listener.
      addEmitterListener('error', () => {})

      addEmitterListener('pong', () => {
        if (this.ws !== socket) return
        this.#timeoutManager?.reset()
      })

      addEmitterListener('ping', () => {
        if (this.ws !== socket) return
        this.#timeoutManager?.reset()
      })
    }

    // When WebSocket closes, stop ping and timeout managers and schedule next reconnect if reconnect manager is defined and not stopped manually.
    addEventListener('close', (event) => {
      if (this.ws !== socket || this.#dispatchedEvents.has(event)) return

      this.#stopConnectionManagers()
      // Let close listeners finish before releasing the closed transport.
      queueMicrotask(() => {
        if (this.ws === socket) this.#releaseSocket(socket)
      })
      this.#scheduleNextConnect()
    })
  }

  /*
    Attach registered event listeners to the new underlying WebSocket object
   */
  #reattachEventListeners() {
    for (const [eventName, registrations] of this.#listenersWebSocket) {
      for (const registration of registrations) {
        this.#attachEventListener(eventName, registration)
      }
    }
  }

  #detachConnectionManagerListeners(socket) {
    const disposer = this.#connectionManagerDisposer
    if (disposer?.socket !== socket) return

    this.#connectionManagerDisposer = undefined
    for (const dispose of disposer.disposers.reverse()) {
      try {
        dispose()
      } catch {
        // Continue cleaning up the remaining listeners.
      }
    }
  }

  #detachSocketListeners(socket) {
    for (const [eventName, registrations] of this.#listenersWebSocket) {
      for (const registration of registrations) {
        try {
          this.#detachEventListener(eventName, registration, socket)
        } catch {
          // Continue cleaning up the socket if a listener cannot be detached.
        }
      }
    }

    for (const name of eventHandlerNames) {
      const handler = this.#propertyValues[name]
      if (typeof handler !== 'function') continue

      try {
        if (socket[name] === handler) socket[name] = null
      } catch {
        // Continue cleanup if the socket does not support clearing this property.
      }
    }

    this.#detachConnectionManagerListeners(socket)
  }

  #releaseSocket(socket) {
    if (this.ws === socket) this.ws = null
    this.#detachSocketListeners(socket)
  }

  #cleanupWebSocket(forceTerminate = false) {
    const socket = this.ws
    if (!socket) return

    this.ws = null
    this.#detachSocketListeners(socket)

    try {
      // Close the WebSocket if it's not already closed, using terminate if available for non-open states
      if (socket.readyState !== WebSocket.CLOSED) {
        if ((forceTerminate || socket.readyState !== WebSocket.OPEN) && typeof socket.terminate === 'function') {
          socket.terminate()
        } else {
          socket.close()
        }
      }
    } catch {
      // Handle or ignore the error silently without using console.log
    }
  }

  /**
   * Initializes class parameters from the constructor arguments.
   * Separates and stores address, protocol, and options for further use in the class.
   * This method sets up the initial configuration based on the provided parameters.
   *
   * @param {string} address - The URL to which the WebSocket should connect.
   * @param {string|string[]} protocol - Optional. One or more subprotocols as a string or array of strings.
   * @param {object} [options] - Optional configuration options for both the WebSocket and extended functionalities like reconnection, ping, etc.
   * @private
   */
  #initializeClassParameters(address, protocol, options) {
    // Store address parameter
    this.#address = address

    // Store protocol parameter
    let allOptions
    if (Array.isArray(protocol) || typeof protocol === 'string') {
      this.#protocol = protocol
    }

    // Determine if the protocol argument is actually representing options (in case the protocol is omitted but options are provided)
    // and appropriately assign the protocol and options to their respective internal properties.
    if (isObject(options)) {
      allOptions = options
    } else if (isObject(protocol)) {
      allOptions = protocol
    } else {
      allOptions = {}
    }

    // Parse and assign options to two categories: WebSocket native options and extended (ForeverWebSocket) options.
    Object.keys(allOptions).forEach((key) => {
      if (this.#optionsExtendedPropertyNames.includes(key)) {
        if (isObject(allOptions[key]) && isObject(this.#optionsExtended[key])) {
          // if key value is an object, keep default values if not specified in parameter `options`
          this.#optionsExtended[key] = { ...this.#optionsExtended[key], ...allOptions[key] }
        } else {
          // else store the specified value
          this.#optionsExtended[key] = allOptions[key]
        }
      } else {
        // For standard WebSocket options, initialize the storage object if it hasn't been already, then store the options.
        this.#optionsWebSocket ??= {}
        this.#optionsWebSocket[key] = allOptions[key]
      }
    })
  }

  #replicateWebSocketProperties() {
    // Dynamically add properties and methods from the WebSocket class to this instance, excluding reserved names.
    // This ensures the instance mimics the WebSocket API closely, providing a familiar interface to users.
    const manuallyDefinedPropertyNames = ['close', 'send', 'terminate', 'constructor', 'readyState', 'addEventListener', 'removeEventListener', 'dispatchEvent']
    // Default values returned while the underlying WebSocket does not exist
    const defaultValueGetters = {
      binaryType: () => 'blob',
      bufferedAmount: () => 0,
      extensions: () => '',
      isPaused: () => false,
      protocol: () => '',
      url: () => this.#address,
    }
    const propertyNames = Object.getOwnPropertyNames(WebSocket.prototype)
    for (const propertyName of propertyNames) {
      if (manuallyDefinedPropertyNames.includes(propertyName)) continue

      if (isMethod(WebSocket.prototype, propertyName)) {
        this[propertyName] = (...args) => this.ws[propertyName](...args)
      } else {
        const eventHandler = eventHandlerNames.includes(propertyName)
        Object.defineProperty(this, propertyName, {
          get: () => {
            if (this.ws) {
              return this.ws[propertyName]
            }
            if (Object.prototype.hasOwnProperty.call(this.#propertyValues, propertyName)) {
              return this.#propertyValues[propertyName]
            }
            return eventHandler ? null : defaultValueGetters[propertyName]?.()
          },
          set: (value) => {
            if (eventHandler && typeof value !== 'function') value = null

            if (this.ws) {
              this.ws[propertyName] = value
            }
            if (!this.ws || eventHandler || propertyName === 'binaryType') {
              // Read back the live value in case the socket ignored the assignment.
              this.#propertyValues[propertyName] = this.ws ? this.ws[propertyName] : value
            }
          }
        })
      }
    }
  }

  /*
    Apply remembered property values to the new socket.
  */
  #applyPropertyValues() {
    for (const [propertyName, value] of Object.entries(this.#propertyValues)) {
      try {
        this.ws[propertyName] = value
      } catch (error) {
        // Some WebSocket properties are read-only; ignore
      }
    }
  }

  /**
   * Sets up the reconnection manager based on the options provided to the constructor.
   * This manager handles automatic reconnection attempts following disconnections,
   * using a strategy defined in the options (e.g., fibonacci or exponential backoff).
   * It is only initialized if reconnection options are provided and enabled.
   *
   * @private
   */
  #setupReconnectManager() {
    if (this.#optionsExtended?.reconnect !== null) {
      this.#ensureReconnectManager()
    }
  }

  #ensureReconnectManager() {
    if (this.#reconnectManager) {
      return this.#reconnectManager
    }

    const reconnectOptions = isObject(this.#optionsExtended.reconnect) ? this.#optionsExtended.reconnect : {}

    const reconnectManager = createReconnectFactory(
      reconnectOptions,
      (retryNumber, lastConnectionTimestamp) => {
        try {
          this.emit('connecting', retryNumber, lastConnectionTimestamp)
        } finally {
          // A listener can stop this manager while the event is being emitted.
          if (!reconnectManager.isStopped()) {
            this.#connect(true)
          }
        }
      },
      (retryNumber, delay) => {
        this.emit('delay', retryNumber, delay)
      }
    )

    this.#reconnectManager = reconnectManager
    return reconnectManager
  }

  #disposeReconnectManager() {
    this.#reconnectManager?.stop()
    this.#reconnectManager = undefined
  }

  /**
   * Initializes the ping manager that periodically sends ping messages to keep the WebSocket connection alive.
   * The configuration for ping intervals and the content of ping messages are taken from the constructor's options.
   * This manager is activated only if ping options are explicitly provided.
   *
   * @private
   */
  #setupPingManager() {
    if (isObject(this.#optionsExtended.ping)) {
      this.#ensurePingManager()
    }
  }

  #ensurePingManager() {
    if (this.#pingManager) {
      return this.#pingManager
    }

    const pingOptions = isObject(this.#optionsExtended.ping) ? this.#optionsExtended.ping : {}

    this.#pingManager = createPingFactory(
      {
        interval: pingOptions.interval,
      },
      () => {
        const currentPingOptions = isObject(this.#optionsExtended.ping) ? this.#optionsExtended.ping : {}
        if (this.readyState === WebSocket.OPEN) {
          // `pingFrame` is the documented name, `frame` is accepted as an alias
          const sendAsPingFrame = currentPingOptions.pingFrame ?? currentPingOptions.frame
          if (typeof this.ping === 'function' && sendAsPingFrame) {
            this.ping(currentPingOptions.data, currentPingOptions.mask)
          } else {
            this.send(currentPingOptions.data)
          }
        }
      }
    )

    return this.#pingManager
  }

  #disposePingManager() {
    this.#pingManager?.stop()
    this.#pingManager = undefined
  }

  /**
   * Creates a timeout manager that monitors the connection for inactivity.
   * If no messages are received within a specified timeout period, a callback is triggered,
   * potentially to close the connection or attempt a reconnection.
   * This functionality is enabled through the options provided to the constructor.
   *
   * @private
   */
  #setupTimeoutManager() {
    // Create timeout manager if needed
    if (this.#optionsExtended.hasOwnProperty('timeout') && this.#optionsExtended.timeout > 0) {
      this.#ensureTimeoutManager()
    }
  }

  #ensureTimeoutManager() {
    if (this.#timeoutManager) {
      return this.#timeoutManager
    }

    this.#timeoutManager = createTimeoutFactory(
      {
        timeout: this.#optionsExtended.timeout
      },
      (lastActiveMts) => this.#handleInactivityTimeout(lastActiveMts)
    )

    return this.#timeoutManager
  }

  #disposeTimeoutManager() {
    this.#timeoutManager?.stop()
    this.#timeoutManager = undefined
  }

  #handleInactivityTimeout(lastActiveMts) {
    const socket = this.ws
    if (socket?.readyState !== WebSocket.OPEN) return

    try {
      this.emit('timeout', lastActiveMts)
    } finally {
      if (this.ws === socket) {
        this.#stopConnectionManagers()
        if (socket.readyState === WebSocket.OPEN) {
          this.#abortSocket(socket)
        }
        // A transport without terminate() can stay CLOSING while we start the next attempt.
        if (this.ws === socket) {
          if (socket.readyState === WebSocket.OPEN) this.#cleanupWebSocket()
          this.#scheduleNextConnect()
        }
      }
    }
  }

  /**
   * Sets up the connect timeout manager. This manager detects connections which are never established
   * (for example a blackholed TCP connect) and triggers a reconnect instead of hanging in `CONNECTING`.
   *
   * @private
   */
  #setupConnectTimeoutManager() {
    if (this.#optionsExtended.connectTimeout > 0) {
      this.#ensureConnectTimeoutManager()
    }
  }

  #ensureConnectTimeoutManager() {
    if (this.#connectTimeoutManager) {
      return this.#connectTimeoutManager
    }

    this.#connectTimeoutManager = createConnectTimeoutFactory(
      {
        timeout: this.#optionsExtended.connectTimeout
      },
      () => this.#handleConnectTimeout()
    )

    return this.#connectTimeoutManager
  }

  #disposeConnectTimeoutManager() {
    this.#connectTimeoutManager?.stop()
    this.#connectTimeoutManager = undefined
  }

  /*
    Called when a connection is not established within the configured `connectTimeout`.
  */
  #handleConnectTimeout() {
    const attempt = this.#pendingConnect
    const socket = this.ws
    try {
      this.emit('connectTimeout')
    } finally {
      // Release the caller even if the factory never settles.
      attempt?.resolveOnCancel?.()
      if (this.#pendingConnect === attempt && this.ws === socket) {
        // Detach the socket before its close event can reach user listeners or schedule a second retry.
        this.#pendingConnect = undefined
        this.#stopConnectionManagers()
        this.#cleanupWebSocket(true)
        this.#scheduleNextConnect()
      }
    }
  }

  #cancelPendingConnect() {
    const attempt = this.#pendingConnect
    this.#pendingConnect = undefined
    attempt?.resolveOnCancel?.()
  }

  #abortSocket(socket) {
    if (!socket) return

    try {
      // Aborting a Node.js handshake can emit an error before a late socket has any listeners.
      if (typeof socket.on === 'function') {
        socket.on('error', () => {})
      }
      if (typeof socket.terminate === 'function') {
        socket.terminate()
      } else {
        socket.close()
      }
    } catch {
      // Continue recovery if the transport throws while closing.
    }
  }

  /*
    Called when the underlying WebSocket could not be created.
  */
  #handleConnectFailure() {
    this.ws = null
    this.#stopConnectionManagers()
    this.#scheduleNextConnect()
  }

  #handleSocketOpen() {
    this.#connectTimeoutManager?.stop()
    this.#pingManager?.start()
    this.#timeoutManager?.start()

    if (this.#reconnectManager) {
      const retryNumber = this.#reconnectManager.retryNumber()
      const lastConnectedMts = this.#reconnectManager.lastConnectedMts()
      this.#reconnectManager.reset()
      this.#reconnectManager.markConnected()
      if (retryNumber > 0) {
        this.emit('reconnected', retryNumber, lastConnectedMts)
      }
    }
  }

  /*
    Stops the ping, inactivity timeout and connect timeout managers.
  */
  #stopConnectionManagers() {
    this.#pingManager?.stop()
    this.#timeoutManager?.stop()
    this.#connectTimeoutManager?.stop()
  }

  /*
    Schedules a reconnect if the reconnect manager exists and was not stopped manually.
  */
  #scheduleNextConnect() {
    this.#reconnectManager?.scheduleNextConnect()
  }
}
