# CVE Automation

A PatternFly 6 console that renders a Jira dashboard natively —
inside the app, not in an iframe — plus a JQL workbench for CVE triage queries.

```
┌────────────────────────────┐        ┌──────────────────────────┐        ┌────────────────────┐
│ Browser (React + PF 6)     │  /api  │ Node BFF (Express)       │ REST   │ your-org.atlassian  │
│ cards, stats, issue tables │ ─────► │ holds JIRA_API_TOKEN     │ ─────► │ Jira dashboard      │
└────────────────────────────┘        └──────────────────────────┘        └────────────────────┘
```

The token lives only in the server process. It is never bundled, returned by the
API, or written to browser storage.

## Why not embed the real dashboard?

Atlassian Cloud serves Jira with `X-Frame-Options` and CSP `frame-ancestors`
headers, so an `<iframe>` pointing at the dashboard renders blank for every
user. This app instead reads the dashboard's base filter and matching issues
through the Jira REST API v3 and re-renders that data with PatternFly components.
The masthead keeps an **Open in Jira** link for the original UI.

The app does not render Jira's gadget cards. It uses the base Jira filter behind
the configured dashboard (`filter = <id>`) and renders the matching issues, stats, and
due-date views directly.

The dashboard exposes a multi-select **Projects** dropdown (configured via
`DASHBOARD_PROJECTS`), a multi-select **Components** dropdown grouped by
project, and an **OpenShift version** selector. Projects are applied to the JQL;
component options update when the project selection changes. Versions are parsed
from ticket summaries (`[openshift-4.23]`, `openshift5/...`, `OpenShift 4.20`);
issues with no detectable version stay visible but simply do not show a version
label.

### GovCloud image intelligence

Tickets with the `ROSA-GovCloud` label or `[GovCloud]` in the summary show:

- **Newer image available** — ticket release vs the latest semver image
- **Upgrade fixes X/Y Crit+Imp** — comparison of the ticket's CVEs with the
  latest image's Red Hat catalog advisories
- **FedRAMP SLA** countdown — scan date + 30 days
- **Ticket scan: N/M fixable** — the scanner snapshot from the ticket, including
  its scan date

The ticket scan rate describes the **pinned image on the scan date**, not the
latest image. The latest-image comparison uses the public Red Hat Container
Catalog API first and falls back to `skopeo` when registry auth is available.
The catalog advisory feed is not a full scanner; no-fix CVEs may not be listed.
If a check cannot be completed the app reports “Image version unknown” rather
than a false outdated result.

The optional agent workflow lives in `.opencode/skills/image-freshness/` and can
be run manually with `@image-freshness` when using OpenCode. The deployed app does
not require an AI at runtime.

### Deep scan (optional)

GovCloud issue rows also have a **Deep scan** button. It runs
[`image-cve-check`](https://github.com/os-observability/konflux-opentelemetry/tree/main/tools/image-cve-check)
as an on-demand diff between the ticket image digest and the latest image:

```bash
image-cve-check diff --old-image <ticket> --new-image <latest> --scan rpmdb,golang
```

The BFF queues the scan, caches the result for 24 hours, and exposes a
**Ticket CVEs** view plus an **All findings** view. The ticket view checks every
CVE from the ticket description against the old and latest image scans:

- **Fixed** — in the ticket image, not in the latest image
- **Remaining** — still present in the latest image
- **Not found** — neither image scan listed it (scanner/data difference)

For each image, the BFF also resolves the base image from the image build history
(for example `registry.access.redhat.com/ubi9/ubi-minimal:9.8`) and reads that
base image's RPM database. Remaining CVEs whose packages all come from the base
image are marked **Base image** and counted separately from **Actionable** ones.
Those are normally fixed by rebuilding on a newer base image rather than in the
component itself. The exact base image and build chain are shown in the Details
modal.

The raw diff is still available as `fixed`, `new`, and `unchanged` package/CVE
findings. The scan is strictly on demand and can take several minutes for large
images.

The scan runner is a sidecar, not part of the Node BFF:

```bash
podman build -t cve-scan-runner ./scanner
podman secret create registry-auth "$HOME/.config/containers/auth.json"
podman run -d --name cve-scan-runner \
  --restart=unless-stopped \
  -p 8790:8790 \
  --secret registry-auth \
  -e REGISTRY_AUTH_FILE=/run/secrets/registry-auth \
  cve-scan-runner
```

Do not use `--rm`; the BFF needs the runner available. For rootless Podman,
also enable the user restart service and linger (see `scanner/README.md`).

## Launcher

`./cve-dashboard` starts and manages everything: the scan runner container and
the Node app. It creates the `registry-auth` Podman secret from your auth file
if needed, builds the sidecar image if it is missing, waits for health checks,
and keeps logs/PIDs under `.run/`.

```bash
./cve-dashboard start           # scan runner + dev server (5173)
./cve-dashboard start prod      # build + serve on 8787
./cve-dashboard start --open    # open the UI
./cve-dashboard status
./cve-dashboard logs app -f
./cve-dashboard logs scanner -f
./cve-dashboard doctor
./cve-dashboard stop            # app + sidecar
./cve-dashboard stop app        # only the app
```

Prerequisites: `npm install`, `.env.local`, `jira_token`, and
`podman login registry.redhat.io`.

## Quick start

```bash
npm install

# Local, non-secret settings
cp .env.example .env.local

# Put your Jira API token in ./jira_token (single line, no quotes)
# It is git-ignored and never copied into the container image.
chmod 600 jira_token

# Add your Red Hat e-mail to .env.local (required for Atlassian Cloud API tokens)
# JIRA_EMAIL=you@redhat.com

npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api` to the BFF on port `8787`.

Production-style run:

```bash
npm run build
npm start          # http://localhost:8787, serves dist/ + /api
```

## Credentials and auth modes

| `JIRA_AUTH_MODE` | Behaviour |
| --- | --- |
| `auto` (default) | Probes `/rest/api/3/myself` with Basic (if `JIRA_EMAIL` is set) then Bearer, and uses whichever works. |
| `basic` | Forces `Authorization: Basic base64(email:token)`. Requires `JIRA_EMAIL`. |
| `bearer` | Forces `Authorization: Bearer <token>` (Data Center PATs, OAuth access tokens). |

Token sources, in priority order:

1. `JIRA_API_TOKEN` — inline environment variable.
2. `JIRA_API_TOKEN_FILE` — path to a file (recommended; use a Podman secret in production).
3. `./jira_token` — picked up automatically if present in the working directory.

An Atlassian Cloud API token (`ATATT…`) is normally used with **Basic auth** and
your account e-mail. If `JIRA_EMAIL` is missing, the app will say so and the
Bearer probe will likely fail.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `JIRA_BASE_URL` | `https://your-org.atlassian.net` | Jira site |
| `JIRA_DASHBOARD_ID` | — | Dashboard rendered at startup |
| `JIRA_EMAIL` | — | Account e-mail for Basic auth |
| `JIRA_API_TOKEN` / `JIRA_API_TOKEN_FILE` | `./jira_token` | Credential |
| `JIRA_AUTH_MODE` | `auto` | `auto`, `basic`, or `bearer` |
| `DASHBOARD_JQL` | `order by updated DESC` | Fallback and workbench default; use `filter = <id>` to follow a saved filter |
| `DASHBOARD_PROJECTS` | — | Comma-separated projects applied to the JQL; empty = full base filter |
| `DASHBOARD_COMPONENTS` | — | Comma-separated initial component narrowing (e.g. `Monitoring`; `No component` matches empty) |
| `IMAGE_FRESHNESS_ENABLED` | `true` | Enable GovCloud image freshness checks |
| `IMAGE_FRESHNESS_TTL_SECONDS` | `21600` | Freshness cache TTL |
| `IMAGE_FRESHNESS_TIMEOUT_MS` | `20000` | Catalog/skopeo request timeout |
| `REGISTRY_AUTH_FILE` | — | Auth file for the skopeo fallback |
| `SKOPEO_BIN` | `skopeo` | skopeo executable |
| `DEEP_SCAN_ENABLED` | `true` | Show the Deep scan button |
| `SCAN_RUNNER_URL` | `http://127.0.0.1:8790` | Scan-runner sidecar URL |
| `DEEP_SCAN_SCANNERS` | `rpmdb,golang` | image-cve-check scanners |
| `DEEP_SCAN_TIMEOUT_MS` | `1800000` | Deep scan timeout |
| `DEEP_SCAN_CONCURRENCY` | `1` | Concurrent scans |
| `DEEP_SCAN_CACHE_TTL_SECONDS` | `86400` | Deep scan cache TTL |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Listen address |
| `CACHE_TTL_SECONDS` | `60` | In-memory response cache |
| `REQUEST_TIMEOUT_MS` | `20000` | Upstream Jira timeout |
| `NODE_EXTRA_CA_CERTS` | — | Corporate proxy CA bundle (preferred) |
| `ALLOW_INSECURE_TLS` | `false` | Disables TLS verification (last resort) |

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/meta` | Non-secret runtime configuration for the UI |
| `GET /api/health` | Jira reachability + authenticated identity |
| `GET /api/dashboard/:id` | Normalized dashboard: info, issues, stats, filters, warnings |
| `GET /api/issues?jql=…&maxResults=…` | JQL search results + total count |
| `POST /api/deep-scan/:issueKey` | Queue an on-demand image diff for a GovCloud issue |
| `GET /api/deep-scan/:jobId` | Poll a deep-scan job and retrieve per-CVE findings |

`/api/dashboard/:id` only serves the configured `JIRA_DASHBOARD_ID`, so the BFF
is not an open Jira proxy. Add `?refresh=1` to bypass the cache.

## Container image (Podman)

```bash
podman build -t cve-automation .
```

The image excludes `jira_token` via `.dockerignore`; pass the credential at runtime.
Recommended (Podman secret):

```bash
podman secret create jira_token ./jira_token

podman run --rm -p 8787:8787 \
  --secret jira_token \
  -e JIRA_EMAIL=you@redhat.com \
  -e JIRA_API_TOKEN_FILE=/run/secrets/jira_token \
  cve-automation
```

Or bind-mount the file (SELinux relabel included):

```bash
podman run --rm -p 8787:8787 \
  -e JIRA_EMAIL=you@redhat.com \
  -e JIRA_API_TOKEN_FILE=/run/secrets/jira_token \
  -v "$PWD/jira_token:/run/secrets/jira_token:ro,Z" \
  cve-automation
```

Then open <http://localhost:8787>. The health check hits `/api/meta`.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `401 Jira rejected the credentials` | Wrong token, expired token, or missing `JIRA_EMAIL` for an `ATATT…` Cloud token. |
| `403 not allowed to see that Jira resource` | The account cannot view the dashboard or one of its filters. |
| `404 Dashboard not found` | Wrong `JIRA_DASHBOARD_ID`, or the dashboard is private to someone else. |
| `Could not reach Jira` | DNS/network/proxy problem. Set `NODE_EXTRA_CA_CERTS` for a corporate CA. |
| No issues match the filters | Clear one of Projects/Components/version, or run the query in the JQL workbench. |
| `EADDRINUSE` on 8787 | Another process owns the port; change `PORT`. |

## Security notes

- The frontend never receives the token; only normalized issue data crosses `/api`.
- `jira_token` is git-ignored, `chmod 600`, and excluded from the image build context.
- Use a scoped, read-only Jira API token and rotate it regularly.
- Terminate TLS in front of the container in production and restrict who can reach it.
- Prefer `NODE_EXTRA_CA_CERTS` over `ALLOW_INSECURE_TLS`.

## Developing inside the nono sandbox

This sandbox denies outbound access to `your-org.atlassian.net` and denies binding
local sockets (`listen EACCES`), so Jira calls and HTTP smoke tests must run
outside it. Add the host to your nono profile's network allow-list, or run
`npm run dev` / the container on the host directly.
