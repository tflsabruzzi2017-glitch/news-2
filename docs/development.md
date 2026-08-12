# Development Environment

## Runtime

Stage A pins Node.js 24.14.0 in `.node-version` and pnpm 11.16.0 through
`packageManager`. The normal commands assume that a compatible `node`
executable is present on `PATH`.

In the Codex desktop workspace used for the initial implementation, Node is
bundled but is not exported globally. Prefix commands in that environment with:

```sh
PATH=/Users/juyouqing/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:$PATH
```

This prefix selects the workspace-provided Node 24 runtime. It is an environment
bootstrap instruction, not an application runtime dependency.

## Offline tests

Every ordinary Vitest project loads `test/helpers/no-network.ts`. The guard
blocks global `fetch`, Node HTTP/HTTPS clients, TLS connections, and raw TCP
sockets. Connector tests must inject an `HttpTransport` test double.

Live smoke tests are outside normal Vitest projects and normal CI. They are not
implemented in Stage A.

## SQLite runtime

The V1 SQLite infrastructure adapter uses Node 24's built-in `node:sqlite`
`DatabaseSync` behind the private `SqliteDatabase` interface. `node:sqlite`
types and implementation details must remain inside `packages/infrastructure`.

Node 24 currently reports `node:sqlite` as experimental and emits an
`ExperimentalWarning` when integration tests load it. That runtime stability
status is explicitly accepted for V1. The adapter boundary is retained so a
future stable SQLite implementation can replace it without changing canonical,
connector, or application-facing contracts.
