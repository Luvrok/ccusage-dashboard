FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOST=0.0.0.0 \
    PORT=11436 \
    ALLOWED_HOSTS=localhost,127.0.0.1 \
    CCUSAGE_BIN=/usr/local/bin/ccusage \
    CCUSAGE_TELEMETRY_DISABLED=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 tini ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g ccusage@20.1.3 \
    && npm cache clean --force \
    && useradd --create-home --home-dir /home/dashboard --shell /usr/sbin/nologin dashboard \
    && mkdir -p /home/dashboard/.cache/ccusage \
    && chown -R dashboard:dashboard /home/dashboard

ENV HOME=/home/dashboard

WORKDIR /app
COPY --chown=dashboard:dashboard server.py index.html style.css app.js theme.js favicon.svg ./

USER dashboard
EXPOSE 11436
VOLUME ["/home/dashboard/.cache/ccusage"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:11436/healthz', timeout=2)" || exit 1

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["python3", "server.py", "--app-dir", "/app", "--ccusage", "/usr/local/bin/ccusage"]
