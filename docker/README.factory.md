# AI Software Factory — Docker setup (Windows 11)

This Compose stack builds the current checkout of `feature/ai-software-factory` using the repository's `production` Docker target. It runs the Paperclip server/UI and PostgreSQL 17. Factory workflow persistence code and its migration are included when the image is built from this branch.

## 1. Checkout the correct branch

Run in PowerShell from your local repository:

```powershell
git fetch origin
git switch feature/ai-software-factory
git pull --ff-only origin feature/ai-software-factory
```

## 2. Create the environment file

```powershell
Copy-Item docker/.env.factory.example docker/.env.factory
```

Generate a cryptographically secure secret in PowerShell with:

```powershell
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($bytes)
[BitConverter]::ToString($bytes).Replace('-', '').ToLower()
$rng.Dispose()
```

Run that expression three times and use a different value for `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, and `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET` in `docker/.env.factory`. Keep the values stable across restarts.

Add an `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` if you want to run LLM-backed agents. The UI can start without provider keys.

## 3. Check D: drive storage folders

Default persistent paths:

- `D:\PaperclipData\postgres` — PostgreSQL database
- `D:\PaperclipData\app` — Paperclip data, workspaces and uploaded files

Make sure D: exists. You can change both paths in `docker/.env.factory`. Keep the database and app directories separate.

## 4. Build and start

Run from the repository root:

```powershell
docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml up --build -d
```

The first build can take a while because the Dockerfile builds the monorepo and Runner assets.

## 5. Open and inspect

- Web UI: http://localhost:3100
- Logs: `docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml logs -f server`
- Services: `docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml ps`

Create/sign in to your Paperclip account. Open **Workflow Designer** from the sidebar. Create a workflow and save it; it should remain available after restarting the containers.

## 6. Stop and restart

```powershell
# Stop containers; keep all data
docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml down

# Start again
docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml up -d
```

To rebuild after pulling new branch commits:

```powershell
git pull --ff-only origin feature/ai-software-factory
docker compose --env-file docker/.env.factory -f docker/docker-compose.factory.yml up --build -d
```

## 7. Destructive reset (only if you intend to erase local data)

Stop the stack first. Then remove the two directories configured by `PAPERCLIP_DB_DATA_DIR` and `PAPERCLIP_APP_DATA_DIR`. This permanently deletes the local database, users, workflows and Paperclip data.

## Notes

- The server port is bound to `127.0.0.1`; it is not exposed to your LAN by default.
- PostgreSQL is reachable only inside the Compose network; its port is not published on Windows.
- The Compose file explicitly builds Dockerfile target `production`, not the optional cloud image target.
- Do not commit `docker/.env.factory`; only the example file belongs in Git.
- Factory workflow tables live in Paperclip's PostgreSQL database. No separate Factory database or Temporal service is added.
