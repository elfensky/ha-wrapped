# The digest fixes the content. The tag is for people and for Dependabot.
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS base

FROM base AS build
WORKDIR /build
COPY package.json package-lock.json tsconfig.json ./
# esbuild brings its program as a package, so it works without its install script.
RUN npm ci --ignore-scripts
COPY scripts/build.mjs scripts/
COPY src src
COPY web web
# The copied files keep their rights, and a clone can forbid other users to read them.
RUN npm run build && chmod -R a+rX dist

FROM base
WORKDIR /app
COPY --from=build /build/dist ./
# A new volume takes the owner of this folder.
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
# Inside the container only. compose.yaml decides who can reach the port.
ENV HOST=0.0.0.0
EXPOSE 8080
# Behind ingress only Supervisor may connect, so there a 403 shows that the service answers.
HEALTHCHECK --start-period=10s --start-interval=1s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 8080)).then((r) => process.exit(r.ok || r.status === 403 ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.mjs"]
