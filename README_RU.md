# OpenCode Subscription Fallback

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

Плагин для OpenCode 2.x, который переключает ваши подписки одного провайдера. Для Codex и Go сервер выбирает аккаунт на каждый запрос. Для других интеграций после сохранения порядка он переключает активное подключение перед основным запросом модели. Модель и её вариант не меняются.

## Rune

Серверный fallback работает только в OpenCode 2.x. В Rune есть страница **Settings → Subscription Fallback**: она показывает подключения, меняет их порядок и сохраняет его через RPC плагина, но не перехватывает нативные запросы Rune.

Пакет экспортирует `./gui-experimental` как `plugins/subscription-fallback/plugin.toml`. Ставьте и обновляйте плагин из Git-пакета в `opencode.json`. Ручная копия в Desktop не нужна, если страница уже загружена из Git. При первом запуске разрешите плагин в **Settings → Extensions → Plugins**, если Rune показывает `Waiting for your OK`, и подтвердите разрешение `server-write`.

## Порядок подписок

Задайте подключениям Codex и Go полные email в метках OpenCode; неоднозначные и сокращённые метки исключаются. В общей группе OpenCode сервер проверяет квоту Go каждого подключения через официальный сервис OpenCode по ключу или OAuth. Если квоту подтвердить не удалось, тариф остаётся неизвестным.

В OpenCode TUI запустите `/subscription-priority`, выберите провайдера, добавьте и переставьте подписки и нажмите «Сохранить». Порядок хранится в записи плагина в глобальном `opencode.json` в `options.accountOrder`. Для миграции старого `codexAccountOrder` передайте его опцией `legacyCodexAccountOrder`.

При лимите аккаунт пропускается минимум на 30 минут или дольше, если так указывает `Retry-After`.

## Установка

Используйте опубликованный тег, а не ветку `opencode-dist`. Тег указывает на коммит, в котором есть `dist/`.

```json
"git+https://github.com/drode1/opencode-subscription-fallback.git#vX.Y.Z"
```

## Проверки

```sh
npm ci
npm run check
npm pack --dry-run
```

## Лицензия

MIT, см. [LICENSE](LICENSE).

## Скриншоты

![Страница настроек Subscription Fallback в OpenCode Dev: три строки Codex с маркерами перетаскивания слева](docs/screenshots/subscription-priority.png)
