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



# Check Copilot monthly quota pacing (resets 1st of month at 00:00 UTC / last day 6:00 PM CST)
pace used="":
    #!/usr/bin/env bun
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();

    // Cycle starts on the 1st at 00:00 UTC (last day of prior month at 6:00 PM CST)
    const start = new Date(Date.UTC(y, m, 1, 0, 0, 0));
    const end = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0));

    const totalMs = end.getTime() - start.getTime();
    const elapsedMs = now.getTime() - start.getTime();
    const elapsedPct = (elapsedMs / totalMs) * 100;

    const totalDays = totalMs / 86_400_000;
    const elapsedDays = elapsedMs / 86_400_000;
    const remainingDays = (end.getTime() - now.getTime()) / 86_400_000;

    const resetLocal = end.toLocaleString("en-US", {
      timeZone: "America/Chicago",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });

    console.log(`Cycle elapsed:  ${elapsedPct.toFixed(1)}% (${elapsedDays.toFixed(1)} / ${totalDays} days)`);
    console.log(`Next reset:     ${resetLocal} (${remainingDays.toFixed(1)} days left)`);

    const usedArg = "{{used}}".trim();
    if (usedArg !== "") {
      const usedPct = Number(usedArg);
      if (Number.isNaN(usedPct)) {
        console.error(`Invalid percentage: "${usedArg}"`);
        process.exit(1);
      }
      const delta = usedPct - elapsedPct;
      const verdict =
        delta > 5
          ? `Ahead of pace by +${delta.toFixed(1)}% — ease up a bit`
          : delta < -5
            ? `Under pace by ${delta.toFixed(1)}% — plenty of headroom today`
            : `On pace (${delta >= 0 ? "+" : ""}${delta.toFixed(1)}%)`;

      console.log(`Quota used:     ${usedPct.toFixed(1)}% -> ${verdict}`);
    }