# The frozen Hanukkah site

hanukkah.moedim.dev is finished. Nothing on `main` publishes it: the workflow `azure-static-web-apps.yml` only checks
and builds.

## What is frozen

- Version 1.3.12, tagged `hanukkah-v1.3.12`.
- A separate, free Azure Static Web App, managed by Bicep (`infra/main.bicep`), not Terraform. Its DNS record is kept by hand at the DNS provider.
- The GitHub secret `AZURE_STATIC_WEB_APPS_API_TOKEN` is its deployment token. Only the copy of the workflow in the
  `hanukkah-v*` tags (and in fix branches made from them) reads it.

## What you must not delete

- The Static Web App and its DNS record.
- The secret `AZURE_STATIC_WEB_APPS_API_TOKEN`.
- The `hanukkah-v*` tags.
- The workflow file name `.github/workflows/azure-static-web-apps.yml` and its `workflow_dispatch` trigger. The fix
  route needs both.

## Publish a fix

The route has not been rehearsed. Go slowly. Keep this page open on GitHub: the tag does not contain it, so it disappears from your checkout after step 1.

1. Make a branch from the tag (or the newest `hanukkah-v*` tag):

   ```bash
   git fetch origin --tags
   git switch -c hanukkah-fix/<short-name> hanukkah-v1.3.12
   ```

2. Make the fix. Raise the version so phones drop the old offline copy, then check and push (run `git add <file>` first for any new file):

   ```bash
   npm version patch --no-git-tag-version
   npm ci && npm run validate && npm run build && npm test
   git commit -am "Fix: <what>" && git push -u origin hanukkah-fix/<short-name>
   ```

3. Run the branch's copy of the workflow. It still has the deploy job:

   ```bash
   gh workflow run azure-static-web-apps.yml --ref hanukkah-fix/<short-name>
   gh run watch
   ```

   In the GitHub page, choose the branch under "Run workflow". If you choose `main`, it only builds.

4. Open `https://hanukkah.moedim.dev/book/book.json` and check that it shows the new version. Then tag the commit
   `hanukkah-v<version>` and push the tag. If the run printed a preview address, or the site still shows the old version,
   publish that branch's `dist/` with the SWA CLI command in docs/guide/hosting.md ("Host on Azure Static Web Apps"), using
   `--env production`.
5. Do not merge the branch into `main`. Do not open a pull request for it. If the platform needs the fix too,
   cherry-pick it. The version number may equal one `main` already used. The sites are separate, so this is harmless.

## Go back

Run the workflow with `--ref` set to the earlier tag:

```bash
gh workflow run azure-static-web-apps.yml --ref hanukkah-v1.3.12
```

## If the token was rotated

Read the secret again and store it, as docs/guide/hosting.md says in "Host on Azure Static Web Apps":
`az staticwebapp secrets list ...`, then `gh secret set AZURE_STATIC_WEB_APPS_API_TOKEN`.
