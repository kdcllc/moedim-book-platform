## Version and cache reset

There are two versions. A book's own version is `"version"` in its `book.json`; Publish sets it (first `1.0.0`, then the
patch number, or the minor when asked), each published version is kept unchanged, and readers see it at the foot of
the contents drawer ("Version 1.2.0 · Published by moedim.dev"). Never edit it by hand. The app's version is
`"version"` in `package.json`. The build writes it into the service worker, where it names the offline caches
(`maccabees-shell-<version>` and `maccabees-content-<version>`); a saved book is refreshed when the book's own version
changes. Another book keeps its own content cache, `book-<id>-content-<version>`. The `maccabees` cache names (and the
reader's storage keys) are kept for compatibility with installed copies.

**Every pull request gets a new version number.** The workflow's "Create the new version" job checks
whether the pull request already raised the version above `main`. If not, it runs
`npm version patch --no-git-tag-version` and pushes a "Version x.y.z" commit to the pull request branch;
the build then uses that commit. `main` no longer publishes the Hanukkah site, but the dev site built from it uses this version for its offline caches. The frozen site keeps its own version. Pull requests from forks cannot be pushed to: raise the
version there by hand. To choose a bigger step yourself, run it before you open the pull request:

```bash
npm version minor --no-git-tag-version   # 1.2.0 -> 1.3.0 (package.json and package-lock.json)
git commit -am "Version 1.3.0" && git push
```

**What a device does with a new app version.** The new service worker takes over at once and deletes the
caches of every older version, so replaced pictures, coloring pages, `index.html` and the icons are
fetched again. An open book checks for a new version when it opens, when it comes back into view and
every 30 minutes; when one has taken over it shows "This book was updated to version x.y.z." with a
**Reload** button, and reloads by itself the next time the reader leaves the page. If the book had been
saved with "Save the whole book for offline reading", the app saves it again for the new version in the
background.

Text changes in `book.json` and new image files are fetched fresh whenever the device is online, even
without a new version.

Family order books are never part of a version: `npm run build` drops `dist/orders`, and the service
worker never caches anything under `/orders/`. The service worker also leaves `/api/`, `/.auth/`, `/create`,
`/create.html`, `/signed-out.html`, `/sign-in.html`, `/admin` and `/admin.html` to the network.
