# templaitor hosted service (templaitor serve): users, organizations, editor per org and send API.
# PDFs are rendered with WeasyPrint (PDF/UA-1) inside a sandbox, or with a11y-pdf, which also validates them
# against PDF/UA-1 (no Java or Docker needed).
# It ships the templates of this repository: TEMPLAITOR_PROJECT=/app serves only them (project mode).

# ── build: editor bundle ──
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
# .templaitor/versions.json (version history of the templates) when `templaitor versions export` ran before
RUN npm run build && mkdir -p .templaitor

# ── a11y-pdf: PDF/UA-1 renderer and validator, a static binary from its GitHub release ──
FROM debian:bookworm-slim AS a11y-pdf
ARG A11Y_PDF_VERSION=0.3.0
# SHA-256 of the release archives (pinned: a replaced release asset fails the build)
ARG A11Y_PDF_SHA256_AMD64=c47ba08085c2a16fae45c407fd4bb0290641b503107a302729f54a2e129b495d
ARG A11Y_PDF_SHA256_ARM64=2796458d8b0196223af94489d154b5ee59ef526fec8837d8597e22f94c44e263
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && case "${TARGETARCH:-amd64}" in \
      amd64) target=x86_64-unknown-linux-musl; sha="$A11Y_PDF_SHA256_AMD64" ;; \
      arm64) target=aarch64-unknown-linux-musl; sha="$A11Y_PDF_SHA256_ARM64" ;; \
      *) echo "a11y-pdf: no release binary for $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && name="a11y-pdf-${A11Y_PDF_VERSION}-${target}" \
 && curl -fsSL -o /tmp/a11y-pdf.tar.gz "https://github.com/jgermade/a11y-pdf/releases/download/v${A11Y_PDF_VERSION}/${name}.tar.gz" \
 && echo "${sha}  /tmp/a11y-pdf.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/a11y-pdf.tar.gz -C /tmp \
 && install -m 0755 "/tmp/${name}/a11y-pdf" /usr/local/bin/a11y-pdf \
 && /usr/local/bin/a11y-pdf --version

# ── runtime ──
FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/jgermade/templaitor" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.description="templaitor hosted service: MJML template editor, send API and accessible PDFs"
ENV NODE_ENV=production \
    TEMPLAITOR_DATA_DIR=/data \
    TEMPLAITOR_PYTHON=/opt/weasyprint/bin/python \
    TEMPLAITOR_WEASYPRINT=/opt/weasyprint/bin/weasyprint \
    PORT=3000
RUN apt-get update \
 && apt-get install -y --no-install-recommends git python3 python3-venv libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz-subset0 fonts-dejavu-core fonts-liberation \
 && python3 -m venv /opt/weasyprint && /opt/weasyprint/bin/pip install --no-cache-dir 'weasyprint>=62' \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --from=a11y-pdf /usr/local/bin/a11y-pdf /usr/local/bin/a11y-pdf
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY LICENSE ./
COPY bin ./bin
COPY src ./src
COPY assets ./assets
COPY examples/demo ./examples/demo
# the templates of this repository (project mode: TEMPLAITOR_PROJECT=/app) and their version history
COPY templaitor.config.yml ./
COPY templates ./templates
COPY --from=build /app/.templaitor ./.templaitor
COPY --from=build /app/dist/editor ./dist/editor
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "bin/templaitor.js", "serve"]
