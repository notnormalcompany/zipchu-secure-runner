# 집츄 보안 실행기. The image digest of this build is what the KMS key trusts.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
ENV NODE_ENV=production PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
COPY --from=caddy:2.10.2 /usr/bin/caddy /usr/bin/caddy
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npx playwright-core install chromium
COPY chromium-shim ./node_modules/@sparticuz/chromium
COPY host.mjs Caddyfile ./
COPY build ./build
RUN for i in $(seq 1 16); do useradd --uid $((20000+i)) --no-create-home --shell /usr/sbin/nologin zs$i; done
# Generated code is public. Session data lives separately in private tmpfs.
RUN chmod 755 /app/build && chmod -R a+rX /app/build/programs && \
    runuser -u zs1 -- sh -ec 'for f in /app/build/programs/*.mjs /app/build/programs/*/*.ts; do test -r "$f"; node --experimental-strip-types --check "$f"; done'
LABEL "tee.launch_policy.allow_env_override"="RUNNER_TOKEN_SHA256,RUNNER_DOMAIN,RUNNER_MAX_SESSIONS"
LABEL "tee.launch_policy.allow_mount_destinations"="/work:/tmp"
LABEL "tee.launch_policy.log_redirect"="always"
LABEL "tee.launch_policy.monitoring_memory_allow"="always"
EXPOSE 80 443
CMD ["node","--experimental-strip-types","/app/host.mjs"]
