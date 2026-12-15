FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Servidor Node (server.js, sin dependencias): sirve dist/ con las mismas reglas de caché que tenía nginx y /api/unidades,
# que lee HubSpot con la variable de entorno HUBSPOT_TOKEN (se configura en Coolify, no va en el repositorio)
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=80
COPY --from=build /app/dist ./dist
COPY server.js package.json ./
EXPOSE 80
CMD ["node", "server.js"]
