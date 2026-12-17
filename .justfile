# Default recipe to list all available commands
default:
	@just --list


# *************************
# Dev server frontend and backend commands
# *************************

# Run both Hono backend (port 3005) and Vite dev server (port 5173) concurrently
dev:
	bun run --parallel start dev

# Run Hono backend server only
backend:
	bun run start

# Run Vite frontend dev server only
frontend:
	bun run dev

# *************************
# Production Docker server commands
# *************************

# Build and deploy the production Docker container in the background
deploy-prod:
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

# *************************
# Services (replaced by wolf-services to auto start as needed)
# *************************

# cover-gen album art image generatorservice commands
# Useful service commands anytime:
# systemctl --user status wolfdrive-cover-gen
# journalctl --user -u wolfdrive-cover-gen -f
# systemctl --user restart wolfdrive-cover-gen

# Start voice service
voice-start:
	./services/voice-transcribe/.venv/bin/python ./services/voice-transcribe/server.py

# *************************
# Family project and genealogy export settings
# *************************

family_project := "/home/dougpark/world/Production/Projects/family"
genealogy_export_out := "./data-prod/genealogy/family-archive.html"

# Export the self-contained genealogy HTML archive locally
export-genealogy:
	bun run src/scripts/exportGenealogy.ts --out {{genealogy_export_out}}

# Export genealogy archive, copy to partner family project, and deploy
deploy-genealogy: export-genealogy
	@test -d "{{family_project}}" || (echo "Partner project not found: {{family_project}}" >&2; exit 1)
	mkdir -p "{{family_project}}/data"
	cp "{{genealogy_export_out}}" "{{family_project}}/data/family-archive.html"
	just --justfile "{{family_project}}/justfile" --working-directory "{{family_project}}" deploy

# *************************
# Import playlist settings
# *************************

# import playlist options
# --dry-run: simulate the import without making changes
# --replace: replace existing playlists with the same name

# Import every .txt playlist in data-prod/playlist (optional flags: --dry-run, --replace)
import-playlist-folder *args:
	bun run playlist:import-apple data-prod/playlist/ {{args}}

# Import a single playlist file from data-prod/playlist/ (e.g. just import-playlist-single A_playlist.txt)
import-playlist-single file *args:
	bun run playlist:import-apple "data-prod/playlist/{{file}}" {{args}}