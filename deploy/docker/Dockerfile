# Image of the panel for Docker/Portainer (docs/cli/docker.md). The binary is the linux build staged by CI/release at
# dist/docker/panel-<amd64|arm64>; runit, PostgreSQL and cloudflared are baked in, `panel init` finishes the setup.
# Debian 13 "trixie" is the current stable (PostgreSQL 17).
FROM debian:trixie-slim
ARG TARGETARCH

# No default PostgreSQL cluster: the panel's init creates its own under /data.
RUN mkdir -p /etc/postgresql-common/createcluster.d \
 && echo "create_main_cluster = false" >/etc/postgresql-common/createcluster.d/panel.conf \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl tini runit util-linux postgresql \
 && install -d -m 0755 /usr/share/keyrings \
 && curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg -o /usr/share/keyrings/cloudflare-main.gpg \
 && echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
      >/etc/apt/sources.list.d/cloudflared.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends cloudflared \
 && rm -rf /var/lib/apt/lists/* \
 # the CLI calls /usr/bin/<tool>; Debian keeps the server tools in a versioned folder
 && ln -s /usr/lib/postgresql/*/bin/initdb /usr/lib/postgresql/*/bin/postgres /usr/bin/ \
 && useradd -u 1000 -d /data panel \
 && install -d -o panel -m 700 /data \
 && install -d -o panel /var/run/postgresql \
 # the Termux-style cluster path, kept on the volume
 && mkdir -p /usr/var/lib && ln -s /data/panel/var/lib/postgresql /usr/var/lib/postgresql

COPY --chmod=755 dist/docker/panel-${TARGETARCH} /usr/local/bin/panel
COPY --chmod=755 deploy/docker/panel-entrypoint /usr/local/bin/panel-entrypoint

ENV HOME=/data PANEL_CONTAINER=1 PATH=/data/.local/bin:$PATH
USER panel
WORKDIR /data
VOLUME /data
EXPOSE 3200
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/panel-entrypoint"]
