# FoodFlow

Multi-tenant POS and management platform for cafes and restaurants. First business: **Townside Cafe**, Bhatwan, Pathankot.

| Part | Path | URL |
|---|---|---|
| Backend API + WebSocket | `backend/` | `/api/*`, `/ws` |
| Web POS, owner admin, Super Admin console | `admin/` | `/admin/` |
| Customer app (PWA) | `app/` | `/app/` |
| QR digital menu | `index.html`, `menu.js`, `Menu/` | `/Menu/` |
| Landing page | `welcome/` | `/`, `/welcome` |

## Quick start
```bash
npm install
npm run admin        # http://localhost:5000
npm test             # all test suites (needs a local backend/cafe.db; never committed)
```
Node.js 20 or newer. Configuration: copy `.env.example` to `.env`.

## Documentation
- `CLAUDE.md` — rules and commands for AI coding sessions (PC or cloud)
- `docs/FOODFLOW_PROGRESS.md` — phases done and next
- `docs/FOODFLOW_FEATURE_INVENTORY.md` — feature list
- `docs/MASTER_PROJECT_GUIDE.md`, `docs/SYSTEM_ARCHITECTURE.md` — how it fits together
