import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as esm from 'forever-websocket'
import metadata from 'forever-websocket/package.json' with { type: 'json' }

const require = createRequire(import.meta.url)

test('import and require expose the same public API and class', () => {
  const commonjs = require('forever-websocket')

  assert.deepEqual(Object.keys(esm), ['ForeverWebSocket'])
  assert.deepEqual(Object.keys(commonjs), Object.keys(esm))
  assert.strictEqual(commonjs.ForeverWebSocket, esm.ForeverWebSocket)

  const ws = new commonjs.ForeverWebSocket('ws://x', { automaticOpen: false, reconnect: null })

  assert(ws instanceof esm.ForeverWebSocket)
  assert.equal(ws.url, 'ws://x')
  assert.equal(ws.binaryType, 'nodebuffer')
  assert.doesNotThrow(() => ws.updateOptions({ timeout: 100 }))
  assert.doesNotThrow(() => ws.updateOptions({ timeout: null }))
})

test('import and require expose the package metadata', () => {
  assert.equal(metadata.name, 'forever-websocket')
  assert.deepEqual(require('forever-websocket/package.json'), metadata)
})
