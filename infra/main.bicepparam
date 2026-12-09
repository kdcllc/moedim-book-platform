using 'main.bicep'

param name = readEnvironmentVariable('SWA_NAME')
param location = 'eastus2'
param sku = 'Free'
// No custom domain is committed. To add one, set it here before deploying (a CNAME must point at the site first).
param customDomain = ''
