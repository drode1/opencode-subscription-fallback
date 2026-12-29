import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";

test("Панель OpenCode запрашивает только server-write для POST через Server.RpcAsync", () => {
  const manifest = readFileSync(new URL("../plugins/subscription-fallback/plugin.toml", import.meta.url), "utf8");
  assert.match(manifest, /^capabilities\s*=\s*\[\s*"server-write"\s*\]\s*$/m);
});

test("Перетаскивание сохраняет порядок в opencode.json и меняет следующий запрос только этого провайдера", async (t) => {
  const loader = registerHooks({ resolve(name, ctx, next) {
    return name === "@opencode/plugin/rpc"
      ? { shortCircuit: true, url: "data:text/javascript,export const Rpc={define:x=>x}" }
      : next(name, ctx);
  } });
  t.after(() => loader.deregister());
  const { default: backend } = await import("../dist/index.js");
  const labels = ["same@one.invalid", "same@two.invalid"];
  const state = new Map(["go", "codex"].map(p => [`subscription-fallback.priority.${p}.v1`, [...labels]]));
  const dir=mkdtempSync(join(tmpdir(),"priority-test-"));
  const prev=process.env.XDG_CONFIG_HOME;process.env.XDG_CONFIG_HOME=dir;
  t.after(()=>{if(prev===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=prev;});
  mkdirSync(join(dir,"opencode"));
  const path=join(dir,"opencode","opencode.json");
  const initial={plugins:[{package:"opencode-subscription-fallback",options:{enabledProviders:["go"]}}]};
  writeFileSync(path,JSON.stringify(initial));
  let fail=false;
  let methods, request, activeID = "0";
  const genericHooks = new Map();
  await backend.setup({
    options: { enabledProviders: ["go"] },
    storage: { get: key => state.get(key), set(key, value) {
      if (fail) throw Error("Bearer private-fixture");
      state.set(key, value);
    } },
    rpc: { register: (_, handlers) => { methods = handlers; } },
    provider:{list:async()=>({data:[{id:"third-models",integrationID:"third"}]})},
    credential:{activate:async({credentialID})=>{ activeID=credentialID; }},
    integration: {
      list: async () => ({ data: [
        {id:"openai",name:"OpenAI",connections:labels.map(label=>({type:"credential",label}))},
        {id:"opencode-go",name:"OpenCode Go",connections:labels.map(label=>({type:"credential",label}))},
        {id:"third",name:"Third",connections:labels.map(label=>({type:"credential",label}))}
      ] }),
      get: () => ({ data: { connections: labels.map((label, i) => ({ label, type: "credential", id: String(i) })) } }),
      connection: { active:async()=>({id:activeID}), resolve: async ({ id }) => ({ type: "key", key: "fixture-" + id }) },
    },
    session: { hook: (name, fn, {providerID}) => { if(providerID==="third-models"){genericHooks.set(name,fn);return;} if (name === "http.request") request = fn; } },
  });
  assert.ok((await methods.providers({})).some(p=>p.title==="Third"));
  const module = { exports: null };
  const source = readFileSync(new URL("../plugins/subscription-fallback/init.js", import.meta.url), "utf8");
  const ui={text:text=>text,col:(_,c)=>c,row:(_,c)=>c,divider:()=>null,button:p=>p,dragItem:(p,c)=>({...p,c}),dropZone:(p,c)=>({...p,c})};
  Function("require","module",source)(id=>id==="@opencode/ui"?ui:{defineWindow:fn=>fn},module);
  let page,command,opened,routed; const session={serverId:"fixture",directory:"/project"};
  let lang="en";const catalogs=Object.fromEntries(["en","ru"].map(l=>[l,JSON.parse(readFileSync("plugins/subscription-fallback/locales/"+l+".json","utf8"))]));
  routed=session; const services={Layout:{OpenSettings:id=>{opened=id}},Sessions:{Routed:()=>routed},System:{Now:()=>1},I18n:{T:key=>catalogs[lang][key]},
    Server:{async RpcAsync(id,method,input,scope){
      assert.equal(id,"subscription-fallback-priority"); assert.deepEqual(scope,{server:"fixture",directory:"/project"});
      if(fail && method==="save")return {ok:false};
      return {ok:true,json:{output:await methods[method](input)}};
    }}};
  let ready;const loaded=new Promise(resolve=>{ready=resolve});
  module.exports({GetService:name=>services[name],AddSettingsPage:spec=>(page=spec,{Refresh(){ready()}}), AddCommand(spec){command=spec}});
  const render=()=>page.render({Handler:fn=>fn},{});
  routed=null;
  assert.equal(command.slash.name,"subscription-priority");
  command.run();
  assert.equal(opened,page.id);
  assert.equal(render(),catalogs.en.noSession);
  routed=session;
  assert.match(JSON.stringify(render()),/Loading/);
  await loaded;
  assert.match(JSON.stringify(render()),/Codex/);
  assert.deepEqual(state.get("subscription-fallback.priority.go.v1"), ["0", "1"]);
  assert.deepEqual(state.get("subscription-fallback.priority.codex.v1"), ["0", "1"]);
  for (const value of ["Account","Subscription type",...labels.map((label, i) => `${label} [${i}]`)]) {
    assert.ok(JSON.stringify(render()).includes(JSON.stringify(value)));
  }
  const group=render().flat(Infinity).filter(node=>node?.group==="priority-go");
  assert.equal(group.length,2);
  assert.match(JSON.stringify(render()),/Unknown plan/);lang="ru";
  for (const value of ["Аккаунт","Тип подписки"]) assert.ok(render().flat(Infinity).includes(value));
  assert.match(JSON.stringify(render()),/Тариф неизвестен/);
  fail=true; await group[0].onDrop({data:"1",placement:"before"});
  assert.deepEqual(JSON.parse(readFileSync(path)),initial);
  fail=false; await group[0].onDrop({data:"1",placement:"before"});
  assert.deepEqual(JSON.parse(readFileSync(path)).plugins[0].options.accountOrder,{go:["1","0"]});
  assert.deepEqual((await methods.get({provider:"codex"})).order,["0","1"]);
  routed=null;
  assert.equal(render(),catalogs.ru.noSession);
  await group[0].onDrop({data:"1",placement:"after"});
  assert.deepEqual((await methods.get({provider:"go"})).order,["1","0"]);
  const event = { kind: "primary", model: { providerID: "opencode-go", id: "fixture" },
    request: new Request("https://opencode.ai/inference/go/openai/v1/chat/completions", {
      method: "POST", headers: { authorization: "Bearer native" },
    }) };
  await request(event);
  assert.equal(event.request.headers.get("authorization"), "Bearer fixture-1");
  await methods.save({provider:"provider:third",order:["1","0"]});
  const third = await methods.get({provider:"provider:third"});
  assert.deepEqual(third.order,["1","0"]);
  assert.equal(third.routing,true);
  await genericHooks.get("experimental.model.resolve")({...event, sessionID:"third-session", model:{providerID:"third-models",id:"fixture"}});
  assert.equal(activeID,"1");
});
