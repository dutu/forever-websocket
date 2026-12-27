import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { isObject } from './utils/isObject.js'
import { createReconnectFactory } from './factories/reconnect.js'
import { createPingFactory } from './factories/ping.js'
import { createTimeoutFactory } from './factories/timeout.js'
import { createConnectTimeoutFactory } from './factories/connectTimeout.js'

const eventHandlerNames = ['onopen', 'onmessage', 'onerror', 'onclose']
const webSocketStyle = Symbol('WebSocket-style listener')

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
  #propertyValues = {}
  #connectionListeners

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
   * @param {number} [options.connectTimeout] - The timeout in milliseconds for establishing the connection. If the connection is not open within this period a `connectTimeout` event is emitted, the pending connection is closed and a reconnect is attempted (if reconnection is enabled). When omitted, no connect timeout is applied. The underlying `ws` `handshakeTimeout` option is also passed through to the WebSocket.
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

  on(eventName, listener) {
    return this.#registerListener(eventName, listener, false)
  }

  addListener(eventName, listener) {
    return this.on(eventName, listener)
  }

  once(eventName, listener) {
    return this.#registerListener(eventName, listener, true)
  }

  addEventListener(eventName, listener, options) {
    return this.#registerListener(eventName, listener, options?.once, true)
  }

  off(eventName, listener) {
    if (listener === undefined) return this.removeAllListeners(eventName)

    const callback = this.rawListeners(eventName).findLast((entry) =>
      entry === listener || entry.listener === listener)
    if (callback) this.#removeListener(eventName, callback)
    return this
  }

  removeListener(eventName, listener) {
    return this.off(eventName, listener)
  }

  removeEventListener(eventName, listener) {
    const callback = this.rawListeners(eventName).find((entry) =>
      entry[webSocketStyle] && entry.listener === listener)
    if (callback) this.#removeListener(eventName, callback)
    return this
  }

  removeAllListeners(eventName) {
    const names = eventName === undefined ? this.eventNames() : [eventName]
    for (const name of names) {
      if (eventName === undefined && name === 'removeListener') continue
      for (const callback of this.rawListeners(name).reverse()) {
        this.#removeListener(name, callback)
      }
    }
    if (eventName === undefined) this.removeAllListeners('removeListener')
    return this
  }

  emit(eventName, ...args) {
    // Connection failures must still recover when applications have no error listener.
    if (eventName === 'error' && this.listenerCount(eventName) === 0) return false
    return super.emit(eventName, ...args)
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
    this.#attachSocketListeners(socket)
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
   */
  terminate() {
    this.#cancelPendingConnect()
    this.#stopConnectionManagers()
    this.#reconnectManager?.stop()
    this.ws?.terminate()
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

  #registerListener(eventName, listener, once, webSocket = false) {
    if (typeof listener !== 'function') throw new TypeError('The listener must be a function')
    if (webSocket && this.rawListeners(eventName).some((entry) =>
      entry[webSocketStyle] && entry.listener === listener)) return this

    // Use the same registration on the client and socket so a one-shot listener
    // is consumed by whichever emits first, while keeping the emitter as `this`.
    const client = this
    function callback(...args) {
      if (this !== client && this !== client.ws) return
      if (once) {
        if (!client.rawListeners(eventName).includes(callback)) return
        client.#removeListener(eventName, callback)
      }
      listener.apply(this, args)
    }

    callback.listener = listener
    callback[webSocketStyle] = webSocket
    super.on(eventName, callback)
    if (this.ws) this.#attachListener(this.ws, eventName, callback)
    return this
  }

  #attachListener(socket, eventName, callback) {
    if (!(webSocketStyle in callback)) return
    // The native emitter reports registration changes on the client itself.
    if (eventName === 'newListener' || eventName === 'removeListener') return
    if (callback[webSocketStyle]) {
      socket.addEventListener(eventName, callback)
    } else {
      socket.on(eventName, callback)
    }
  }

  #detachListener(socket, eventName, callback) {
    if (!(webSocketStyle in callback)) return
    if (callback[webSocketStyle]) {
      socket.removeEventListener(eventName, callback)
    } else {
      socket.removeListener(eventName, callback)
    }
  }

  #removeListener(eventName, callback) {
    if (this.ws) this.#detachListener(this.ws, eventName, callback)
    super.removeListener(eventName, callback)
  }

  #isWebSocketOpen() {
    return this.ws?.readyState === WebSocket.OPEN
  }

  #attachSocketListeners(socket) {
    let opened = socket.readyState === WebSocket.OPEN
    const resetInactivity = () => {
      if (this.ws === socket) this.#timeoutManager?.reset()
    }
    const listeners = {
      open: () => {
        opened = true
        if (this.ws === socket) this.#handleSocketOpen()
      },
      message: resetInactivity,
      ping: resetInactivity,
      pong: resetInactivity,
      error: () => {
        // ws emits handshake errors before close. A throwing application listener
        // can interrupt that sequence, so recover if the socket remains closing.
        if (opened || socket.readyState !== WebSocket.CLOSING) return
        queueMicrotask(() => {
          if (this.ws === socket && socket.readyState === WebSocket.CLOSING) {
            this.#stopConnectionManagers()
            this.#scheduleNextConnect()
          }
        })
      },
      close: () => {
        if (this.ws !== socket) return

        this.#stopConnectionManagers()
        // Let application close handlers finish before releasing the transport.
        queueMicrotask(() => {
          if (this.ws === socket) this.#releaseSocket(socket)
        })
        this.#scheduleNextConnect()
      },
    }
    this.#connectionListeners = listeners
    for (const [name, listener] of Object.entries(listeners)) socket.on(name, listener)
    for (const name of this.eventNames()) {
      for (const callback of this.rawListeners(name)) this.#attachListener(socket, name, callback)
    }
  }

  #releaseSocket(socket) {
    const listeners = this.#connectionListeners
    this.ws = null
    this.#connectionListeners = undefined
    for (const name of this.eventNames()) {
      for (const callback of this.rawListeners(name)) this.#detachListener(socket, name, callback)
    }
    for (const name of eventHandlerNames) {
      const handler = this.#propertyValues[name]
      if (typeof handler === 'function' && socket[name] === handler) socket[name] = null
    }
    for (const [name, listener] of Object.entries(listeners)) {
      socket.removeListener(name, listener)
    }
  }

  #cleanupWebSocket() {
    const socket = this.ws
    if (!socket) return

    this.#releaseSocket(socket)
    this.#abortSocket(socket)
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
    const defaults = {
      bufferedAmount: 0,
      extensions: '',
      isPaused: false,
      protocol: '',
      url: this.#address,
      CONNECTING: WebSocket.CONNECTING,
      OPEN: WebSocket.OPEN,
      CLOSING: WebSocket.CLOSING,
      CLOSED: WebSocket.CLOSED,
    }
    for (const [name, value] of Object.entries(defaults)) {
      Object.defineProperty(this, name, {
        get: () => this.ws ? this.ws[name] : value,
      })
    }
    for (const name of ['ping', 'pong', 'pause', 'resume']) {
      this[name] = (...args) => this.ws[name](...args)
    }
    for (const name of ['binaryType', ...eventHandlerNames]) {
      const defaultValue = name === 'binaryType' ? 'blob' : null
      Object.defineProperty(this, name, {
        get: () => this.ws ? this.ws[name] : (this.#propertyValues[name] ?? defaultValue),
        set: (value) => {
          if (name !== 'binaryType' && typeof value !== 'function') value = null
          if (this.ws) this.ws[name] = value
          this.#propertyValues[name] = this.ws ? this.ws[name] : value
        },
      })
    }
  }

  #applyPropertyValues() {
    for (const [name, value] of Object.entries(this.#propertyValues)) {
      this.ws[name] = value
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
          if (sendAsPingFrame) {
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
        try {
          if (socket.readyState === WebSocket.OPEN) socket.terminate()
        } finally {
          // A terminated transport can still be closing when the retry starts.
          if (this.ws === socket) this.#scheduleNextConnect()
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
        this.#cleanupWebSocket()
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
    if (socket.readyState === WebSocket.CLOSED) return

    // Detached sockets can still emit a handshake error before closing.
    const ignoreError = () => {}
    const removeErrorHandler = () => socket.removeListener('error', ignoreError)
    socket.on('error', ignoreError)
    socket.once('close', removeErrorHandler)
    try {
      socket.terminate()
    } catch {
      // Teardown of a discarded socket must not interrupt the next attempt.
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
