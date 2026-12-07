#!/usr/bin/env python3
"""Patch the upstream image-cve-check CLI at image build time.

The Red Hat Security Data API occasionally answers with a JSON string instead
of an object (for example CVE-2026-95619). The upstream lookup then crashes on
detail.get(...). Treat non-object responses as "no detail" so the scan can
continue; the affected version check keeps its conservative default.
"""

from pathlib import Path

PATH = Path("/usr/local/bin/image_cve_check.py")

REPLACEMENTS = [
    (
        "def fetch_cve_detail(cve_id):\n"
        "    try:\n"
        '        resp = requests.get(f"{RH_CVE_DETAIL_API}/{cve_id}.json", timeout=30)\n'
        "        if not resp.ok:\n"
        "            return None\n"
        "        return resp.json()\n"
        "    except requests.RequestException:\n"
        "        return None\n",
        "def fetch_cve_detail(cve_id):\n"
        "    try:\n"
        '        resp = requests.get(f"{RH_CVE_DETAIL_API}/{cve_id}.json", timeout=30)\n'
        "        if not resp.ok:\n"
        "            return None\n"
        "        data = resp.json()\n"
        "        if not isinstance(data, dict):\n"
        '            print(f"Warning: CVE API returned a non-object for {cve_id}", file=sys.stderr)\n'
        "            return None\n"
        "        return data\n"
        "    except (requests.RequestException, ValueError):\n"
        "        return None\n",
    ),
    (
        "def is_cve_affecting_version(detail, source_name, source_evr, rhel_version):\n"
        "    if not detail:\n"
        "        return True\n",
        "def is_cve_affecting_version(detail, source_name, source_evr, rhel_version):\n"
        "    if not detail or not isinstance(detail, dict):\n"
        "        return True\n",
    ),
]


def main() -> None:
    text = PATH.read_text()
    for old, new in REPLACEMENTS:
        if old not in text:
            raise SystemExit(f"patch target not found in {PATH}:\n{old}")
        text = text.replace(old, new, 1)
    PATH.write_text(text)


if __name__ == "__main__":
    main()
