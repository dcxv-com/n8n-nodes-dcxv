# n8n-nodes-dcxv

n8n community node package for the DCXV GraphQL API (api-my): action node `DCXV`, polling trigger `DCXV Trigger`, credential `DCXV API`. npm `n8n-nodes-dcxv`, MIT, zero runtime deps (n8n-workflow is a peer). Nested repo (own git, no remote yet; planned `github.com/dcxv-com/n8n-nodes-dcxv`). `README.md` is the user doc (shipped to npm); n8n's own guidance for agents is in `AGENTS.md` + `.agents/` (from the scaffold).

## Layout

- `credentials/DcxvApi.credentials.ts`: `apiKey` (password) + `baseUrl` (default `https://dcxv.com`; `api.dcxv.com` does not resolve publicly, the cli uses `dcxv.com` too). `Authorization: Bearer <key>`. Test = POST `/api/graphql` `userMy { id email }` (its baseURL expression applies the node's https-only rule: empty = default, anything else goes to an `.invalid` host, the key never leaves over http); a bad key answers 200 `{data:{userMy:null}}`, so the rules fail on `data.userMy === null` or `data === null` (n8n compares with lodash `get` + `===`).
- `nodes/Dcxv/GenericFunctions.ts`: every GraphQL operation (copied from `cli/src/queries.js`, minus the credential fields) and the pure helpers: `dcxvRequest` (errors[] -> NodeApiError, a scope refusal gets a hint, empty 200 = error, https only, no redirects followed), `buildOrderInput` (ram / hdd are Strings in `inpProdOrder`, the rest Ints; idem 8-64 `[A-Za-z0-9_-]`), `powerInput`, `ptrInput` / `checkPtrResult`, `checkSetResult` (null = refused), `serverStatus`, `diffServers` / `isReady`, `stripSecrets`, `osOptions` (no EOL), `clusterOptions` (calcPrice JSON string, sellable cloud rows).
- `nodes/Dcxv/Dcxv.node.ts`: resource / operation UI + `execute`. `nodes/DcxvTrigger/DcxvTrigger.node.ts`: `poll` with `getWorkflowStaticData('node')`. `icons/` light / dark (from dcxv-www `static/favicon.svg`).

## Behaviour

- Server: getAll (`productMy`), get (`productId`), order (`productOS` -> `productCalcPrice` -> `productOrder` with that price; `idem` default `defaultIdem` = execution + node id + `$runIndex` + item, so Retry On Fail gets the first order back while a second Order node, a loop or another tool call gets its own; a key repeated by two items of one run is refused: api-my keys idem on client + key only, 10 min in memory + `server.idem` when that column exists), delete (`productRem` must be `true`), power (`productSet cmd` START / STOP / RESET / SHUTDOWN; success only with `ret` STARTED / STOPPED / RESTARTED / SHUTTED: a BMC timeout or a Proxmox refusal answers no ret and no err), reinstall (`productSet cmd REINSTALL oid k8s NONE`, which also drops a k8s install; anything but `ret OK` = not a cloud server, nothing happened = error), setPtr (`productSet ip ptr`; IPv4 confirmed from the `ips` read back since api-my silently ignores an address not on the server or an empty PTR; IPv6 needs `ret OK`). Account: getBalance (`userMy`, balance = `rest`).
- Secrets: no default query selects `pass`, `ipmi`, `k8sKubeconfig`; `stripSecrets` drops them again; only get + Include Credentials asks for them (null for a key without `write`, api-my `lib/api-scopes.js` redact). Mutation answers are not redacted by api-my, which is why order / productSet select none.
- Scopes (api-my `lib/api-scopes.js`): reads `read`; power / reinstall / PTR / delete `write`; order `write + billing` (+ `read` for the OS list and price check). Refusal text `API key scope: <scope> required`.
- Trigger: status = blocked > pending (no `installed`) > inactive (no `active`) > active. State `statuses` {id: status}; the first poll only records; an empty list (also as the first baseline) is believed at the second empty poll in a row (`emptyOnce`: api-my `db.find` returns undefined on a SQL error and `productMy` answers []); a gone server is reported `deleted` once and kept as a tombstone, so an id that comes back is not "new" (no false Ready); a failed read throws before the state is written; manual mode returns a sample and does not save. Ready = active from pending / unseen. Balance: `below` flag, fires once per drop, first poll fires if already below.
- `usableAsTool: true`: an AI agent can call order / delete; README tells to give agent keys only the scopes they need.

## Commands

`npm ci`; `npm run build` (n8n-node build -> `dist/`); `npm run lint` (n8n-node lint, strict: `eslint.config.mjs` must stay the default, so the Bun tests are `.js`: the TS lint rules forbid `bun:test` / `node:*` imports); `bun test test` (99 tests; `test/schema-sync.test.js` validates every operation and the built variables against `../api-my/SDL` with api-my's `graphql`, skipped without it). Scan: `npx @n8n/scan-community-package <dir>` reads `npm pack --json`, which npm 12 changed to an object: run it with npm 11 on PATH.

## Release

`files`: `dist` minus `tsconfig.tsbuildinfo`. `.github/workflows/publish.yml`: on GitHub Release published -> job `test` (contents: read; skipped for a pre-release: tag == version, lint, build, test), then job `publish` (the only one with `id-token: write`: `npm ci --ignore-scripts`, build, npm 11.21.3, `npm publish --provenance --access public` with `RELEASE_MODE=true`, the `prepublishOnly` n8n-node prerelease guard). Every action is pinned to a commit SHA (tag in a comment), in `ci.yml` too; a bump = `git ls-remote` the new tag. OIDC Trusted Publishing, no NPM_TOKEN. Not set up yet: public repo, npm trusted publisher (workflow `publish.yml`), first release, n8n Creator Portal submission. Bump: `package.json` version + `CHANGELOG.md`.

## Open

- Server status in the trigger comes from the list fields only (no live `productMon` up / down).
- Server Ready also fires for a restore copy (`productBackupClone`) or a dedicated box handed over already installed: they appear active.
- Order has no price cap: an expression or an AI agent can order a big VM; the key's scopes are the only limit.
- Order covers cloud servers only (dedicated build-to-order is not orderable via API).
