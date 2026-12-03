# Dependency Audit

## Production Dependencies

| Package | Version | License | Purpose | Cost |
|---------|---------|---------|---------|------|
| express | ^5.3.0 | MIT | HTTP API framework | Free |
| better-sqlite3 | ^13.0.3 | MIT | SQLite synchronous driver | Free |
| cors | ^2.8.6 | MIT | CORS middleware | Free |
| ws | ^8.22.0 | MIT | WebSocket server | Free |
| sharp | ^0.35.5 | Apache-2.0 | Image processing (optional) | Free |

## Transitive Dependencies (notable)

- `encodeurl`, `ee-first`, `unpipe`, `ms`, `bytes`, `mime-types`, `mime-db`, `wrappy`, `call-bind-*`, `dunder-proto`, `vary` — all MIT/ISC, used by express/body-parser/cors/ws

## No Paid Dependencies

All packages are MIT, ISC, or Apache-2.0 licensed. No commercial licenses required.

## Dependency Analysis

- **express v5**: Breaking change — `app.get('*')` catch-all is invalid; uses `app.use()` for catch-all instead
- **better-sqlite3**: Synchronous API; `.run()` does NOT accept objects — parameters must be passed individually (not as an object). All object/array values must be `JSON.stringify()`'d before storage.
- **ws**: WebSocket server attached to same HTTP server as Express via `{ server, path: '/ws' }`
- **sharp**: Present in package.json but not imported in server.js — available for future image processing

## Vulnerability Check

Run `npm audit` to check for known vulnerabilities. All dependencies are recent versions as of package-lock.json.
