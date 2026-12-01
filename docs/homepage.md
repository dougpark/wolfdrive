Find files matching `*compose*`

Read 
Completed with input: {
  "path": "/mnt/world/Production/Projects/wolfdrive/src/router/index.ts"
}

Read 
Completed with input: {
  "path": "/mnt/world/Production/Projects/wolfdrive/docker-compose.yml"
}

### 1. Moving WolfDrive to Port 80
Yes—it's just a one-line change in `docker-compose.yml`:

```yaml
ports:
  - "80:3000"
  # Optional: keep 3050 mapped temporarily so existing Amperfy/Cloudflare/bookmark URLs don't break
  - "3050:3000"
```

Then recreate the container with `docker compose up -d`. Keeping `"3050:3000"` alongside `"80:3000"` during transition is handy if `cloudflared`, status reporter scripts, or Amperfy on your phone still point at `:3050`.

---

### 2. Using `/` as a Homelab Landing Page
Right now, `src/router/index.ts` has nothing on `/` except a redirect:

```ts
{ path: '/', redirect: '/files' }
```

So `/` is completely open to become a **Homelab Homepage / Launchpad** (`HomeView.vue`):
- It can show clean Gemini-Modern cards linking to all your services (`Open WebUI :3000`, `Gopher :3030`, `Kavita :8200`, `Kiwix :8100`, `OpenSpeedTest :3020`, `Bun Monitor :90`, plus WolfDrive shortcuts like **Files**, **Playlists**, **Homelab Status**, and **Settings**).
- Building each link dynamically with `window.location.hostname` (e.g. `http://${host}:8200`) means the links automatically work whether you visit over local LAN or Tailscale.
- We can even make the service list editable (or stored in `app_settings`) so you can add/remove/reorder links from the UI without rebuilding Docker.

Let me know if you'd like me to update `docker-compose.yml` and build the `/` homepage view!

# Access Points
- aistation.local
- aistation.alpines-elver.ts.net
- home.d11cloud.com

# Initial Links
- Open WebUI :3000, Web Interface for OpenAI Models
- Gopher :3030, Lumin Gopher Dashboard
- Gopher Sheduler :3030/dashboard, Lumin Gopher Scheduler
- Kavita :8200, Digital Library Manager
- Kiwix :8100, Offline Wikipedia Reader
- OpenSpeedTest :3020, Local Speed Test
- Bun Monitor :90, System and LLM Monitor
- Glances :61208, System Monitoring Dashboard
- WolfDrive Dashboard :3050/dashboard/?token=0123456789ab, WolfDrive Schedules
- syncthing :8384, File Synchronization Service
