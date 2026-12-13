#!/usr/bin/env bash
# Create (or update) the Azure Static Web App from infra/main.bicep, then store its
# deployment token as the GitHub secret the hanukkah-v* copy of the workflow uses (docs/hanukkah-site.md).
#
# Usage: SWA_NAME=<your-static-web-app-name> infra/deploy.sh <resource-group> [location]
# Needs: az (logged in: `az login`), gh (logged in) when SET_SECRET=1 (default).
set -euo pipefail

RG="${1:?usage: SWA_NAME=<name> infra/deploy.sh <resource-group> [location]}"
: "${SWA_NAME:?set SWA_NAME to the Static Web App name}"
export SWA_NAME
LOCATION="${2:-eastus2}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SET_SECRET="${SET_SECRET:-1}"

az group create --name "$RG" --location "$LOCATION" --output none

out=$(az deployment group create \
  --resource-group "$RG" \
  --name "swa-$(date +%Y%m%d%H%M%S)" \
  --template-file "$HERE/main.bicep" \
  --parameters "$HERE/main.bicepparam" \
  --query properties.outputs --output json)

name=$(echo "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"]["value"])')
url=$(echo "$out" | python3 -c 'import json,sys; print(json.load(sys.stdin)["url"]["value"])')
echo "Static Web App: $name -> $url"

if [ "$SET_SECRET" = "1" ]; then
  token=$(az staticwebapp secrets list --name "$name" --resource-group "$RG" \
    --query properties.apiKey --output tsv)
  printf '%s' "$token" | gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN
  echo "GitHub secret AZURE_STATIC_WEB_APPS_API_TOKEN set. The Hanukkah site is frozen; see docs/hanukkah-site.md to publish a fix."
fi
