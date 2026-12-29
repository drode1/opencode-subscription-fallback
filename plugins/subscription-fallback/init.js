const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow(ctx => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const clock = ctx.GetService("System")
  const i18n = ctx.GetService("I18n")

  let current

  async function call(scope, method, input) {
    const res = await server.RpcAsync("subscription-fallback-priority", method, input, scope)
    if (!res.ok) throw Error()
    return res.json?.output ?? res.json
  }

  async function load(state) {
    state.loading = true
    try {
      const providers = await call(state.scope, "providers", {})
      state.groups = await Promise.all(providers.map(async ({provider, title}) => {
        const { connected, order, plans } = await call(state.scope, "get", {provider})
        const directory = new Map(connected.map(account => [account.id, account]))
        const accounts = [...new Set([...order, ...connected.map(account => account.id)])].filter(id => directory.has(id))
        return {provider, title, accounts, connected:connected.map(account => account.id), directory, plans: plans ?? {}}
      }))
      state.error = ""
    } catch { state.error = "loadError" }
    finally { state.loading = false; state.at = clock.Now(); refresh() }
  }

  async function drop(state, group, target, event) {
    if (current !== state || state.saving || state.loading) return
    const rows = group.accounts.slice()
    const moved = group.connected[Number(event.data)]
    const from = rows.indexOf(moved)
    if (from < 0 || moved === target || !rows.includes(target)) return
    rows.splice(from, 1)
    rows.splice(rows.indexOf(target) + (event.placement === "after" ? 1 : 0), 0, moved)
    state.saving = true
    refresh()
    try {
      const result = await call(state.scope, "save", {provider:group.provider, order:rows})
      if (result?.saved !== true) throw Error()
      group.accounts = rows
      state.error = ""
    } catch { state.error = "saveError" }
    finally { state.saving = false; refresh() }
  }

  function tableRow(account, subscription, header = false) {
    const text = {wrap:true, weight:header ? "semibold" : "regular"}
    return ui.row({w:"full", align:"center", gap:8, px:8, py:8, fill:header ? "surface-2" : "surface-1"}, [
      ui.text(header ? "" : "⠿", {w:12, color:"text-weak"}),
      ui.col({grow:1, shrink:true}, [ui.text(account, text)]),
      ui.col({w:116, shrink:false}, [ui.text(subscription, text)])
    ])
  }

  function refresh() { page.Refresh() }
  function render(view) {
    const session = sessions.Routed()
    const server = session?.serverId
    const directory = session?.directory
    if (!server || !directory) {
      current = null
      return ui.text(i18n.T("noSession"))
    }
    if (current?.scope.server !== server || current.scope.directory !== directory) {
      current = {scope:{server, directory}, groups:[], at:0}
    }
    const state = current
    if (!state.loading && !state.saving && (!state.at || clock.Now() - state.at > 60000)) load(state)
    const nodes = []
    for (const group of state.groups) {
      if (group.accounts.length < 2) continue
      const dragGroup = "priority-" + group.provider
      const rows = [tableRow(i18n.T("account"), i18n.T("subscriptionType"), true)]
      for (const account of group.accounts) {
        const index = group.connected.indexOf(account)
        const plan = group.plans[account]
        const label = group.directory.get(account)?.label || account
        const display = label === account ? label : `${label} [${account}]`
        const subscription = ({plus:"Plus", prolite:"Pro Lite"})[plan] || plan || i18n.T("unknownPlan")
        rows.push(ui.divider(), ui.dropZone({
          key:dragGroup+"-"+index, group:dragGroup, onDrop:view.Handler(e => drop(state, group, account, e))
        }, [
          ui.dragItem({group:dragGroup, data:String(index), disabled:!!state.saving}, [
            tableRow(display, subscription)
          ])
        ]))
      }
      nodes.push(ui.col({w:"full", gap:8}, [
        ui.text(group.title, {role:"heading", size:18, weight:"semibold"}),
        ui.col({w:"full", radius:5, clip:true}, rows)
      ]))
    }
    if (state.error) nodes.push(ui.button({text:i18n.T(state.error),onPress:()=>load(state)}))
    if (!nodes.length) return ui.text(i18n.T(state.loading ? "loading" : "empty"))
    return ui.col({w:"full", gap:16},nodes)
  }
  const page = ctx.AddSettingsPage({
    id:"priority", title:i18n.T("title"), icon:"priority-list", description:i18n.T("panelDescription"), render
  })
  ctx.AddCommand({
    id:"priority", title:i18n.T("open"), slash:{name:"subscription-priority"},
    run:() => ctx.GetService("Layout").OpenSettings("priority")
  })
})
