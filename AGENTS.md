# AGENTS.md

## Project conventions

- The OpenCode 2.x server plugin is in `src/`; the OpenCode TUI interfaces and the OpenCode window are implemented separately.
- Keep the contract in `src/rpc.ts`, the handlers in `src/index.ts`, and the window panel `plugins/subscription-fallback/init.tsx` consistent. The panel's RPC requests must stay bound to the server and the session directory.
- In OpenCode, use only the APIs available in the contract version from `plugins/subscription-fallback/plugin.toml`. Build the window interface with the services that OpenCode provides and the localization directory next to the plugin.
- Write the screen in TSX for Psychoscript: OpenCode Desktop strips the types and parses JSX itself, so there is no build, and the tag holds the source. Do not use `enum`, `namespace`, constructor parameter properties, or `#private`. The contract types come from `@opencode/plugin` in `devDependencies`: when you raise `contract`, raise its version too. `npm run typecheck` checks the screen in strict mode, and the tests load it through `test/gui-module.mjs`.
- Keep the same message keys and parameters in `locales/en.json` and `locales/ru.json`; do not localize RPC, command, and model identifiers.
- Check changes with `npm run check`; the aggregator builds once, before the tests and the version check.
- The build script is named `bundle`. Do not add `build`, `prepare`, `prepack`, `install`, `preinstall` or `postinstall` to the `package.json` scripts: on an install from Git, npm then runs a nested `npm install`, and OpenCode does not run it and does not load the plugin.

## Release version policy

- Follow Semantic Versioning. Bug fixes and backward-compatible corrections require PATCH; backward-compatible features and additions require MINOR; breaking changes, incompatible migrations, a full redesign, and operator-designated large features require MAJOR.
- Before every release, determine and record the reason for the selected version bump, update the authoritative version manifests, the lockfiles, and the release metadata, and make sure that the tag, package, and release versions match. State the selected bump and its reason in the release notes.
- Documentation-only changes and internal test-only changes do not change the version unless repository policy says otherwise.
