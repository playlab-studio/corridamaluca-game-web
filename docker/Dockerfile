# syntax=docker/dockerfile:1.7
# Corrida Maluca: imagem do servidor (estáticos + salas online).
#
# O contexto de build é a RAIZ do repositório:
#   docker build -f docker/Dockerfile -t corrida-maluca .
#   docker build -f docker/Dockerfile --target test -t corrida-maluca:test .   (roda o npm run ci)
# Ou pelo compose: docker compose -f docker/compose.yaml up --build
#
# Estágios:
#   base    -> node + package.json/lock
#   deps    -> só as dependências de produção (hoje só o ws)
#   test    -> tudo + devDeps; CMD roda o mesmo "npm run ci" do GitHub Actions
#   runtime -> imagem final, mínima, sem npm cache, rodando como usuário sem privilégio

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS deps
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

FROM base AS test
RUN --mount=type=cache,target=/root/.npm npm ci
COPY . .
CMD ["npm", "run", "ci"]

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production PORT=8000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# Lista explícita = mesma whitelist do FILES no server.js. Arquivo novo do cliente entra nos dois.
# Os arquivos ficam com dono root: o processo (usuário node) só consegue ler.
COPY package.json server.js net.js game.js track.js tracks.js karts.js three.min.js index.html ./
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8000/healthz || exit 1
CMD ["node", "server.js"]
