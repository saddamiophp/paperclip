# Paperclip development Docker stack (Windows 11)

This is a separate development stack. It does not replace or modify `docker-compose.factory.yml`.

## Why this stack does not need `--build`

The development service uses the official Node 24 image directly. Docker Compose Watch synchronizes source files from the checkout into the running container. The pnpm store and root dependency directory are kept in named Docker volumes. Normal source edits therefore do not rebuild an application image.

The Paperclip dev runner starts the server with its Vite development middleware, so UI edits use the normal Vite/HMR path. Backend and workspace source changes are handled by Paperclip's development runner/watch process.

## Start

Run from the repository root in PowerShell:

```powershell
docker compose -f docker/docker-compose.dev.yml up -d
docker compose -f docker/docker-compose.dev.yml watch
```

Keep the second command running in a terminal while developing. It performs the initial source sync and watches for subsequent changes.

Open http://localhost:3101. The dev stack uses port 3101 (override with `PAPERCLIP_DEV_PORT`) and the Compose project name `paperclip-dev`, so it can run alongside the factory stack on port 3100.

The development database is separate from the factory/production-like database and defaults to `D:\PaperclipData\dev-postgres`. It uses a local-only default password; optionally override it with `DEV_POSTGRES_PASSWORD` in your shell. The database is not published to the Windows host.

## Useful commands

```powershell
# See service status
docker compose -f docker/docker-compose.dev.yml ps

# Follow application logs
docker compose -f docker/docker-compose.dev.yml logs -f app

# Follow database logs
docker compose -f docker/docker-compose.dev.yml logs -f db

# Stop containers but keep database and dependency volumes
docker compose -f docker/docker-compose.dev.yml down
```

To remove the development database and cached dependencies as well (destructive):

```powershell
docker compose -f docker/docker-compose.dev.yml down -v
```

Do not use `down -v` unless you intentionally want to erase the development database and pnpm caches.

## When is a rebuild needed?

- Normal UI, server, shared-package or workflow code edits: no image rebuild; Compose Watch syncs the files.
- Dependency manifest or lockfile changes: Compose Watch syncs the files, but rerun `pnpm install --frozen-lockfile` inside the app container (or recreate the app container) to install the new dependency graph.
- Node base image changes: pull the new image with `docker compose -f docker/docker-compose.dev.yml pull app`.
- Dockerfile changes: this development stack does not use a project Dockerfile.

This stack requires Docker Compose with the `watch` subcommand (Compose v2.22.0 or newer).
