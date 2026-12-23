# Update feed (feed.displayxr.org)

A small Cloudflare Worker between the DisplayXR Browser's start page and its update feed.

- **`/feed.json`** returns `https://updates.displayxr.org/feed.json` unchanged.
- **Daily count.** The start page adds `?first=1` to its first check of each UTC day
  (`js/version-check.js`). The Worker then adds 1 to the row for that day, country and
  operating system. That row is all it stores: no IP address, identifier, version or
  User-Agent. Request logging is off. This is what <https://displayxr.org/privacy> says, so
  change that page first if you change what is stored.
- **`/stats?days=90`** returns the daily totals, only to displayxr.org's own server, which
  proves itself with its Vercel OIDC token (`OIDC_*` in `wrangler.toml`). There is no secret.

`updates.displayxr.org` stays on GitHub Pages and does not depend on this Worker. The page
reads it directly when this address does not answer.

What the number means: browsers that opened their start page that day. A browser that is opened
only on other pages is not counted, a cleared profile counts again, and Windows on ARM counts as
Windows. Do not add days together and call the sum "browsers".

Test: `node --test test/update-feed.test.mjs`. Deploy, from this folder:

    npx wrangler d1 execute displayxr-usage --remote --file schema.sql   # first time only
    npx wrangler deploy
