const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow(ctx => {
  const dialog = ctx.GetService("Dialog")
  const rpc = ctx.GetService("Server")
  const sessions = ctx.GetService("Sessions")
  const title = "Приоритет подписок"

  async function open(server) {
    const session = sessions.Routed()
    if (!session?.directory || !server || session.serverId !== server) {
      await dialog.AlertAsync({ title, body: "Откройте сессию нужного проекта и повторите." })
      return
    }
    const scope = { server, directory: session.directory }
    const provider = await dialog.SelectAsync({ title, options: [
      { label: "Codex", value: "codex" }, { label: "OpenCode Go", value: "go" },
    ] })
    if (provider !== "codex" && provider !== "go") return

    async function call(method, input) {
      const response = await rpc.RpcAsync("subscription-fallback-priority", method, input, scope)
      if (!response.ok) throw Error()
      return response.json
    }
    try {
      const { connected, order, ambiguousLegacy } = await call("get", { provider })
      if (!connected.length) {
        await dialog.AlertAsync({ title, body: "Нет однозначных подключений с полной меткой email." })
        return
      }
      const names = connected.map((email, i) =>
        `${/^[a-z0-9]/i.test(email) ? email[0] : ""}•••@••• · №${i + 1}`)
      const draft = [...order]
      function options(emails) {
        return emails.map(email => {
          const i = connected.indexOf(email)
          return { label: names[i], value: String(i) }
        })
      }
      const heading = provider === "go" ? "Приоритет OpenCode Go" : "Приоритет Codex"
      while (true) {
        const available = connected.filter(email => !draft.includes(email))
        const action = await dialog.SelectAsync({ title: heading,
          body: ambiguousLegacy ? "Старый порядок неоднозначен. Задайте приоритет вручную." : "Первая подписка имеет высший приоритет.",
          options: [...options(draft), ...(available.length ? [{ label: "Добавить подписку", value: "add" }] : []),
            { label: "Сохранить", value: "save" }],
        })
        if (action == null) return
        if (action === "save") {
          const result = await call("save", { provider, order: draft })
          if (result?.saved !== true) throw Error()
          await dialog.AlertAsync({ title, body: "Сервер сохранил порядок подписок." })
          return
        }
        if (action === "add") {
          const id = await dialog.SelectAsync({ title: "Добавить подписку", options: options(available) })
          if (id != null) draft.push(connected[Number(id)])
        } else {
          const target = await dialog.SelectAsync({ title: "Выберите новую позицию",
            options: options(draft).map((row, i) => ({ ...row, label: `${i + 1}. ${row.label}` })),
          })
          if (target == null) continue
          const email = connected[Number(action)]
          const position = draft.indexOf(connected[Number(target)])
          draft.splice(draft.indexOf(email), 1)
          draft.splice(position, 0, email)
        }
      }
    } catch {
      await dialog.AlertAsync({ title, body: "Не удалось прочитать порядок или подтвердить сохранение. Откройте настройки снова или используйте /subscription-priority." })
    }
  }

  ctx.AddSlot({ id: "priority", at: "sidebar.section",
    render: (_, props) => ui.button({ key: "subscription-priority", text: title, onPress: () => open(props.server) }),
  })
})
