# The server with the engine and the interface inside. The projects live in /projects.
FROM node:22-trixie-slim AS engine
RUN apt-get update && apt-get install -y --no-install-recommends g++ make cmake nlohmann-json3-dev
COPY engine /app/engine
RUN cmake -S /app/engine -B /app/build && cmake --build /app/build -j --target offscreen

FROM node:22-trixie-slim AS ui
COPY engine /app/engine
COPY server/src /app/server/src
COPY ui /app/ui
WORKDIR /app/ui
RUN npm ci && npx vite build

FROM node:22-trixie-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/public public
COPY server/src src
COPY engine/README.md /app/engine/README.md
COPY --from=engine /app/build/offscreen /app/build/offscreen
COPY --from=ui /app/ui/dist /app/ui/dist
RUN mkdir /projects && chown node /projects
USER node
ENV OFFSCREEN_DATA=/projects OFFSCREEN_HOST=0.0.0.0
VOLUME /projects
EXPOSE 4300
CMD ["node", "src/main.ts"]
