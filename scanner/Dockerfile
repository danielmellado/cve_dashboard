# syntax=docker/dockerfile:1
FROM ghcr.io/os-observability/konflux-opentelemetry/image-cve-check:latest

COPY scan_server.py /usr/local/bin/scan_server.py
COPY patch_upstream.py /tmp/patch_upstream.py
RUN python3 /tmp/patch_upstream.py && rm /tmp/patch_upstream.py

EXPOSE 8790
ENTRYPOINT ["python3", "/usr/local/bin/scan_server.py"]
