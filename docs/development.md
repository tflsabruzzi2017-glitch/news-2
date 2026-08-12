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
