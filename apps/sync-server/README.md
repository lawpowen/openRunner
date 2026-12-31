# openRunner Self-Hosted Sync Hub (`@openrunner/sync-server`)

A lightweight, zero-dependency Node.js + SQLite hub (`node:sqlite`, requires Node.js `>= 24`) that lets you self-host **openRunner** data sync, static web hosting, APK distribution, and an optional OpenAI-compatible / Gemini reverse proxy on your own server or homelab.

Self-hosting is completely free under **AGPL-3.0**.

---

## Quick Start (Docker Compose)

```bash
cd apps/sync-server
cp .env.example .env
# Set a strong OPENRUNNER_SYNC_TOKEN before exposing beyond localhost:
# node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
docker compose up -d --build
```

By default `docker-compose.yml` binds `127.0.0.1:18792` -> container port `8792` so you can place it behind a reverse proxy (Caddy, nginx, Traefik, Cloudflare Tunnel, or Tailscale).

---

## Volumes

| Host Path | Container Path | Purpose |
| :--- | :--- | :--- |
| `./data` | `/data` | SQLite sync database and snapshot history |
| `./downloads` | `/downloads` (read-only) | Optional hosted Android APK releases & checksums |
| `./public` | `/app/public` (read-only) | Optional exported openRunner Web app build |

---

## Configuration (`.env`)

See [`.env.example`](./.env.example) for the full template:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` / `PORT` | `0.0.0.0` / `8792` | Bind address and port inside the container |
| `OPENRUNNER_SYNC_TOKEN` | *(empty)* | Bearer token protecting `/api/sync/*` |
| `OPENRUNNER_LLM_UPSTREAM` | `http://host.docker.internal:11434` | Upstream OpenAI-compatible local LLM (Ollama, LM Studio, vLLM, etc.) |
| `OPENRUNNER_LLM_API_KEY` | *(empty)* | Optional Bearer token protecting `/v1/*` proxy routes |
| `OPENRUNNER_GEMINI_UPSTREAM` | `https://generativelanguage.googleapis.com` | Upstream Gemini API endpoint for `/gemini/*` |
| `OPENRUNNER_GEMINI_API_KEY` | *(empty)* | Server-side Gemini API key injected as `x-goog-api-key` |
| `OPENRUNNER_GEMINI_PUBLIC_PROXY` | `false` | Allow `/gemini/*` without `OPENRUNNER_SYNC_TOKEN` (private LAN/Tailnet only) |
| `MAX_SNAPSHOT_BYTES` | `33554432` | Maximum accepted JSON snapshot payload (32 MB) |

---

## Local Development & Tests

```bash
# Start directly without Docker (requires Node.js >= 24)
npm --workspace=@openrunner/sync-server run start

# Run server test suite
npm run test:sync
```
