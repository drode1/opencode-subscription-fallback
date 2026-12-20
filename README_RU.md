# OpenCode Subscription Fallback

<p align="center">
  <a href="README.md">English</a> |
  <a href="README_RU.md">Русский</a>
</p>

> **Дисклеймер.** Это независимый плагин. Он не связан с проектом OpenCode и компанией Anomaly, не одобрен и не поддерживается ими.

Плагин для OpenCode 2.x, который переключает ваши подписки одного провайдера. Для Codex и Go сервер выбирает аккаунт на каждый запрос. Для других интеграций после сохранения порядка он переключает активное подключение перед основным запросом модели. Модель и её вариант не меняются.

## Rune

Серверный fallback работает только в OpenCode 2.x. В Rune есть страница **Settings → Subscription Priority**: она показывает подключения, меняет их порядок и сохраняет его через RPC плагина, но не перехватывает нативные запросы Rune.

## Порядок подписок

Задайте подключениям Codex и Go полные email в метках OpenCode; неоднозначные и сокращённые метки исключаются. Ключи и OAuth-токены остаются в OpenCode.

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

![Приоритет подписок в OpenCode Dev: три строки Codex с маркерами перетаскивания слева](docs/screenshots/subscription-priority.png)
