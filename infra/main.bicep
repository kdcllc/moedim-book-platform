// Azure Static Web App for the Maccabees book app.
// The site itself is published by .github/workflows (deployment token), not by this template.
// Deploy with infra/deploy.sh, or:
// The name has no committed default: infra/main.bicepparam reads it from the environment variable SWA_NAME.
//   SWA_NAME=<your-static-web-app-name> az deployment group create -g <your-resource-group> -f infra/main.bicep -p infra/main.bicepparam

@description('Static Web App name (becomes part of the default *.azurestaticapps.net host name).')
param name string

@description('Region for the Static Web App resource. Free plan regions: centralus, eastus2, eastasia, westeurope, westus2.')
@allowed([
  'centralus'
  'eastus2'
  'eastasia'
  'westeurope'
  'westus2'
])
param location string = 'eastus2'

@description('Free: 100 GB bandwidth/month, 250 MB storage per environment. Standard adds SLA and more custom domains.')
@allowed([
  'Free'
  'Standard'
])
param sku string = 'Free'

@description('Optional custom domain (add a CNAME to the default host name first). Leave empty for none.')
param customDomain string = ''

param tags object = {
  app: 'maccabees-book'
}

resource site 'Microsoft.Web/staticSites@2024-04-01' = {
  name: name
  location: location
  tags: tags
  sku: {
    name: sku
    tier: sku
  }
  properties: {
    // Pull requests get preview environments (the workflow closes them when the PR closes).
    stagingEnvironmentPolicy: 'Enabled'
    // public/staticwebapp.config.json is honoured on every deploy.
    allowConfigFileUpdates: true
    enterpriseGradeCdnStatus: 'Disabled'
  }
}

resource domain 'Microsoft.Web/staticSites/customDomains@2024-04-01' = if (!empty(customDomain)) {
  parent: site
  name: empty(customDomain) ? 'unused' : customDomain
  properties: {}
}

output name string = site.name
output defaultHostname string = site.properties.defaultHostname
output url string = 'https://${site.properties.defaultHostname}'
// The deployment token is a secret: read it with
//   az staticwebapp secrets list -n <name> -g <rg> --query properties.apiKey -o tsv
// (infra/deploy.sh does this and stores it as a GitHub secret).
