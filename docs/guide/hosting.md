## Host on Azure Static Web Apps (Free plan)

The Hanukkah site (hanukkah.moedim.dev) is frozen. Nothing on `main` publishes it. Read
[docs/hanukkah-site.md](../hanukkah-site.md) to publish a fix. A new copy of this project that wants
publish-on-push or pull request previews must add its own deploy job to its workflow.

Free plan: 100 GB of bandwidth a month, 250 MB of storage per environment. The site holds no book: the pictures
and `book.json` are in storage and come through the API.

The infrastructure is in [infra/main.bicep](../../infra/main.bicep) (parameters in `infra/main.bicepparam`:
name, region, `Free`/`Standard`, optional custom domain). One command creates the resource group and the
Static Web App and stores the deployment token as the GitHub secret that the tagged copy of the workflow needs:

```bash
az login
SWA_NAME=<your-swa-name> infra/deploy.sh <your-resource-group>   # the optional second argument sets the resource group's location (default eastus2)
```

Or by hand:

```bash
export SWA_NAME=<your-swa-name>
az group create --name <your-resource-group> --location eastus2
az deployment group create -g <your-resource-group> -f infra/main.bicep -p infra/main.bicepparam

TOKEN=$(az staticwebapp secrets list --name <your-swa-name> --resource-group <your-resource-group> \
  --query "properties.apiKey" -o tsv)
gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN --body "$TOKEN"
```

The family-book dev environment is separate: it is described in Terraform in `modules/` and `resources/`. The runbook
`resources/README.md` covers the one-time OIDC setup, the sign-in email setup and switching to the site's own sign-in; after that GitHub Actions runs the state storage bootstrap, all
stacks and `deploy-dev`. Pull requests run offline Terraform checks only. Apply and destroy run only behind the protected
`dev` environment. The dev site is live and shared with family and friends. The books need three more things, all
in Terraform: the blob container `books` (stack `storage`) and the Cosmos containers `books` and `catalog` (stack
`databases`). Apply them before `deploy-dev`, then import Hanukkah once with `npm run book:import -- --book hanukkah --publish` (steps in
`resources/README.md`). The waiting list needs the Cosmos container `waitlist` (stack `databases`): apply it before
`deploy-dev`. To show a contact address on the waiting-list page, set the repository variable `CONTACT_EMAIL`
(see [docs/public-repo/tf-variables.md](../public-repo/tf-variables.md)). `deploy-dev` has a check before the site goes out: it asks the API for the Hanukkah book and
its cover picture, retries for up to 5 minutes while a sleeping API wakes, and stops (the old site stays up) when
either is missing. A plan run skips the check.
The foundation site above stays on Bicep.

On `main`, the workflow installs, checks the book, type-checks, builds and runs the tests. It publishes nothing and
makes no preview. The deploy job lives only in the copy of the workflow inside the `hanukkah-v*` tags.

Publish from your computer instead. Warning: run from `main` this overwrites the frozen Hanukkah site. Run it only
from a fix branch made from the tag, or with the token of your own new Static Web App.

```bash
npm run build
npx @azure/static-web-apps-cli deploy ./dist --deployment-token "$TOKEN" --env production
```

Your own domain (add a CNAME to the default hostname first):

```bash
az staticwebapp hostname set --name <your-swa-name> --resource-group <your-resource-group> \
  --hostname book.example.org
```
