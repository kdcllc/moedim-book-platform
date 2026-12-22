# Family-book API: Azure Functions host (Node 22) with the book pipeline, sharp and Playwright Chromium.
# Build from the repository root:  docker build -f api/Dockerfile -t famb-api:check .
#
# In-image layout (same relative layout as the repo, so "../../scripts/..." from api/dist/ resolves):
#   /home/site/repo/api/            built Functions app (host.json, dist/, node_modules)
#   /home/site/repo/scripts/        pipeline, PDF and validation scripts
#   /home/site/repo/prompts, public/book, public/images, public/coloring, art/...
#   AzureWebJobsScriptRoot=/home/site/repo/api

FROM mcr.microsoft.com/azure-functions/node:4-node22

# The image runs as the non-root user "app", which cannot bind port 80 (the base image's default), so the
# Functions host listens on 8080; the Container App's ingress targets 8080 (resources/container-apps/main.tf).
# WEBSITE_HOSTNAME is set by App Service but not by Container Apps; without it the Durable Functions client binding
# throws "Webhooks are not configured" on every HTTP call (500). The API never uses the webhook URLs, so the
# container's own address is enough.
ENV ASPNETCORE_URLS=http://+:8080 \
    WEBSITE_HOSTNAME=localhost:8080 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    AzureWebJobsScriptRoot=/home/site/repo/api \
    AzureFunctionsJobHost__Logging__Console__IsEnabled=true \
    FUNCTIONS_WORKER_RUNTIME=node

WORKDIR /home/site/repo

# Root dependencies first (cached): ALL of them, since sharp, @playwright/test and @fontsource/literata are
# devDependencies that the pipeline and the PDF import at run time.
COPY package.json package-lock.json ./
RUN npm ci \
 && npx playwright install --with-deps chromium \
 && chmod -R a+rX /ms-playwright \
 && rm -rf /var/lib/apt/lists/*

# API dependencies.
COPY api/package.json api/package-lock.json api/
RUN npm --prefix api ci

# Sources. The wizard types are a TypeScript project reference of the API build.
COPY src/create/api-types.ts src/create/api-types.ts
COPY api/tsconfig.json api/tsconfig.wizard-types.json api/host.json api/
COPY api/src api/src
RUN npm --prefix api run build \
 && npm --prefix api prune --omit=dev

# Pipeline, PDF and validation scripts (and what they import), prompts and the foundation book.
COPY scripts/family scripts/family
COPY scripts/pdf scripts/pdf
COPY scripts/create-api/server.mjs scripts/create-api/server.mjs
COPY scripts/book-utils.mjs scripts/book-paths.mjs scripts/art-copies.mjs scripts/validate-book.mjs scripts/
COPY prompts prompts
COPY public/book public/book
COPY public/images public/images
COPY public/coloring public/coloring
COPY art/images art/images
COPY art/coloring art/coloring
COPY art/reader-copies.json art/reader-copies.json
# Other catalog books (a book's files live in public/books/<id> and art/books/<id>). Neither folder exists until a
# second book is added, and COPY fails on a missing source, so they are copied from the build context in one RUN
# that falls back to empty folders (BuildKit bind mount; nothing is added to the image from the mount itself).
RUN --mount=type=bind,source=public,target=/ctx/public \
    --mount=type=bind,source=art,target=/ctx/art \
    mkdir -p public/books art/books \
 && if [ -d /ctx/public/books ]; then cp -R /ctx/public/books/. public/books/; fi \
 && if [ -d /ctx/art/books ]; then cp -R /ctx/art/books/. art/books/; fi

# Run as the non-root user the base image provides; the host and the pipeline write only to temp folders.
RUN chown -R app:app /home/site /home/app 2>/dev/null || true
USER app
