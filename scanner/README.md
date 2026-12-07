# Deep scan runner

Small HTTP sidecar around the upstream
[`image-cve-check`](https://github.com/os-observability/konflux-opentelemetry/tree/main/tools/image-cve-check)
CLI.

It exists so the Node BFF can request an image diff without needing podman,
skopeo, rpm, cosign, or registry credentials inside the BFF container.

## Build

```bash
podman build -t cve-scan-runner ./scanner
```

## Run

The upstream tools read `REGISTRY_AUTH_FILE`. In rootless Podman, mounting your
host auth file directly can fail because the container root user is mapped to a
different UID. Use a Podman secret:

```bash
podman secret create registry-auth "$HOME/.config/containers/auth.json"
podman run -d --name cve-scan-runner \
  --restart=unless-stopped \
  -p 8790:8790 \
  --secret registry-auth \
  -e REGISTRY_AUTH_FILE=/run/secrets/registry-auth \
  cve-scan-runner
```

Do not use `--rm` here: the BFF expects the runner to stay available. With
rootless Podman, also enable the user restart service and linger so the
container comes back after a reboot:

```bash
systemctl --user enable --now podman-restart.service
loginctl enable-linger "$USER"
```

The BFF defaults to `SCAN_RUNNER_URL=http://127.0.0.1:8790`. If the runner is
down, a deep scan fails with `connect ECONNREFUSED 127.0.0.1:8790`; start the
container and retry.

## API

`GET /health`

`POST /scan`

```json
{
  "oldImage": "registry.redhat.io/cluster-observability-operator/alertmanager-rhel9@sha256:...",
  "newImage": "registry.redhat.io/cluster-observability-operator/alertmanager-rhel9:v1.5.5-1",
  "scan": ["rpmdb", "golang"],
  "arch": "x86_64"
}
```

Returns `{ "ok": true, "report": { ... }, "stderr": "..." }`.

The scan runs `image-cve-check diff --output yaml`; the report is the parsed
YAML diff (`fixed`, `new`, `unchanged` per scanner).

## Patches

`patch_upstream.py` runs at build time and guards the upstream CLI against
malformed Red Hat CVE API responses (a JSON string instead of an object).
Without it, a single bad CVE record aborts the whole scan. Rebuild the image
after editing the patch:

```bash
podman build -t cve-scan-runner ./scanner
```

## Limits

- `SCAN_TIMEOUT_SECONDS` (default `1800`)
- `SCAN_CONCURRENCY` (default `1`)
- `SCAN_PORT` (default `8790`)
- only `registry.redhat.io` images are accepted
- scanner set: `rpmdb`, `sbom-rpm`, `golang`, `pypi`, `npm`
