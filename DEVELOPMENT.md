# Development

See the [README](README.md) for the public API and usage, and [Advanced usage](ADVANCED_USAGE.md) for detailed connection behaviour.

## Requirements

* Node.js 22.13.0 or later.
* npm.

The Node.js library uses native ESM, the Node.js test runner and a committed `package-lock.json`. Its sole runtime dependency is `ws`. There is no compilation or build step.

## Setup and tests

From the repository root:

```sh
npm ci
npm test
npm run test:package
```

* `npm ci` installs the locked dependencies without changing the lockfile.
* `npm test` runs the unit and integration test suite. Tests use simulated Node.js transports and real local `ws` client/server connections.
* `npm run test:package` inspects the npm distribution, installs its tarball in a temporary project and verifies the ESM and CommonJS exports.

Integration tests use local servers; no external WebSocket endpoint or API credentials are required. Dependency installation and package verification may require npm registry access.

## Project structure

```text
src/
  index.js                 Public exports
  ForeverWebSocket.js      Connection lifecycle and public API
  factories/               Reconnect, ping and timeout managers
  utils/                   Small helpers
test/                      Unit and integration tests
  helpers/                 Shared test utilities
  scenarios/               Isolated regression scenarios
.github/workflows/ci.yml   GitHub Actions workflow
```

## Continuous integration

The [CI workflow](.github/workflows/ci.yml) runs the source and package tests on Ubuntu, using Node.js 22.13.0, 22.x, 24.x and 26.x. It runs on pushes and pull requests targeting `master` and can be dispatched manually.

## Publishing

Run all local checks before publishing, and inspect the package contents:

```sh
npm pack --dry-run
```

Only the runtime source and npm's standard package metadata and documentation files are distributed. `npm publish` runs the source tests through `prepublishOnly`; run `npm run test:package` separately beforehand. No build artifacts or development-specific loaders are required.
