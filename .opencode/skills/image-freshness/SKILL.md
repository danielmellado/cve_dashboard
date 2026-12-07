---
name: Image Freshness Check
description: Check GovCloud Jira CVE tickets for outdated container images, FedRAMP SLA dates, and fixable CVE rates using skopeo or the Red Hat Container Catalog API.
---

# Image Freshness Check

Use this skill when asked to inspect GovCloud image tickets (for example
`COO-1234`), verify whether the image in the ticket is still current, or debug
the app's GovCloud intelligence.

The deployed app computes this automatically in its Node BFF. This skill is the
repeatable manual/agent workflow and the reference for that implementation.

## 1. Identify a GovCloud ticket

The ticket is GovCloud when either is true:

- a label matches `govcloud` (for example `ROSA-GovCloud`)
- the summary matches `[GovCloud]` (case-insensitive)

## 2. Parse the ticket description

The Jira description is ADF. Extract these fields from its text:

- `Image: registry.redhat.io/<repo>@sha256:<digest>`
- `Release version: <version>`
- `Scan Date: <YYYY-MM-DD>`
- `Total: <N> CVEs` and `Fixable: <N>/<N>`

Compute:

- **FedRAMP SLA** = scan date + 30 days
- **Fixable rate** = `fixable / total * 100`

Ignore the encoded `SLA Date` custom field; the description's scan date is the
reliable source.

## 3. Find the latest image

Do **not** use `:latest`; many Red Hat repositories do not have that tag.

### skopeo (preferred when registry auth is available)

```bash
REPO="cluster-observability-operator/alertmanager-rhel9"
DIGEST="sha256:f2a4ef928cda6c1927040b22bd26d4d4b42456d459760e4aaa5de187b6a280c8"

# Optional: export REGISTRY_AUTH_FILE=$HOME/.config/containers/auth.json
skopeo inspect --no-tags "docker://registry.redhat.io/${REPO}@${DIGEST}"
skopeo list-tags "docker://registry.redhat.io/${REPO}"
```

Filter tags to release tags:

- keep `1.5.5`, `1.5.5-1`, `v1.5.5`, `v1.5.5-1`
- drop `-source` tags
- drop commit-hash and other non-semver tags
- choose the highest semver, then the highest build suffix

Inspect the selected latest tag:

```bash
skopeo inspect --no-tags "docker://registry.redhat.io/${REPO}:${LATEST_TAG}"
```

### Red Hat Container Catalog (no registry auth)

Use this as a fallback or a fast public check:

```bash
curl -s "https://catalog.redhat.com/api/containers/v1/images?filter=repositories.repository==${REPO}&page_size=100" \
  | jq -r '.data[] | .repositories[] | select(.manifest_list_digest != null) | .tags[].name' \
  | grep -Ev -- '-source$' \
  | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9]+)?$' \
  | sort -V | tail -1
```

The catalog response also contains `repositories[].manifest_list_digest` and
`creation_date`, which lets you map the ticket digest to a version and compare
it with the latest image.

## 4. Classify

Compare the ticket with the latest image:

| Condition | Status |
| --- | --- |
| ticket digest == latest digest | **current** |
| ticket version < latest version | **outdated** |
| same version, different digest | **new build available** |
| missing repo/digest/auth/catalog data | **unknown** |

Example:

```text
COO-1234
ticket 1.5.0  digest sha256:f2a4…
latest 1.5.5  tag v1.5.5-1  digest sha256:4757…
→ Newer image available: 1.5.0 → 1.5.5
```

## 5. Compare ticket CVEs with the latest image advisories

The Red Hat catalog exposes per-image vulnerability advisories:

```bash
IMAGE_ID="<latest-image-id>"
curl -s \
  "https://catalog.redhat.com/api/containers/v1/images/id/${IMAGE_ID}/vulnerabilities?page_size=100" \
  | jq -r '.data[] | [.cve_id, .severity, .advisory_id] | @tsv' \
  | sort -u
```

Use the `_id` of the **amd64** image for the latest digest/tag.

Compare the ticket CVE IDs from the description with the latest image CVE IDs:

- ticket CVEs not in the latest list → no longer listed
- ticket CVEs still in the latest list → remaining
- latest CVEs not in the ticket → new CVEs in the latest image

For COO-1234 (ticket 1.5.0 → latest 1.5.5):

```text
latest image advisories: 31 unique CVEs
ticket CVEs no longer listed: 42/54
ticket Critical/Important remaining: 1/12
new CVEs in latest: 19
→ Upgrade fixes 11/12 Crit+Imp
```

Important caveat: the catalog vulnerability endpoint lists advisories, not a
full scanner report. It may omit “no fix available” CVEs. Use ACS/roxctl,
Trivy, or Clair if an exact latest-image fixable/total scan is required.

## 6. Report

Include:

- ticket key and image
- ticket release and latest version/tag
- status (`current`, `outdated`, `new build available`, `unknown`)
- FedRAMP SLA date and days remaining/overdue
- ticket scan fixable rate (`fixable/total`, percentage, scan date)
- latest image comparison (`Upgrade fixes X/Y Crit+Imp`, fixed/remaining/new CVEs)
- source (`skopeo` or `catalog`) and check time
- error detail when the check could not complete

## Scripts

`scripts/check-image.sh <repo> <ticket-version> [ticket-digest]` prints the
ticket digest, latest semver tag/digest, and the comparison inputs. It uses
skopeo and `jq`, with `REGISTRY_AUTH_FILE` honored when set.

## Rules

- Only inspect `registry.redhat.io` images from Jira ticket data.
- Validate repository and digest formats; never shell-interpolate untrusted values.
- Never report `outdated` when the registry/catalog data is missing.
- Cache results; registry/catalog calls are slow and rate-limited.
- The app's `server/imageFreshness.ts` is the source of truth for production.
