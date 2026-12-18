FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# Servidor Node (server.js; solo depende de pg): sirve dist/ con las mismas reglas de caché que tenía nginx y /api/unidades,
# que lee HubSpot con la variable de entorno HUBSPOT_TOKEN (se configura en Coolify, no va en el repositorio)
# Observaciones de revisión (revision-api.js): Postgres de DATABASE_URL y clave del primer gestor en REVISION_ADMIN
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=80
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY server.js revision-api.js xlsx.js ./
EXPOSE 80
CMD ["node", "server.js"]
