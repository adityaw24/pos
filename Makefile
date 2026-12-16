.PHONY: help install dev dev-api dev-web build-web typecheck db-generate db-migrate db-seed db-studio storage-smoke ports stop

WEB_PORT ?= 3000
API_PORT ?= 3001
ENV_FILE := $(CURDIR)/.env.local

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

install: ## Install all workspace dependencies
	bun install

dev: ## Run API and web together (Ctrl+C stops both)
	@$(MAKE) --no-print-directory -j2 dev-api dev-web

dev-api: ## Run API only (port from apps/api/.env)
	bun run --filter api dev

dev-web: ## Run web only (Next.js on port 3000)
	bun run --filter web dev

build-web: ## Production build of the web app
	bun run --filter web build

typecheck: ## Type-check API (includes @pos/db via imports)
	cd apps/api && bunx tsc --noEmit

db-generate: ## Generate SQL migration from schema changes
	cd packages/db && bun --env-file=$(ENV_FILE) run generate

db-migrate: ## Apply pending migrations (direct Neon URL)
	cd packages/db && bun --env-file=$(ENV_FILE) run migrate

db-seed: ## Create demo outlet + owner (SEED_OWNER_* in apps/api/.env)
	cd apps/api && bun --env-file=$(ENV_FILE) --env-file=.env src/seed.ts

db-studio: ## Open Drizzle Studio
	cd packages/db && bun --env-file=$(ENV_FILE) run studio

storage-smoke: ## Upload, list and read back a test file in the Neon "uploads" bucket
	cd apps/api && bun --env-file=$(ENV_FILE) src/scripts/storage-smoke.ts

ports: ## Show processes listening on dev ports
	@lsof -nP -iTCP:$(WEB_PORT) -iTCP:$(API_PORT) -sTCP:LISTEN || echo "ports $(WEB_PORT) and $(API_PORT) are free"

stop: ## Stop whatever listens on dev ports (SIGTERM)
	@pids=$$(lsof -t -nP -iTCP:$(WEB_PORT) -iTCP:$(API_PORT) -sTCP:LISTEN); \
	if [ -z "$$pids" ]; then \
		echo "nothing listening on $(WEB_PORT)/$(API_PORT)"; \
	else \
		ps -o pid=,comm= -p $$(echo $$pids | tr ' ' ','); \
		kill $$pids && echo "stopped: $$(echo $$pids)"; \
	fi
