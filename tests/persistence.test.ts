import {test,expect,mock} from 'bun:test';
import {DEFAULT_TEMPLATE} from '../src/core/models';
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
mock.module('vscode',()=>({RelativePattern:class {constructor(public base:any,public pattern:string){}},env:{remoteName:undefined},Uri:{file:(fsPath:string)=>({fsPath})},extensions:{getExtension:()=>undefined},ExtensionMode:{Production:1,Development:2,Test:3},ProgressLocation:{Notification:15},window:{withProgress:async(_:any,fn:any)=>fn({report(){}},{onCancellationRequested:()=>({dispose(){}})}),createOutputChannel:()=>({appendLine(){},dispose(){}})},commands:{registerCommand:()=>({dispose(){}})},workspace:{textDocuments:[]}}));
const {activate}=require('../src/extension') as typeof import('../src/extension');
function setup(bound=false){const data=new Map<string,any>();const p={id:'p',name:'mock',baseUrl:'http://127.0.0.1',source:'models',automatic:false,interval:60,httpApproved:true,template:DEFAULT_TEMPLATE,templateConfirmed:false,models:[{id:'a',name:'a',source:'user-template'}],overrides:{},selected:bound?['a']:[],owned:[],...(bound?{binding:{file:'Z:/nonexistent-local-test/chatLanguageModels.json',group:'test',reference:'${input:chat.lm.secret.fake}'}}:{})};data.set('store.v2',{activeId:'p',providers:[p]});
 const secrets=new Map([['key.p','fake-local']]);const deletedKeys:string[]=[];let failSecretDelete=false;
 const open=()=>{const context:any={extensionMode:3,extension:{packageJSON:{version:'test'}},subscriptions:[],globalState:{keys:()=>[...data.keys()],get:(k:string)=>structuredClone(data.get(k)),update:async(k:string,v:any)=>{data.set(k,structuredClone(v));}},secrets:{get:async(k:string)=>secrets.get(k),store:async(k:string,v:string)=>{secrets.set(k,v);},delete:async(k:string)=>{if(failSecretDelete)throw Error('secret unavailable');deletedKeys.push(k);secrets.delete(k);}}};const api=activate(context)!;return{api,close:()=>context.subscriptions.forEach((d:any)=>d.dispose())};};return{data,open,secrets,deletedKeys,setSecretFailure:(value:boolean)=>failSecretDelete=value};}
function probeFixture(p:any,fail=false){
 const requests:string[]=[];
 const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){const b:any=await req.json();requests.push(b.model);if(fail)return new Response('',{status:404});return Response.json({choices:[{message:{content:JSON.stringify(b).includes('image/png')?'blue':'OK'}}]});}});
 p.baseUrl=`http://127.0.0.1:${server.port}/v1`;p.template={...p.template,apiType:'chat-completions',toolCalling:false,vision:false,thinking:false};return {requests,close:()=>server.stop(true)};
}
test('one million model/template persist across extension restart without gateway or Copilot binding',async()=>{const s=setup(),h=s.open();const large={...DEFAULT_TEMPLATE,contextWindow:1000000,maxInputTokens:900000,maxOutputTokens:100000};try{expect((await h.api.dispatch({type:'configure',id:'p',modelId:'a',capabilities:large})).ok).toBe(true);expect((await h.api.dispatch({type:'saveTemplate',id:'p',template:large,templateConfirmed:true})).ok).toBe(true);}finally{h.close();}const restarted=s.open();try{expect(restarted.api.state().providers[0].overrides.a).toEqual(large);expect(restarted.api.state().providers[0].template).toEqual(large);}finally{restarted.close();}});
test('bound save writes one million to isolated Copilot JSON and retains it on restart',async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-limits-')),file=join(dir,'chatLanguageModels.json'),s=setup(true);const store=s.data.get('store.v2');store.providers[0].binding.file=file;writeFileSync(file,JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:'${input:chat.lm.secret.fake}',models:[]}]));const h=s.open();try{const r=await h.api.dispatch({type:'configure',id:'p',modelId:'a',capabilities:{...DEFAULT_TEMPLATE,contextWindow:1000000,maxInputTokens:900000,maxOutputTokens:100000}});expect(r.ok).toBe(true);expect(JSON.parse(readFileSync(file,'utf8'))[0].models[0].contextWindow).toBe(1000000);expect(h.api.state().providers[0].syncError).toBeUndefined();}finally{h.close();rmSync(dir,{recursive:true,force:true});}});
test('bulk maxima replace declared limits only and leave unknown models untouched',async()=>{const s=setup(),store=s.data.get('store.v2');store.providers[0].models.push({id:'b',name:'b',source:'user-template',limits:{contextWindow:1000000,maxOutputTokens:128000,maxInputTokens:900000}});store.providers[0].overrides.a={...DEFAULT_TEMPLATE,contextWindow:500000};const h=s.open();try{h.api.setConfirmForTest(async text=>{expect(text).toContain('上限未知');return true;});expect((await h.api.dispatch({type:'maximizeLimits',id:'p'})).ok).toBe(true);const p=h.api.state().providers[0];expect(p.overrides.a.contextWindow).toBe(500000);expect(p.overrides.b.contextWindow).toBe(1000000);expect(p.overrides.b.maxOutputTokens).toBe(128000);expect(p.overrides.b.maxInputTokens).toBe(900000);}finally{h.close();}});
test('unified apply/remove respects subset and keeps unrelated selected model',async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-apply-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),store=s.data.get('store.v2'),p=store.providers[0];p.binding.file=file;p.templateConfirmed=true;p.template={...DEFAULT_TEMPLATE,contextWindow:1000000};const probe=probeFixture(p);p.models.push({id:'b',name:'b',source:'user-template'});writeFileSync(file,JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:'${input:chat.lm.secret.fake}',models:[]}]));const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'apply',id:'p',ids:['b']})).ok).toBe(true);expect(h.api.state().providers[0].selected).toEqual(['a','b']);expect(h.api.state().providers[0].overrides.b.contextWindow).toBe(1000000);expect((await h.api.dispatch({type:'remove',id:'p',ids:['a']})).ok).toBe(true);expect(h.api.state().providers[0].selected).toEqual(['b']);expect(JSON.parse(readFileSync(file,'utf8'))[0].models.map((m:any)=>m.id)).toEqual(['b']);}finally{probe.close();h.close();rmSync(dir,{recursive:true,force:true});}});
for(const scenario of ['empty','empty array','cancel','cancel preview','all failed','dirty','corrupt'] as const){
 test(`explicit apply recovery: ${scenario}`,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gateway-apply-recovery-')),file=join(dir,'chatLanguageModels.json');
  const original=scenario==='empty'||scenario==='cancel preview'||scenario==='all failed'?'':scenario==='corrupt'?'[{"name":"manual"':'[]';
  const s=setup(true),providers=s.data.get('store.v2').providers,p=providers[0];
  p.binding.file=file;const probe=probeFixture(p,scenario==='all failed');p.templateConfirmed=true;p.owned=['a'];
  const other=structuredClone(p);other.id='q';other.binding.group='second';other.binding.reference='${input:chat.lm.secret.second}';
  other.models=[{id:'c',name:'c',source:'user-template'}];other.selected=['c'];other.owned=['c'];other.baseUrl=p.baseUrl;providers.push(other);
  p.models.push({id:'b',name:'b',source:'user-template'});writeFileSync(file,original);
  const vs=require('vscode'),saved=[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor,vs.workspace.textDocuments];
  const document={uri:{scheme:'file',fsPath:file},isDirty:scenario==='dirty'},openCommand='workbench.action.openLanguageModelsJson';
  const commands:string[]=[],prompts:string[]=[];
  vs.commands.getCommands=async()=>[openCommand];vs.window.activeTextEditor=undefined;vs.workspace.textDocuments=[document];
  vs.commands.executeCommand=async(cmd:string)=>{commands.push(cmd);expect(cmd).toBe(openCommand);vs.window.activeTextEditor={document};};
  const h=s.open();try{
   const before=structuredClone(s.data.get('store.v2'));
   h.api.setConfirmForTest(async text=>{prompts.push(text);return scenario!=='cancel'&&(scenario!=='cancel preview'||prompts.length===1);});
   const result=await h.api.dispatch({type:'apply',id:'p',ids:['b']});
   if(scenario==='empty'||scenario==='empty array'){
    expect(result.error).toBeUndefined();expect(result.ok).toBe(true);expect(commands).toContain(openCommand);expect(prompts).toHaveLength(2);expect(probe.requests).toContain('b');
    const groups=JSON.parse(readFileSync(file,'utf8'));expect(groups).toHaveLength(2);
    for(const [provider,ids] of [[p,['a','b']],[other,['c']]] as const){
     const group=groups.find((g:any)=>g.name===provider.binding.group);
     expect(group.apiKey).toBe(provider.binding.reference);expect(group.models.map((m:any)=>m.id)).toEqual(ids);
     const stored=s.data.get('store.v2').providers.find((v:any)=>v.id===provider.id);
     expect(stored.selected).toEqual(ids);expect(stored.owned).toEqual(ids);
    }
    const backups=join(dir,'GatewaySync-backups');expect(readdirSync(backups).map(n=>readFileSync(join(backups,n),'utf8'))).toContain(original);
   }else{
    expect(result.ok).toBe(scenario==='cancel'||scenario==='cancel preview');
    if(scenario==='cancel preview'){expect(prompts).toHaveLength(2);expect(probe.requests).toContain('b');expect(prompts[1]).not.toContain('未检测');}
    if(scenario==='all failed'){expect(prompts).toHaveLength(1);expect(probe.requests).toContain('b');expect(result.error).toContain('没有可应用的模型');}
    if(scenario==='cancel'){expect(prompts).toHaveLength(1);expect(commands).toEqual([openCommand]);expect(probe.requests).toEqual([]);}
    expect(readFileSync(file,'utf8')).toBe(original);expect(readdirSync(dir)).toEqual(['chatLanguageModels.json']);
    expect(s.data.get('store.v2')).toEqual(before);
   }
  }finally{probe.close();h.close();[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor,vs.workspace.textDocuments]=saved;rmSync(dir,{recursive:true,force:true});}
 });
}

for(const single of [false,true])test('batch detection then immediate '+(single?'row':'top')+' apply survives another model rate limit without redetection',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'gateway-batch-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];let release!:()=>void;const gate=new Promise<void>(r=>release=r);let calls=0;
 const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){calls++;const b:any=await req.json();if(b.model==='b'){await gate;return new Response('',{status:429});}return Response.json({choices:[{message:b.tools?{tool_calls:[{function:{name:'gateway_capability_test',arguments:'{"value":"probe-ok"}'}}]}:{content:JSON.stringify(b).includes('image/png')?'blue':'OK'}}]});}});
 p.binding.file=file;p.selected=[];p.models.push({id:'b',name:'b',source:'user-template'});p.baseUrl=`http://127.0.0.1:${server.port}`;writeFileSync(file,JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:'${input:chat.lm.secret.fake}',models:[]}]));const h=s.open();h.api.setConfirmForTest(async()=>true);let watcher:ReturnType<typeof setInterval>|undefined;
 try{watcher=setInterval(()=>{if(h.api.diagnostics().detections.p?.a?.complete)release();},2);const d=await h.api.dispatch({type:'detect',id:'p',ids:['a','b']});expect(d.ok).toBe(true);clearInterval(watcher);const before=calls;const previews:string[]=[];h.api.setConfirmForTest(async text=>{previews.push(text);return true;});expect((await h.api.dispatch({type:'apply',id:'p',ids:single?['a']:['a','b']})).ok).toBe(true);expect(calls).toBe(before);expect(h.api.state().providers[0].selected).toEqual(['a']);expect(JSON.parse(readFileSync(file,'utf8'))[0].models.map((m:any)=>m.id)).toEqual(['a']);if(!single)expect(previews[0]).toContain('跳过1个');expect(h.api.diagnostics().detections.p.b.complete).toBe(false);
 }finally{release();clearInterval(watcher);h.close();server.stop(true);rmSync(dir,{recursive:true,force:true});}
});
test('legacy OpenCode discovery migrates to models while retaining model protocol and limits',async()=>{const s=setup(),p=s.data.get('store.v2').providers[0];p.source='opencode';p.providerId='old-provider';p.template={...DEFAULT_TEMPLATE,apiType:'messages',contextWindow:1000000};const paths:string[]=[];const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){paths.push(new URL(req.url).pathname);return Response.json({data:[{id:'a'}]});}});p.baseUrl=`http://127.0.0.1:${server.port}/v1`;const h=s.open();try{expect(h.api.state().providers[0].source).toBe('models');expect(h.api.state().providers[0].providerId).toBeUndefined();expect((await h.api.dispatch({type:'refresh',id:'p'})).ok).toBe(true);expect(paths).toEqual(['/v1/models']);expect(h.api.state().providers[0].template.apiType).toBe('messages');expect(h.api.state().providers[0].template.contextWindow).toBe(1000000);}finally{h.close();server.stop(true);}});
test('delete cancelled is non-mutating; unbound delete switches active and persists across restart',async()=>{const s=setup(),p=s.data.get('store.v2').providers[0];s.data.get('store.v2').providers.push({...p,id:'other'});const h=s.open();try{h.api.setConfirmForTest(async()=>false);const before=h.api.state();expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);expect(h.api.state()).toEqual(before);expect(s.deletedKeys).toEqual([]);h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);expect(h.api.state().activeId).toBe('other');expect(s.deletedKeys).toEqual(['key.p']);}finally{h.close();}const next=s.open();try{expect(next.api.state().providers.map(p=>p.id)).toEqual(['other']);next.api.setConfirmForTest(async()=>true);expect((await next.api.dispatch({type:'deleteProvider',id:'other'})).ok).toBe(true);expect(next.api.state().providers).toEqual([]);expect(next.api.state().activeId).toBeUndefined();}finally{next.close();}});
test('bound provider deletion removes only owned models and keeps independent group/secret and manual entries',async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-delete-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];p.binding.file=file;p.owned=['a'];p.automatic=true;const original=[{name:'test',vendor:'customendpoint',apiKey:p.binding.reference,models:[{id:'a'},{id:'manual'}],settings:{a:{reasoningEffort:'high',custom:1},manual:{keep:true}}},{name:'unrelated',models:[{id:'else'}]}];writeFileSync(file,JSON.stringify(original));const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);const groups=JSON.parse(readFileSync(file,'utf8'));expect(groups[0].models).toEqual([{id:'manual'}]);expect(groups[0].apiKey).toBe(p.binding.reference);expect(groups[0].settings.a.custom).toBe(1);expect(groups[1]).toEqual(original[1]);expect(s.deletedKeys).toEqual(['key.p']);expect(h.api.state().providers).toEqual([]);}finally{h.close();rmSync(dir,{recursive:true,force:true});}});
test('cleanup failure retains disabled supplier and key; secret failure remains retryable',async()=>{const s=setup(true),h=s.open();try{h.api.setConfirmForTest(async()=>true);const r=await h.api.dispatch({type:'deleteProvider',id:'p'});expect(r.ok).toBe(false);expect(h.api.state().providers[0].automatic).toBe(false);expect(s.deletedKeys).toEqual([]);}finally{h.close();}const s2=setup();s2.setSecretFailure(true);const h2=s2.open();try{h2.api.setConfirmForTest(async()=>true);expect((await h2.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(false);expect(h2.api.state().providers).toHaveLength(1);expect(h2.api.state().providers[0].automatic).toBe(false);s2.setSecretFailure(false);expect((await h2.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);expect(h2.api.state().providers).toEqual([]);}finally{h2.close();}});
test('provider deletion rejects changed secret reference without modifying JSON or deleting key',async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-delete-conflict-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];p.binding.file=file;p.owned=['a'];const original=JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:'changed-reference',models:[{id:'a'}]}]);writeFileSync(file,original);const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(false);expect(readFileSync(file,'utf8')).toBe(original);expect(s.deletedKeys).toEqual([]);expect(h.api.state().providers[0].automatic).toBe(false);expect(h.api.state().providers[0].owned).toEqual(['a']);}finally{h.close();rmSync(dir,{recursive:true,force:true});}});
test('deletion treats an already removed Copilot group as clean',async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-delete-missing-group-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];p.binding.file=file;p.owned=['a'];writeFileSync(file,JSON.stringify([{name:'unrelated',models:[{id:'manual'}]}]));const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);expect(h.api.state().providers).toEqual([]);expect(s.deletedKeys).toEqual(['key.p']);}finally{h.close();rmSync(dir,{recursive:true,force:true});}});
for(const empty of [true,false])test('supplier deletion removes empty owned group and apiKey reference '+empty,async()=>{const dir=mkdtempSync(join(tmpdir(),'gateway-secret-reference-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];p.binding.file=file;p.owned=['a'];writeFileSync(file,'// preserved header\n'+JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:p.binding.reference,models:empty?[]:[{id:'a'}],settings:{a:{reasoningEffort:'max'}}},{name:'other',apiKey:'other-ref',models:[{id:'manual'}]}]));const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'deleteProvider',id:'p'})).ok).toBe(true);const text=readFileSync(file,'utf8');expect(text).not.toContain(p.binding.reference);expect(text).toContain('preserved header');expect(text).toContain('other-ref');expect(text).not.toContain('reasoningEffort');expect(s.deletedKeys).toEqual(['key.p']);}finally{h.close();rmSync(dir,{recursive:true,force:true});}});
test('missing notification API still completes detection and releases busy',async()=>{const vs=require('vscode'),saved=vs.window.withProgress;vs.window.withProgress=undefined;const s=setup(),p=s.data.get('store.v2').providers[0];const server=Bun.serve({hostname:'127.0.0.1',port:0,fetch(){return Response.json({choices:[{message:{content:'OK'}}]});}});p.baseUrl=`http://127.0.0.1:${server.port}`;const h=s.open();try{h.api.setConfirmForTest(async()=>true);expect((await h.api.dispatch({type:'detect',id:'p',ids:['a']})).ok).toBe(true);expect(h.api.diagnostics().busy).toBe(false);}finally{h.close();vs.window.withProgress=saved;server.stop(true);}});
test('missing Copilot command stops application but preserves local model configuration',async()=>{const vs=require('vscode'),saved=vs.commands.getCommands;vs.commands.getCommands=async()=>[];const s=setup(),h=s.open();try{h.api.setConfirmForTest(async()=>true);await h.api.dispatch({type:'saveTemplate',id:'p',template:DEFAULT_TEMPLATE,templateConfirmed:true});const r=await h.api.dispatch({type:'apply',id:'p',ids:['a']});expect(r.ok).toBe(false);expect(r.error).toContain('模型配置命令');expect(h.api.state().providers[0].selected).toEqual([]);expect(s.deletedKeys).toEqual([]);}finally{h.close();vs.commands.getCommands=saved;}});
test('bound Copilot sync failure retains local one million override and explicit pending error across restart',async()=>{const s=setup(true),h=s.open();try{const r=await h.api.dispatch({type:'configure',id:'p',modelId:'a',capabilities:{...DEFAULT_TEMPLATE,contextWindow:1000000}});expect(r.ok).toBe(false);expect(r.error).toContain('本地已保存');expect(h.api.state().providers[0].overrides.a.contextWindow).toBe(1000000);expect(h.api.state().providers[0].syncError).toContain('未同步');}finally{h.close();}const next=s.open();try{expect(next.api.state().providers[0].overrides.a.contextWindow).toBe(1000000);expect(next.api.state().providers[0].syncError).toContain('未同步');}finally{next.close();}});

test('legacy saved template and override survive restart without new defaults or confirmation',async()=>{
 const s=setup(),p=s.data.get('store.v2').providers[0];const legacy={apiType:'responses' as const,contextWindow:32768,maxOutputTokens:4096,toolCalling:false,vision:false,thinking:false};const override={...legacy,apiType:'chat-completions' as const,maxInputTokens:20000,supportsReasoningEffort:['high'],defaultReasoningEffort:'high'};
 p.template=legacy;p.overrides={a:override};for(let i=0;i<2;i++){const h=s.open();try{const saved=h.api.state().providers[0];expect(saved.template).toEqual(legacy);expect(saved.overrides.a).toEqual(override);expect(saved.templateConfirmed).toBe(false);}finally{h.close();}}
});
test('new default template still blocks unconfirmed application without gateway calls',async()=>{
 const s=setup(),h=s.open();try{const result=await h.api.dispatch({type:'apply',id:'p',ids:['a']});expect(result.ok).toBe(false);expect(h.api.state().providers[0].selected).toEqual([]);expect(h.api.state().providers[0].templateConfirmed).toBe(false);}finally{h.close();}
});

test('bound save verifies destination before staging; rotation survives cleanup failure and restart',async()=>{
 const s=setup(true),dir=mkdtempSync(join(tmpdir(),'rotate-')),file=join(dir,'chatLanguageModels.json'),vs=require('vscode');
 const seen:string[][]=[[],[]];let missing=false,failNative=false;
 const servers=seen.map(log=>Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const auth=req.headers.get('authorization')!;log.push(auth);return auth==='Bearer wrong'?new Response('',{status:401}):Response.json({data:[{id:missing?'other':'a'}]});}}));
 const base=servers.map(x=>`http://127.0.0.1:${x.port}/v1`),p=s.data.get('store.v2').providers[0];p.baseUrl=base[0];p.binding.file=file;p.owned=['a'];p.overrides={a:DEFAULT_TEMPLATE};
 const read=()=>JSON.parse(readFileSync(file,'utf8'));writeFileSync(file,JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:p.binding.reference,models:[{id:'a'},{id:'manual',url:base[0]+'/messages'}]}]));
 const old={ext:vs.extensions,editor:vs.window.activeTextEditor,get:vs.commands.getCommands,exec:vs.commands.executeCommand};vs.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:file}}};vs.commands.getCommands=async()=>['lm.addLanguageModelsProviderGroup','workbench.action.openLanguageModelsJson'];const native:string[]=[];
 vs.commands.executeCommand=async(cmd:string,g:any)=>{if(!g)return;if(failNative)throw Error();native.push(g.apiKey);writeFileSync(file,JSON.stringify([...read(),{...g,apiKey:'${input:chat.lm.secret.'+native.length+'}'}]));};
 let h=s.open();const save=(url:string,key:string)=>h.api.dispatch({...p,type:'save',baseUrl:url,apiKey:key});try{
 h.api.setConfirmForTest(async()=>false);expect((await save(base[1],'next')).ok).toBe(false);expect((await save(base[1],'')).ok).toBe(false);expect(seen[1]).toEqual([]);
 h.api.setConfirmForTest(async text=>text.includes(base[1]));expect((await save(base[1],'wrong')).ok).toBe(false);missing=true;expect((await save(base[1],'next')).error).toContain('a');missing=false;expect(h.api.state().providers[0].binding?.group).toBe('test');expect(native).toEqual([]);
 failNative=true;expect((await save(base[1],'next')).ok).toBe(false);expect(h.api.state().providers[0].baseUrl).toBe(base[0]);expect(s.secrets.get('key.p')).toBe('fake-local');failNative=false;s.setSecretFailure(true);h.close();h=s.open();expect((await h.api.dispatch({type:'recover',id:'p'})).ok).toBe(false);expect(h.api.state().providers[0].rotation?.phase).toBe('cleanup');expect(read()[0].models.map((x:any)=>x.id)).toEqual(['manual']);s.setSecretFailure(false);h.close();h=s.open();expect((await h.api.dispatch({type:'recover',id:'p'})).ok).toBe(true);expect(s.secrets.has('key.p')).toBe(false);expect(h.api.state().providers[0].selected).toEqual(['a']);expect(read()[1].models[0].url.startsWith(base[1])).toBe(true);
 h.api.setConfirmForTest(async()=>true);expect((await save(base[1],'another')).ok).toBe(true);expect(native).toEqual(['next','another']);expect(read()).toHaveLength(2);expect(read()[0].apiKey).toBe(p.binding.reference);expect(h.api.state().providers[0].overrides).toEqual(p.overrides);expect(seen[1]).not.toContain('Bearer fake-local');expect(JSON.stringify(s.data.get('store.v2'))).not.toContain('another');expect(readFileSync(file,'utf8')).not.toContain('another');
 }finally{h.close();for(const x of servers)x.stop(true);vs.window.activeTextEditor=old.editor;vs.commands.getCommands=old.get;vs.commands.executeCommand=old.exec;rmSync(dir,{recursive:true,force:true});}
});

test('migration export strips secrets, paths and bindings and rejects ambiguous or malformed state',()=>{
 const {legacyRecords,records}=require('../src/core/migration'),s=setup(true),p=s.data.get('store.v2').providers[0];p.apiKey='forbidden';p.template={...p.template,extra:'forbidden'};const list=legacyRecords({providers:[p]},undefined);expect(records(list)).toEqual(list);for(const name of ['forbidden','binding','reference','keyFingerprint','nonexistent-local-test'])expect(JSON.stringify(list)).not.toContain(name);expect(()=>legacyRecords(undefined,undefined)).toThrow();expect(()=>records([p,p])).toThrow();expect(()=>legacyRecords({providers:[p]},{})).toThrow();expect(()=>records([{...p,interval:'30'}])).toThrow();expect(legacyRecords(undefined,{groupName:'old',baseUrl:p.baseUrl,intervalMinutes:60,automatic:false,targetPath:'forbidden',source:'models'})[0].selected).toEqual([]);
});
test('migration retains helper on conflict, unknown format and unconfirmed use; targets only exact ID on completion',async()=>{
 const vs=require('vscode'),{migrate}=require('../src/vscode/migrate'),{portable,legacyId}=require('../src/core/migration'),{createHash}=require('node:crypto');const store=setup().data.get('store.v2'),record=portable(store.providers[0]);let payload:any={schema:1,providers:[record]},uninstalls:string[]=[],allowUse=false;const saved=[vs.extensions.getExtension,vs.window.showWarningMessage,vs.window.showInformationMessage,vs.commands.executeCommand];vs.extensions.getExtension=(id:string)=>{expect(id).toBe(legacyId);return {packageJSON:{gatewayMigrationSchema:1},activate:async()=>({exportPortable:async()=>payload})};};vs.window.showWarningMessage=async(text:string)=>text.includes('实际完成')&&!allowUse?undefined:'继续';vs.window.showInformationMessage=async()=>undefined;vs.commands.executeCommand=async(cmd:string,id:string)=>{expect(cmd).toBe('workbench.extensions.uninstallExtension');uninstalls.push(id);};const unexpected=async()=>{throw Error('unexpected write');};const run=()=>migrate({},()=>store,unexpected,unexpected,async(p:any)=>store.providers[0]=p);
 try{await run();expect(uninstalls).toEqual([]);payload={schema:99};await expect(run()).rejects.toThrow();payload={schema:1,providers:[record]};Object.assign(store.providers[0],{id:'new-id',baseUrl:record.baseUrl,migration:createHash('sha256').update(JSON.stringify(record)).digest('hex'),selected:['a'],binding:{group:'fresh'}});await run();expect(uninstalls).toEqual([]);allowUse=true;await run();expect(uninstalls).toEqual([legacyId]);expect(store.providers[0].importConfirmed).toBe(true);}finally{[vs.extensions.getExtension,vs.window.showWarningMessage,vs.window.showInformationMessage,vs.commands.executeCommand]=saved;}
});

test('legacy helper install is explicit, digest-checked and local; decline/failure cannot start import or uninstall',async()=>{
 const vs=require('vscode'),{migrate}=require('../src/vscode/migrate'),{legacyId}=require('../src/core/migration');
 const dir=mkdtempSync(join(tmpdir(),'helper-')),dist=join(dir,'dist');require('fs').mkdirSync(dist);const file=join(dist,'migration-helper.vsix'),bytes=Buffer.from('fixture');writeFileSync(file,bytes);
 writeFileSync(join(dist,'migration-helper.json'),JSON.stringify({id:legacyId,version:'test',sha256:require('crypto').createHash('sha256').update(bytes).digest('hex')}));
 const saved=[vs.extensions.getExtension,vs.window.showWarningMessage,vs.window.showInformationMessage,vs.commands.executeCommand];let present=false,allow=false,installs=0,asked=0;
 const unexpected=()=>{throw Error('unexpected store access');};const run=()=>migrate({extensionPath:dir,extension:{packageJSON:{version:'test'}}},unexpected,unexpected,unexpected,unexpected);
 try{vs.extensions.getExtension=(id:string)=>{expect(id).toBe(legacyId);return present?{packageJSON:{}}:undefined;};vs.window.showInformationMessage=()=>new Promise(()=>{});vs.window.showWarningMessage=async()=>{asked++;return allow?'继续':undefined;};vs.commands.executeCommand=async(cmd:string,uri:any)=>{expect(cmd).toBe('workbench.extensions.installExtension');expect(uri.fsPath).toBe(file);installs++;throw Error('policy denied');};
 await run();expect(asked).toBe(0);present=true;await run();expect(installs).toBe(0);allow=true;await expect(run()).rejects.toThrow('policy denied');expect(installs).toBe(1);writeFileSync(file,'changed');await expect(run()).rejects.toThrow('校验');expect(installs).toBe(1);
 }finally{[vs.extensions.getExtension,vs.window.showWarningMessage,vs.window.showInformationMessage,vs.commands.executeCommand]=saved;rmSync(dir,{recursive:true,force:true});}
});

for(const scenario of ['group only','edited model','edited comment','disk changed','save false','resume after overwrite','changed reference','legacy group','store failure','auto overwrite','auto compare save','auto restart'] as const){
 test(`unbound apply after native group creation: ${scenario}`,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'gateway-native-group-')),file=join(dir,'chatLanguageModels.json');
  const manual={name:'manual',models:[{id:'keep'}]},reference='${input:chat.lm.secret.new}';
  const legacy={name:'Gateway Sync · mock · p',vendor:'customendpoint',apiKey:'${input:chat.lm.secret.legacy}',models:[]};
  const original='// keep this comment\n['+JSON.stringify(manual)+(scenario==='legacy group'?','+JSON.stringify(legacy):'')+']';
  const external=original.replace('keep this comment','external change');
  writeFileSync(file,original);
  const vs=require('vscode'),saved=[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor,vs.workspace.textDocuments];
  const open='workbench.action.openLanguageModelsJson',add='lm.addLanguageModelsProviderGroup';
  let text=original,groupName='',nativeCalls=0;
  const savedTexts:string[]=[];
  const doc={uri:{scheme:'file',fsPath:file},isDirty:false,getText:()=>text,save:async()=>{
   savedTexts.push(text);
   if(['save false','resume after overwrite','changed reference','auto overwrite','auto compare save','auto restart'].includes(scenario))return false;
   writeFileSync(file,text);doc.isDirty=false;return true;
  }};
  const s=setup(),p=s.data.get('store.v2').providers[0],probe=probeFixture(p);p.templateConfirmed=true;
  const originalSubscribe=vs.workspace.onDidSaveTextDocument,originalWatcher=vs.workspace.createFileSystemWatcher;
  let notify:(doc:any)=>void=()=>{},fileChanged=()=>{};
  vs.workspace.createFileSystemWatcher=()=>({onDidChange(listener:()=>void){fileChanged=listener;},onDidCreate(){},dispose(){fileChanged=()=>{};}});
  vs.workspace.onDidSaveTextDocument=(listener:typeof notify)=>{notify=listener;return{dispose(){notify=()=>{};}};};
  let h=s.open();try{
   vs.window.activeTextEditor=undefined;vs.workspace.textDocuments=[doc];
   vs.commands.getCommands=async()=>[open,add];
   vs.commands.executeCommand=async(cmd:string,arg:any)=>{
    if(cmd===open){vs.window.activeTextEditor={document:doc};return;}
    expect(cmd).toBe(add);nativeCalls++;groupName=arg.name;
    text=original.slice(0,-1)+','+JSON.stringify({...arg,apiKey:reference})+']';
    if(scenario==='edited model')text=text.replace('"id":"keep"','"id":"changed"');
    if(scenario==='edited comment')text=text.replace('keep this comment','user comment');
    if(scenario==='disk changed')writeFileSync(file,external);
    doc.isDirty=true;
   };
   const prompts:string[]=[];h.api.setConfirmForTest(async message=>{prompts.push(message);return true;});
   const set=s.data.set.bind(s.data);let failStore=scenario==='store failure';
   s.data.set=(key,value)=>{if(failStore&&key==='store.v2'&&value.providers[0].binding)throw Error('模拟绑定保存失败');return set(key,value);};
   const result=await h.api.dispatch({type:'apply',id:'p',ids:['a']});
   expect(nativeCalls).toBe(1);
   expect(savedTexts).toEqual(['group only','save false','resume after overwrite','changed reference','legacy group','store failure','auto overwrite','auto compare save','auto restart'].includes(scenario)?[text]:[]);
   const disk=readFileSync(file,'utf8'),provider=h.api.state().providers[0];
   if(scenario==='store failure'){
    expect(result.error).toContain('模拟绑定保存失败');expect(provider.binding).toBeUndefined();
    expect(require('../src/core/sync').decode(disk)[1].models.map((m:any)=>m.id)).toEqual(['a']);
    failStore=false;h.close();const retry=s.open();try{retry.api.setConfirmForTest(async()=>true);const next=await retry.api.dispatch({type:'apply',id:'p',ids:['a']});expect(next.error).toBeUndefined();expect(nativeCalls).toBe(1);expect(retry.api.state().providers[0].owned).toEqual(['a']);expect(readFileSync(file,'utf8')).toBe(disk);}finally{retry.close();}
   }else if(scenario==='legacy group'){
    expect(result.error).toBeUndefined();expect(prompts.some(m=>m.includes('未绑定的同名'))).toBe(true);
    const [preserved,old,created]=require('../src/core/sync').decode(disk);expect(preserved).toEqual(manual);expect(old).toEqual(legacy);expect(created.name).not.toBe(legacy.name);expect(created.models.map((m:any)=>m.id)).toEqual(['a']);
   }else if(scenario==='group only'){
    expect(result.error).toBeUndefined();expect(result.ok).toBe(true);
    const {decode}=require('../src/core/sync');
    expect(decode(savedTexts[0])[1].models).toEqual([]);
    const [preserved,created]=decode(disk);expect(preserved).toEqual(manual);expect(disk).toContain('// keep this comment');
    expect(created.models.map((m:any)=>m.id)).toEqual(['a']);expect(created.apiKey).toBe(reference);
    expect(provider.binding).toMatchObject({file,group:groupName,reference});expect(provider.owned).toEqual(['a']);
   }else{
    expect(result.ok).toBe(false);expect(doc.isDirty).toBe(true);
    expect(disk).toBe(scenario==='disk changed'?external:original);
    expect(provider.binding).toBeUndefined();expect(provider.owned).toEqual([]);
   }
   if(scenario.startsWith('auto ')){
    const calls=probe.requests.length,confirmed=prompts.length;
    if(scenario==='auto compare save'){notify(doc);await Bun.sleep(350);expect(readFileSync(file,'utf8')).toBe(original);expect(doc.isDirty).toBe(true);}
    if(scenario==='auto restart'){h.close();h=s.open();}
    const compared={name:'external',models:[{id:'keep-external'}]};
    const savedText=scenario==='auto compare save'?text.slice(0,-1)+','+JSON.stringify(compared)+']':text;
    writeFileSync(file,savedText);doc.isDirty=false;
    if(scenario==='auto overwrite'){fileChanged();fileChanged();}
    if(scenario==='auto compare save'){notify(doc);notify(doc);}
    for(let i=0;i<30&&!h.api.state().providers[0].binding;i++)await Bun.sleep(40);
    expect(h.api.state().providers[0].binding?.group).toBe(groupName);expect(nativeCalls).toBe(1);expect(probe.requests).toHaveLength(calls);expect(prompts).toHaveLength(confirmed);
    const [preserved,completed]=require('../src/core/sync').decode(readFileSync(file,'utf8'));expect(preserved).toEqual(manual);expect(completed.models.map((m:any)=>m.id)).toEqual(['a']);if(scenario==='auto compare save')expect(require('../src/core/sync').decode(readFileSync(file,'utf8'))[2]).toEqual(compared);
   }
   if(scenario==='resume after overwrite'||scenario==='changed reference'){
    const overwritten=scenario==='changed reference'?text.replace(reference,'${input:chat.lm.secret.changed}'):text;
    writeFileSync(file,overwritten);doc.isDirty=false;h.close();
    const retry=s.open();try{retry.api.setConfirmForTest(async()=>true);const next=await retry.api.dispatch({type:'apply',id:'p',ids:['a']});
     expect(nativeCalls).toBe(1);
     if(scenario==='changed reference'){expect(next.error).toContain('待完成模型组或文件已变化');expect(readFileSync(file,'utf8')).toBe(overwritten);}
     else{expect(next.error).toBeUndefined();const [preserved,completed]=require('../src/core/sync').decode(readFileSync(file,'utf8'));expect(preserved).toEqual(manual);expect(completed.apiKey).toBe(reference);expect(completed.models.map((m:any)=>m.id)).toEqual(['a']);expect(retry.api.state().providers[0].binding?.group).toBe(groupName);expect([...s.data].filter(([key,value])=>key.startsWith('pendingGroup.')&&value)).toEqual([]);expect(readFileSync(file,'utf8')).not.toContain('fake-local');}
    }finally{retry.close();}
   }
  }finally{probe.close();h.close();vs.workspace.onDidSaveTextDocument=originalSubscribe;vs.workspace.createFileSystemWatcher=originalWatcher;[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor,vs.workspace.textDocuments]=saved;rmSync(dir,{recursive:true,force:true});}
 });
}

for(const remoteName of [undefined,'ssh-remote'])test(`apply creates a named profile model file without changing default (${remoteName??'local'})`,async()=>{
 const vs=require('vscode'),s=setup(true),p=s.data.get('store.v2').providers[0],dir=mkdtempSync(join(tmpdir(),'gateway-ssh-')),base=join(dir,'chatLanguageModels.json'),profile=join(dir,'profiles','ssh'),target=join(profile,'chatLanguageModels.json');
 require('fs').mkdirSync(profile,{recursive:true});p.templateConfirmed=true;p.owned=['a'];p.binding.file=base;const probe=probeFixture(p);const original=JSON.stringify([{name:p.binding.group,vendor:'customendpoint',apiKey:p.binding.reference,models:[]}]);writeFileSync(base,original);
 const saved=[vs.env.remoteName,vs.commands.executeCommand,vs.commands.getCommands,vs.window.activeTextEditor,vs.workspace.textDocuments];const doc={uri:{scheme:'vscode-userdata',fsPath:target},isDirty:false,getText:()=>require('fs').existsSync(target)?readFileSync(target,'utf8'):''};let adds=0;
 vs.env.remoteName=remoteName;vs.workspace.textDocuments=[doc];vs.commands.getCommands=async()=>['workbench.action.openLanguageModelsJson','lm.addLanguageModelsProviderGroup'];vs.commands.executeCommand=async(cmd:string,arg:any)=>{if(cmd==='workbench.action.openLanguageModelsJson')vs.window.activeTextEditor={document:doc};else{adds++;writeFileSync(target,JSON.stringify([...JSON.parse(readFileSync(target,'utf8')),{...arg,apiKey:'${input:chat.lm.secret.ssh}'}]));}};
 let h=s.open();try{
  h.api.setConfirmForTest(async text=>{if(text.includes('将应用并添加'))doc.uri.fsPath=base;return true;});
  const moved=await h.api.dispatch({type:'apply',id:'p',ids:['a']});expect(moved.error).toContain('Profile 已改变');expect(require('fs').existsSync(target)).toBe(false);expect(readFileSync(base,'utf8')).toBe(original);doc.uri.fsPath=target;
  for(let i=0;i<2;i++){if(i){h.close();h=s.open();}h.api.setConfirmForTest(async()=>true);const r=await h.api.dispatch({type:'apply',id:'p',ids:['a']});expect(r.error).toBeUndefined();expect(readFileSync(base,'utf8')).toBe(original);expect(JSON.parse(readFileSync(target,'utf8'))[0].models[0].id).toBe('a');}expect(adds).toBe(1);const sshBytes=readFileSync(target,'utf8');vs.env.remoteName=undefined;doc.uri.fsPath=base;const back=await h.api.dispatch({type:'apply',id:'p',ids:['a']});expect(back.error).toBeUndefined();expect(adds).toBe(1);expect(readFileSync(target,'utf8')).toBe(sshBytes);expect(JSON.parse(readFileSync(base,'utf8'))[0].apiKey).toBe(p.binding.reference);}finally{probe.close();h.close();[vs.env.remoteName,vs.commands.executeCommand,vs.commands.getCommands,vs.window.activeTextEditor,vs.workspace.textDocuments]=saved;rmSync(dir,{recursive:true,force:true});}
});

test('model file discovery refuses SSH-authority documents without creating any local file',async()=>{
 const vs=require('vscode'),dir=mkdtempSync(join(tmpdir(),'gateway-remote-uri-')),file=join(dir,'chatLanguageModels.json'),saved=[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor];
 try{vs.commands.getCommands=async()=>['workbench.action.openLanguageModelsJson'];vs.commands.executeCommand=async()=>{};for(const scheme of ['vscode-remote','file']){vs.window.activeTextEditor={document:{uri:{scheme,authority:'ssh-remote+test',fsPath:file},isDirty:false,getText:()=>''}};await expect(require('../src/vscode/bridge').activeModelFile(true)).rejects.toThrow('未访问远程路径');expect(require('fs').existsSync(file)).toBe(false);}}finally{[vs.commands.getCommands,vs.commands.executeCommand,vs.window.activeTextEditor]=saved;rmSync(dir,{recursive:true,force:true});}
});


test('refresh replaces catalog; apply probes new models and only removes retired entries after confirmation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'gateway-catalog-')),file=join(dir,'chatLanguageModels.json'),s=setup(true),p=s.data.get('store.v2').providers[0];
 const model=(id:string)=>({id,name:id,source:'user-template'});
 p.binding.file=file;p.models=['a','b'].map(model);p.selected=['a','b'];p.owned=['a','b'];p.template={...DEFAULT_TEMPLATE,apiType:'chat-completions',toolCalling:false,vision:false,thinking:false};p.templateConfirmed=true;
 const read=()=>JSON.parse(readFileSync(file,'utf8'))[0].models.map((v:any)=>v.id).sort();
 writeFileSync(file,JSON.stringify([{name:'test',vendor:'customendpoint',apiKey:p.binding.reference,models:['a','b','manual'].map(id=>({id}))}]));
 let payload:any={data:[{id:'b'},{id:'c'},{id:'failed'}]};const probes:string[]=[];
 const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){if(req.method==='GET')return Response.json(payload);const b:any=await req.json();probes.push(b.model);return b.model==='failed'?new Response('',{status:404}):Response.json({choices:[{message:{content:'OK'}}]});}});
 p.baseUrl=`http://127.0.0.1:${server.port}/v1`;let h=s.open();
 try{
  expect((await h.api.dispatch({type:'refresh',id:'p'})).ok).toBe(true);expect(h.api.state().providers[0].models.map(m=>m.id)).toEqual(['b','c','failed']);expect(read()).toEqual(['a','b','manual']);
  h.close();h=s.open();
  h.api.setConfirmForTest(async()=>false);expect((await h.api.dispatch({type:'apply',id:'p',ids:['b']})).ok).toBe(true);expect(read()).toEqual(['a','b','manual']);
  expect((await h.api.dispatch({type:'apply',id:'p',ids:['c']})).ok).toBe(true);expect(probes).toEqual([]);expect(read()).toEqual(['a','b','manual']);
  const previews:string[]=[];h.api.setConfirmForTest(async text=>{previews.push(text);return true;});
  expect((await h.api.dispatch({type:'apply',id:'p',ids:['b','c','failed']})).ok).toBe(true);
  expect(new Set(probes)).toEqual(new Set(['c','failed']));expect(previews.at(-1)).toContain('移除以下不在最新网关目录中的模型：a');expect(previews.at(-1)).toContain('failed');expect(read()).toEqual(['b','c','manual']);
  payload={data:[],has_more:true};expect((await h.api.dispatch({type:'refresh',id:'p'})).ok).toBe(false);expect(h.api.state().providers[0].models).toHaveLength(3);expect(read()).toEqual(['b','c','manual']);
  payload={data:[]};expect((await h.api.dispatch({type:'refresh',id:'p'})).ok).toBe(true);expect(h.api.state().providers[0].models).toEqual([]);expect(read()).toEqual(['b','c','manual']);
  expect((await h.api.dispatch({type:'apply',id:'p',ids:[]})).ok).toBe(true);expect(read()).toEqual(['manual']);
 }finally{h.close();server.stop(true);rmSync(dir,{recursive:true,force:true});}
});
