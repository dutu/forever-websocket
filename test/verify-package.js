import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Use the same Node.js and npm executables that launched npm run test:package.
const npm = process.env.npm_execpath
const consumer = mkdtempSync(join(tmpdir(), 'forever-websocket-'))

try {
  execFileSync(process.execPath, [npm, 'pack', '--dry-run'], { stdio: 'inherit' })
  const [{ filename }] = JSON.parse(execFileSync(process.execPath, [
    npm, 'pack', '--json', '--pack-destination', consumer,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))

  writeFileSync(join(consumer, 'package.json'), '{"private":true}')
  execFileSync(process.execPath, [
    npm, 'install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
    join(consumer, filename),
  ], { cwd: consumer, stdio: 'inherit' })

  copyFileSync(new URL('./exports.test.js', import.meta.url), join(consumer, 'exports.test.mjs'))
  execFileSync(process.execPath, ['--test', 'exports.test.mjs'], {
    cwd: consumer,
    env: { ...process.env, NODE_PATH: '' },
    stdio: 'inherit',
  })
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
