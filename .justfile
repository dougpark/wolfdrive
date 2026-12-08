# Default recipe to list all available commands
default:
	@just --list

# Run both Hono backend (port 3005) and Vite dev server (port 5173) concurrently
dev:
	bun run --parallel start dev

# Run Hono backend server only
backend:
	bun run start

# Run Vite frontend dev server only
frontend:
	bun run dev

# Build and deploy the production Docker container in the background
prod-up:
	docker compose up --build -d
	date

# View live production container logs
prod-logs:
	docker compose logs -f

# Stop the production container
prod-down:
	docker compose down

# Check container status
prod-status:
	docker compose ps

# cover-gen album art image generatorservice commands
# Useful service commands anytime:
# systemctl --user status wolfdrive-cover-gen
# journalctl --user -u wolfdrive-cover-gen -f
# systemctl --user restart wolfdrive-cover-gen

# Start voice service
voice-start:
	./services/voice-transcribe/.venv/bin/python ./services/voice-transcribe/server.py
	