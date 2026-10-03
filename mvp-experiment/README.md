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

For Netlify or Vercel, set the project root to `mvp-experiment`, the build command
to `node scripts/build.mjs`, and the publish/output directory to `dist`.

## Data status

- `LIVE`: a previously approved live SEC connector record retained in local
  verification evidence.
- `DEMO DATA`: authenticated or validated local fixture-derived examples.
- Every BLS and BEA item is explicitly `DEMO DATA`.
