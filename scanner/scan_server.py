#!/usr/bin/env python3
"""Small HTTP wrapper around the image-cve-check CLI.

The BFF calls POST /scan with:

  {
    "oldImage": "registry.redhat.io/...@sha256:...",
    "newImage": "registry.redhat.io/...:v1.5.5-1",
    "scan": ["rpmdb", "golang"],
    "arch": "x86_64"
  }

It runs:

  python3 /usr/local/bin/image_cve_check.py diff \
    --old-image ... --new-image ... --scan rpmdb,golang --output yaml

and returns the parsed YAML report as JSON.
"""

import json
import os
import re
import subprocess
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import yaml

CLI = "/usr/local/bin/image_cve_check.py"
PORT = int(os.environ.get("SCAN_PORT", "8790"))
TIMEOUT = int(os.environ.get("SCAN_TIMEOUT_SECONDS", "1800"))
CONCURRENCY = max(1, int(os.environ.get("SCAN_CONCURRENCY", "1")))
SEMAPHORE = threading.Semaphore(CONCURRENCY)

IMAGE_RE = re.compile(
    r"^registry\.redhat\.io/[a-z0-9][a-z0-9._/-]*"
    r"(?:@sha256:[a-f0-9]{64}|:[A-Za-z0-9][A-Za-z0-9._-]{0,127})$"
)
VALID_SCANNERS = {"rpmdb", "sbom-rpm", "golang", "pypi", "npm"}
VALID_ARCHES = {"x86_64", "aarch64", "ppc64le", "s390x"}


def log(message):
    print(f"[scan-runner] {message}", file=sys.stderr, flush=True)


def json_response(handler, status, payload):
    body = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


class Handler(BaseHTTPRequestHandler):
    server_version = "cve-scan-runner/1"

    def log_message(self, fmt, *args):
        log(fmt % args)

    def do_GET(self):
        if self.path == "/health":
            json_response(self, 200, {"ok": True})
            return
        json_response(self, 404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if self.path != "/scan":
            json_response(self, 404, {"ok": False, "error": "not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 64 * 1024:
                json_response(self, 400, {"ok": False, "error": "invalid body"})
                return
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as error:
            json_response(self, 400, {"ok": False, "error": f"invalid JSON: {error}"})
            return

        old_image = str(payload.get("oldImage", "")).strip()
        new_image = str(payload.get("newImage", "")).strip()
        if not IMAGE_RE.match(old_image):
            json_response(self, 400, {"ok": False, "error": "oldImage must be a registry.redhat.io image"})
            return
        if not IMAGE_RE.match(new_image):
            json_response(self, 400, {"ok": False, "error": "newImage must be a registry.redhat.io image"})
            return

        scanners = payload.get("scan") or ["rpmdb", "golang"]
        if isinstance(scanners, str):
            scanners = scanners.split(",")
        scanners = [str(item).strip() for item in scanners if str(item).strip()]
        if not scanners or any(item not in VALID_SCANNERS for item in scanners):
            json_response(self, 400, {"ok": False, "error": "unsupported scan set"})
            return

        arch = str(payload.get("arch") or "x86_64").strip()
        if arch not in VALID_ARCHES:
            json_response(self, 400, {"ok": False, "error": "unsupported architecture"})
            return

        if not SEMAPHORE.acquire(blocking=False):
            json_response(self, 429, {"ok": False, "error": "scan runner is busy"})
            return

        try:
            command = [
                sys.executable,
                CLI,
                "diff",
                "--old-image",
                old_image,
                "--new-image",
                new_image,
                "--scan",
                ",".join(scanners),
                "--output",
                "yaml",
                "--arch",
                arch,
            ]
            log(f"scan start old={old_image} new={new_image} scan={','.join(scanners)} arch={arch}")
            completed = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=TIMEOUT,
                cwd="/tmp",
                env=os.environ.copy(),
            )
            stderr = (completed.stderr or "")[-4000:]
            if completed.returncode != 0:
                log(f"scan failed rc={completed.returncode}: {stderr[-500:]}")
                json_response(
                    self,
                    502,
                    {
                        "ok": False,
                        "error": f"image-cve-check failed with exit code {completed.returncode}",
                        "stderr": stderr,
                    },
                )
                return
            try:
                report = yaml.safe_load(completed.stdout)
            except Exception as error:
                json_response(self, 502, {"ok": False, "error": f"invalid YAML: {error}", "stderr": stderr})
                return
            if not isinstance(report, dict):
                json_response(self, 502, {"ok": False, "error": "empty report", "stderr": stderr})
                return
            log("scan complete")
            json_response(self, 200, {"ok": True, "report": report, "stderr": stderr})
        except subprocess.TimeoutExpired:
            log("scan timed out")
            json_response(self, 504, {"ok": False, "error": f"scan timed out after {TIMEOUT}s"})
        except Exception as error:
            log(f"scan error: {error}")
            log(traceback.format_exc())
            json_response(self, 500, {"ok": False, "error": str(error)})
        finally:
            SEMAPHORE.release()


if __name__ == "__main__":
    log(f"listening on 0.0.0.0:{PORT} concurrency={CONCURRENCY} timeout={TIMEOUT}s")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
