# Offline Capabilities

## What Works Offline

Since the entire stack is self-hosted on the local machine:

- **POS order creation** — Fully offline (local SQLite, local Express)
- **Kitchen display** — Fully offline (local WebSocket)
- **Inventory management** — Fully offline
- **Reports & analytics** — Fully offline
- **Backup & restore** — Fully offline (local file copy)
- **Receipt printing** — Fully offline (browser `window.print()`)
- **Staff, tables, menu, recipes, expenses** — Fully offline

## What Requires Network

- **Google Fonts** — `fonts.googleapis.com` in index.html `<link>` (Poppins, Playfair Display). Will fall back to system fonts if blocked.
- **None else** — No CDN JS/CSS, no external APIs, no cloud services

## Network Architecture

```
Terminal (browser) ── LAN ──> Local Server (port 5000)
                        (same machine or local network)
```

All traffic stays on the local network. No data leaves the premises.

## Deployment Options

1. **Single machine**: Server and browser on same PC (localhost:5000)
2. **Local network**: Server on one PC, tablets/phones access via `http://<server-ip>:5000`
3. **No internet required** after initial page load (fonts cached by browser)

## Limitations

- SQLite file-based database: single writer at a time
- No automatic cloud sync
- Backups must be manually copied to external media for off-site protection
