const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow(ctx => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const clock = ctx.GetService("System")
  const i18n = ctx.GetService("I18n")
  const providers = [["codex", "Codex"], ["go", "OpenCode Go"]]
  let page

  async function call(scope, method, input) {
    const res = await server.RpcAsync("subscription-fallback-priority", method, input, scope)
    if (!res.ok) throw Error()
    return res.json?.output ?? res.json
  }

  async function load(state) {
    state.loading = true
    try {
      state.groups = await Promise.all(providers.map(async ([provider, title]) => {
        const { connected, order, plans } = await call(state.scope, "get", {provider})
        const accounts = [...new Set([...order, ...connected])].filter(x => connected.includes(x))
        return {provider, title, accounts, connected, plans: plans ?? {}}
      }))
      state.error = ""
    } catch { state.error = "loadError" }
    finally { state.loading = false; state.at = clock.Now(); refresh() }
  }

  async function drop(state, group, target, event) {
    if (page !== state || state.saving || state.loading || !sessions.Routed() ||
        sessions.Routed().serverId !== state.scope.server || sessions.Routed().directory !== state.scope.directory) return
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

  function refresh() { slot.Refresh(); panel.Refresh() }
  function render(view, props) {
    const session = sessions.Routed()
    if (!session?.directory || session.serverId !== props.server) { page = null; return null }
    if (!page || page.scope.server !== props.server || page.scope.directory !== session.directory)
      page = {scope:{server:props.server, directory:session.directory}, groups:[], at:0}
    const state = page
    if (!state.loading && !state.saving && (!state.at || clock.Now() - state.at > 60000)) load(state)
    const nodes = []
    for (const group of state.groups) {
      if (group.accounts.length < 2) continue
      const dragGroup = "priority-" + group.provider
      nodes.push(ui.text(group.title, {role:"heading", weight:"semibold"}))
      group.accounts.forEach((account, i) => {
        const label = account[0] + "•••@••• · #" + (group.connected.indexOf(account) + 1)
        nodes.push(ui.dropZone({key:dragGroup+"-"+group.connected.indexOf(account), group:dragGroup, onDrop:view.Handler(e => drop(state, group, account, e))}, [
          ui.dragItem({group:dragGroup, data:String(group.connected.indexOf(account)), disabled:!!state.saving}, [
            ui.text((i+1) + ". " + label + " · " + (group.plans[account] || i18n.T("unknownPlan")))
          ])
        ]))
      })
    }
    if (state.error) nodes.push(ui.button({text:i18n.T(state.error),onPress:()=>load(state)}))
    return nodes.length ? ui.col({gap:4,pad:6},nodes) : null
  }
  const slot=ctx.AddSlot({id:"priority",at:"sidebar.section",render})
  const panel=ctx.AddPanel({id:"priority",title:i18n.T("title"),pane:"side",render:(view,props)=>render(view,{server:sessions.Get(props.sessionId)?.serverId})})
  ctx.AddCommand({id:"priority",title:i18n.T("open"),slash:{name:"subscription-priority"},requiresSession:true,run(){
    const session=sessions.Routed()
    if(session)ctx.GetService("Layout").OpenPanel("priority",{sessionId:session.id,mode:"select",pane:"side"})
  }})
})
