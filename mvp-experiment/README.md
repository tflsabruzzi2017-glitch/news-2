# US Market News — MVP-0

A disposable, dependency-free partner demo. It reads a single static JSON file
and renders one responsive editorial page. It does not call connector code,
create a backend, or modify the long-term ingestion platform.

## Run locally

```bash
python3 -m http.server 4173 -d mvp-experiment
```

Open `http://localhost:4173`.

## Verify and build

Use the repository's Node 24 runtime:

```bash
node mvp-experiment/tests/smoke.mjs
node mvp-experiment/scripts/build.mjs
```

The production-ready static output is written to `mvp-experiment/dist/`. Preview
it with:

```bash
python3 -m http.server 4173 -d mvp-experiment/dist
```

## Deploy

Build the static package from the repository root:

```bash
node mvp-experiment/scripts/build.mjs
```

The output is written to `mvp-experiment/dist/`. Upload the contents of that
directory to any static hosting provider.

## Data status

- `LIVE`: an item captured through a validated live ingestion path. It does not
  imply continuous production coverage in this MVP.
- `DEMO DATA`: authenticated or validated local fixture-derived examples.
- Every Federal Reserve, BLS and BEA item is explicitly `DEMO DATA`.
