# OpenCode Subscription Fallback

> **Disclaimer.** This is an independent plugin. It is not affiliated with, endorsed by or maintained by the OpenCode project or Anomaly.
>
> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

[English](#english) · [Русский](#русский)

## English

A plugin for OpenCode 2.x that switches between your subscriptions of one provider. For Codex and Go the server picks an account for each request. For other integrations it switches the active connection before the main model request, after you save an order. The model and its variant stay the same.

### Rune

The server-side fallback works only in OpenCode 2.x. Rune has a **Settings → Subscription Priority** page that shows the connections, lets you reorder them and saves the order through the plugin's RPC. It does not intercept Rune's native requests.

### Subscription order

Give Codex and Go connections full email labels in OpenCode; ambiguous or shortened labels are excluded. Keys and OAuth tokens stay in OpenCode.

In the OpenCode TUI run `/subscription-priority`, pick a provider, add and reorder subscriptions and press Save. The order is stored in the plugin entry of the global `opencode.json` under `options.accountOrder`. To migrate an old `codexAccountOrder`, pass it as the `legacyCodexAccountOrder` option.

When a limit is hit, the account is skipped for at least 30 minutes, or longer if `Retry-After` says so.

### Install

Use a published tag, not the `opencode-dist` branch. The tag points to a commit that contains `dist/`.

```json
"git+https://github.com/drode1/opencode-subscription-fallback.git#vX.Y.Z"
```

### Checks

```sh
npm ci
npm run check
npm pack --dry-run
```

### License

MIT, see [LICENSE](LICENSE).

## Русский

Плагин для OpenCode 2.x, который переключает ваши подписки одного провайдера. Для Codex и Go сервер выбирает аккаунт на каждый запрос. Для других интеграций после сохранения порядка он переключает активное подключение перед основным запросом модели. Модель и её вариант не меняются.

### Rune

Серверный fallback работает только в OpenCode 2.x. В Rune есть страница **Settings → Subscription Priority**: она показывает подключения, меняет их порядок и сохраняет его через RPC плагина, но не перехватывает нативные запросы Rune.

### Порядок подписок

Задайте подключениям Codex и Go полные email в метках OpenCode; неоднозначные и сокращённые метки исключаются. Ключи и OAuth-токены остаются в OpenCode.

В OpenCode TUI запустите `/subscription-priority`, выберите провайдера, добавьте и переставьте подписки и нажмите «Сохранить». Порядок хранится в записи плагина в глобальном `opencode.json` в `options.accountOrder`. Для миграции старого `codexAccountOrder` передайте его опцией `legacyCodexAccountOrder`.

При лимите аккаунт пропускается минимум на 30 минут или дольше, если так указывает `Retry-After`.

### Установка

Используйте опубликованный тег, а не ветку `opencode-dist`. Тег указывает на коммит, в котором есть `dist/`.

```json
"git+https://github.com/drode1/opencode-subscription-fallback.git#vX.Y.Z"
```

### Проверки

```sh
npm ci
npm run check
npm pack --dry-run
```

### Лицензия

MIT, см. [LICENSE](LICENSE).

## Screenshots / Скриншоты

![Приоритет подписок в OpenCode Dev: три строки Codex с маркерами перетаскивания слева](docs/screenshots/subscription-priority.png)
