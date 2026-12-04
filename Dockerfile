FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/package.json
RUN npm ci
COPY tsconfig.json ./
COPY server/ server/
COPY web/ web/
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0
COPY package.json package-lock.json ./
COPY web/package.json web/package.json
RUN npm ci --omit=dev
COPY --from=build /app/dist/ dist/
COPY --from=build /app/web/dist/ web/dist/
COPY server/assets/quizmaster.png server/assets/quizmaster.png
USER node
EXPOSE 8787
CMD ["node", "dist/server/index.js"]
