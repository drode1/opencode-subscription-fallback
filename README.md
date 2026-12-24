# OpenCode Subscription Fallback

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.

A plugin for OpenCode 2.x that switches between your subscriptions of one provider. For Codex and Go the server picks an account for each request. For other integrations it switches the active connection before the main model request, after you save an order. The model and its variant stay the same.

## Rune

The server-side fallback works only in OpenCode 2.x. Rune has a **Settings → Subscription Fallback** page that shows the connections, lets you reorder them and saves the order through the plugin's RPC. It does not intercept Rune's native requests.

The package exports `./gui-experimental` as `plugins/subscription-fallback/plugin.toml`. Install and update the plugin from the Git package in `opencode.json`. Skip a manual copy into Desktop if the page already loaded from Git. On first start allow the plugin in **Settings → Extensions → Plugins** if Rune shows `Waiting for your OK`, and confirm the `server-write` capability.

## Subscription order

Give Codex and Go connections full email labels in OpenCode; ambiguous or shortened labels are excluded. In the shared OpenCode group, the server checks each connection against the official Go usage endpoint using its API key or OAuth token. If the quota cannot be verified, the plan stays unknown.

In the OpenCode TUI run `/subscription-priority`, pick a provider, add and reorder subscriptions and press Save. The order is stored in the plugin entry of the global `opencode.json` under `options.accountOrder`. To migrate an old `codexAccountOrder`, pass it as the `legacyCodexAccountOrder` option.

When a limit is hit, the account is skipped for at least 30 minutes, or longer if `Retry-After` says so.

## Install

Use a published tag, not the `opencode-dist` branch. The tag points to a commit that contains `dist/`.

```json
"git+https://github.com/drode1/opencode-subscription-fallback.git#vX.Y.Z"
```

## Checks

```sh
npm ci
npm run check
npm pack --dry-run
```

## License

MIT, see [LICENSE](LICENSE).

## Screenshots

![Subscription Fallback settings page in OpenCode Dev with drag handles on three Codex rows](docs/screenshots/subscription-priority.png)
