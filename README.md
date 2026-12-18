# GBrain Atlas

A loopback browser workspace for exploring and maintaining GBrain memory. Chart daily page Activity, browse Ring View and Galaxy, inspect source-qualified pages, rank hubs, review candidates in Project Links, search by words, meaning or literal phrase, and recover soft-deleted pages. Authoring, extraction review and maintenance depend on the configured transport and GBrain grants.

## Start

```sh
npm ci
npm run build
npm start
```

Open `http://127.0.0.1:4318/`. Live use requires a configured GBrain installation. For a disposable demo after building, run `node server/atlas-http.test.mjs --serve-authoring-fixture` and open its printed URL. The two startup paths use separate data.

- [User guide and fixture walkthroughs](.sdd/docs/user-guide.md)
- [Implemented behavior and limitations](.sdd/docs/functional-requirements.md)
- [Architecture](.sdd/docs/architecture.md) and [implementation and tests](.sdd/docs/developer-guide.md)
- [Configuration](.sdd/docs/configuration-guide.md) and [startup and maintenance runbook](.sdd/docs/deployment-guide.md)
- [HTTP and WebSocket reference](.sdd/docs/api-reference.md) and [source evidence](.sdd/docs/evidence.md)
