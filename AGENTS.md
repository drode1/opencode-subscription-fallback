# AGENTS.md

## Поддержка плагина Rune

- Каталог поставки: `plugins/subscription-fallback/`. Точка входа окна - `init.js`, версия контракта и объявления плагина - в `plugin.toml`. Сверяй изменения с [архитектурой OpenCode Rune](https://github.com/anomalyco/opencode-rune/blob/dev/ARCHITECTURE.md) и [руководством автора плагина](https://github.com/anomalyco/opencode-rune/blob/dev/crates/opencode-plugin-spec/docs/writing-a-plugin.md). Проверяй доступность API по версии контракта манифеста.
- Боковая панель в `init.js` редактирует приоритет подписок через RPC `subscription-fallback-priority`. Меняй RPC согласованно с `src/rpc.ts`. Сохраняй привязку запроса к серверу и каталогу открытой сессии.
- Оставляй оконный UI в CommonJS-плагине на `@opencode/ui`. Получай сервисы через контекст окна. Рендер возвращает узлы синхронно. Обновляй представление после завершения асинхронной операции.
- Для дизайна используй [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill). Подбирай компоненты и состояния по [каталогу примеров Rune](https://github.com/anomalyco/rune/blob/dev/examples/README.md), в частности [settings](https://github.com/anomalyco/rune/tree/dev/examples/settings). Это примеры нативного Rune: воспроизводи поведение средствами JS-контракта. В рабочем окне проверяй выбор провайдера, порядок подписок и отмену редактирования.
- Для текста интерфейса используй `I18n.T` и каталоги `plugins/subscription-fallback/locales/ru.json` и `en.json` рядом с ним. При изменениях проверяй одинаковые ключи обычных сообщений, параметры подстановки и формы множественного числа каждого языка. Открой тот же экран на русском и английском. Не переводи идентификаторы команд, RPC и моделей.
- Проверка этой реализации: `npm test`. При локальной выкатке копируй весь каталог плагина вместе с локалями. Сверяй установленные файлы и статус активации в Rune.
