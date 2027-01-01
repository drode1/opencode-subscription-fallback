# Subscription Fallback for OpenCode

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project, Anomaly or OpenAI.

A plugin for OpenCode 2.x that switches between your subscriptions of one provider. For Codex and Go the server picks an account for each request. For other integrations it switches the active connection before the main model request, after you save an order. The model and its variant stay the same.

## Requirements

- **Settings page:** OpenCode Desktop 2.6.7 or newer (GUI contract 1.23).
- **Fallback on the server:** OpenCode 2.x on macOS with Apple silicon or on Linux x64. The release tag holds the Rust sidecar for these two platforms, and the fallback does not run without it.
- **Development:** Node.js 22.18 or newer, npm and the Rust toolchain from `rust-toolchain.toml`.

## OpenCode

The server-side fallback works only in OpenCode 2.x. OpenCode has a **Settings → Subscription Fallback** page that shows the connections, lets you reorder them and saves the order through the plugin's RPC. It does not intercept OpenCode's native requests.

The package exports `./gui-experimental` as `plugins/subscription-fallback/plugin.toml`. Install and update the plugin from the Git package in `opencode.json`. Skip a manual copy into Desktop if the page already loaded from Git. On first start allow the plugin in **Settings → Extensions → Plugins** if OpenCode shows `Waiting for your OK`, and confirm the `server-write` capability.

## Subscription order

The order uses OpenCode's stable `connection.id` values. Labels and email addresses remain display data, and the OpenCode page shows a label together with its ID. New saves contain IDs, so a label change leaves the selected connection in the same position. An older order written with labels is migrated when every entry has one clear match; duplicate labels remain available for manual selection. The TUI and OpenCode page use the same ID order.

The adapter keeps OpenCode hook, credential and UI registration responsibilities in TypeScript. Subscription route matching and cooldown/reset policy run in the packaged Rust `subscription-fallback-sidecar` over a line-oriented stdio protocol. One process serves all open folders and stops with the plugin. Without the sidecar the plugin does not load. If the process fails later, the request goes out with OpenCode's own account and keeps its own retry, the server log names the failure, and the next request starts a new process. The policy rules are not duplicated in JavaScript.

In the shared OpenCode group, the server checks each connection against the official Go usage endpoint using its API key or OAuth token. If the quota cannot be verified, the plan stays unknown.

In the OpenCode TUI run `/subscription-priority`, pick a provider, add and reorder subscriptions and press Save. The order is stored in the plugin entry of the global `opencode.json` under `options.accountOrder`, keyed by provider and connection ID. To migrate an old `codexAccountOrder`, pass it as the `legacyCodexAccountOrder` option; the migrated value is saved as IDs when the global configuration contains the order.

When a limit is hit, the account is skipped for at least 30 minutes, or longer if `Retry-After` says so.

## Install

Install and update the plugin from the Git package in `opencode.json` using SSH and a published tag, not the `opencode-dist` branch. The tag points to a commit that contains `dist/`.

```json
"git+ssh://git@github.com/drode1/opencode-subscription-fallback.git#vX.Y.Z"
```

Do not clone or copy plugin files manually, do not install through a Desktop plugin directory override, and do not delete plugin directories to upgrade.

## Rollback

To roll back, change the versioned tag in the same `git+ssh://` plugin entry in `opencode.json` to a previously published tag, then restart OpenCode. Rollback uses the same Git package and versioned ref, so there is no manual cloning, no Desktop plugin directory override, and no deletion of plugin folders. To list published tags without cloning the repository:

```sh
git ls-remote --tags git@github.com:drode1/opencode-subscription-fallback.git 'refs/tags/v*'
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

![Subscription Fallback settings page in OpenCode Desktop with drag handles on three Codex rows](docs/screenshots/subscription-priority.png)
