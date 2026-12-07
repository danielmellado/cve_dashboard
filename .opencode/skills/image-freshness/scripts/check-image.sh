#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <repository> <ticket-version> [ticket-digest]" >&2
  echo "example: $0 cluster-observability-operator/alertmanager-rhel9 1.5.0 sha256:f2a4..." >&2
  exit 2
fi

REPO="$1"
TICKET_VERSION="$2"
TICKET_DIGEST="${3:-}"

for tool in skopeo jq; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "ERROR: $tool is required" >&2
    exit 1
  }
done

AUTH_ARGS=()
if [[ -n "${REGISTRY_AUTH_FILE:-}" ]]; then
  AUTH_ARGS=(--authfile "$REGISTRY_AUTH_FILE")
fi

IMAGE="docker://registry.redhat.io/${REPO}"

echo "repository:     ${REPO}"
echo "ticket version: ${TICKET_VERSION}"

TAGS_JSON=$(skopeo list-tags "${AUTH_ARGS[@]}" "$IMAGE")
LATEST_TAG=$(jq -r '.Tags[]' <<<"$TAGS_JSON" \
  | grep -Ev -- '-source$' \
  | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9]+)?$' \
  | sort -V \
  | tail -1)

if [[ -z "$LATEST_TAG" ]]; then
  echo "ERROR: no semver tags found for ${REPO}" >&2
  exit 1
fi

echo "latest tag:     ${LATEST_TAG}"
LATEST_VERSION=$(sed -E 's/^v?([0-9]+\.[0-9]+\.[0-9]+).*/\1/' <<<"$LATEST_TAG")
echo "latest version: ${LATEST_VERSION}"

LATEST_DIGEST=$(skopeo inspect "${AUTH_ARGS[@]}" --no-tags "${IMAGE}:${LATEST_TAG}" | jq -r '.Digest')
echo "latest digest:  ${LATEST_DIGEST}"

if [[ -n "$TICKET_DIGEST" ]]; then
  TICKET_DIGEST_ACTUAL=$(skopeo inspect "${AUTH_ARGS[@]}" --no-tags "${IMAGE}@${TICKET_DIGEST}" | jq -r '.Digest')
  echo "ticket digest:  ${TICKET_DIGEST_ACTUAL}"
  if [[ "$TICKET_DIGEST_ACTUAL" == "$LATEST_DIGEST" ]]; then
    echo "status:         current"
  elif [[ "$TICKET_VERSION" == "$LATEST_VERSION" ]]; then
    echo "status:         new build available"
  elif [[ "$(printf '%s\n%s\n' "$TICKET_VERSION" "$LATEST_VERSION" | sort -V | tail -1)" == "$LATEST_VERSION" ]]; then
    echo "status:         outdated (${TICKET_VERSION} -> ${LATEST_VERSION})"
  else
    echo "status:         ticket version is newer than the latest tag"
  fi
else
  echo "ticket digest:  (not provided)"
fi
