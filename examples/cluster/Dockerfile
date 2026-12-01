# One image for every process of the cluster demo: a node, or the dispatcher with
# `node examples/cluster/dispatcher.ts`. Built from the repository root by
# docker-compose.cluster.yml, so it runs this checkout's dist/, as test:cluster does, not a
# version from npm.

# The build: every dev dependency, then the package.
FROM node:24-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build
# Troupe is the package's peer, and pg the example's driver. Installed alone, at the lockfile's
# versions, so the image gets none of the other dev dependencies.
RUN mkdir /deps && cd /deps && npm init -y >/dev/null \
  && npm install --no-audit --no-fund \
    "@kylewillett/troupe@$(node -p "require('/src/node_modules/@kylewillett/troupe/package.json').version")" \
    "pg@$(node -p "require('/src/node_modules/pg/package.json').version")"

# What runs: the package as npm would ship it, and the example, which imports it by name.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /src/package.json ./
COPY --from=build /src/dist ./dist
COPY --from=build /deps/node_modules ./node_modules
COPY examples/cluster ./examples/cluster
COPY examples/incident-triage/incident ./examples/incident-triage/incident
USER node
CMD ["node", "examples/cluster/node.ts"]
