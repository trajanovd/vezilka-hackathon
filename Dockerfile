FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && mkdir -p data && chown node:node data
USER node
EXPOSE 8080
CMD ["npx", "tsx", "src/server/index.ts"]
