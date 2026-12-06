const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow(ctx => {
  const sessions = ctx.GetService("Sessions")
  const server = ctx.GetService("Server")
  const clock = ctx.GetService("System")
  const i18n = ctx.GetService("I18n")

  const pages = {slot:null, panel:null}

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
        const accounts = [...new Set([...order, ...connected])].filter(x => connected.includes(x))
        return {provider, title, accounts, connected, plans: plans ?? {}}
      }))
      state.error = ""
    } catch { state.error = "loadError" }
    finally { state.loading = false; state.at = clock.Now(); refresh() }
  }

  async function drop(state, group, target, event) {
    if (!Object.values(pages).includes(state) || state.saving || state.loading) return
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

  function refresh() { slot.Refresh(); panel.Refresh() }
  function render(view, surface, server, directory) {
    if (!server || !directory) {
      pages[surface] = null
      return surface === "panel" ? ui.text(i18n.T("noSession")) : null
    }
    let state = Object.values(pages).find(page => page?.scope.server === server && page.scope.directory === directory)
    if (!state) state = {scope:{server, directory}, groups:[], at:0}
    pages[surface] = state
    if (!state.loading && !state.saving && (!state.at || clock.Now() - state.at > 60000)) load(state)
    const nodes = []
    for (const group of state.groups) {
      if (group.accounts.length < 2) continue
      const dragGroup = "priority-" + group.provider
      const rows = [tableRow(i18n.T("account"), i18n.T("subscriptionType"), true)]
      for (const account of group.accounts) {
        const index = group.connected.indexOf(account)
        const plan = group.plans[account]
        const subscription = ({plus:"Plus", prolite:"Pro Lite"})[plan] || plan || i18n.T("unknownPlan")
        rows.push(ui.divider(), ui.dropZone({
          key:dragGroup+"-"+index, group:dragGroup, onDrop:view.Handler(e => drop(state, group, account, e))
        }, [
          ui.dragItem({group:dragGroup, data:String(index), disabled:!!state.saving}, [
            tableRow(account, subscription)
          ])
        ]))
      }
      nodes.push(ui.col({w:"full", gap:8}, [
        ui.text(group.title, {role:"heading", size:18, weight:"semibold"}),
        ui.col({w:"full", radius:5, clip:true}, rows)
      ]))
    }
    if (state.error) nodes.push(ui.button({text:i18n.T(state.error),onPress:()=>load(state)}))
    if (!nodes.length && surface === "panel") return ui.text(i18n.T(state.loading ? "loading" : "empty"))
    return nodes.length ? ui.col({gap:16,pad:16},nodes) : null
  }
  const slot=ctx.AddSlot({id:"priority",at:"sidebar.section",render(view, props) {
    const session = sessions.Routed()
    return render(view, "slot", props.server, session?.serverId === props.server ? session?.directory : null)
  }})
  const panel=ctx.AddPanel({id:"priority",title:i18n.T("title"),icon:"priority-list",description:i18n.T("panelDescription"),pane:"side",render:(view,props)=>render(view, "panel", sessions.Get(props.sessionId)?.serverId, props.directory)})
  ctx.AddCommand({id:"priority",title:i18n.T("open"),slash:{name:"subscription-priority"},requiresSession:true,run(){
    const session=sessions.Routed()
    if(session)ctx.GetService("Layout").OpenPanel("priority",{sessionId:session.id,mode:"select",pane:"side"})
  }})
})
