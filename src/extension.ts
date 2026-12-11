import './core/runtime';
import {migrate} from './vscode/migrate';
import {legacyId} from './core/migration';
import * as vscode from 'vscode';
import {dirname,basename} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {decode} from './core/sync';
import {emptyModelFile} from './core/recovery';
import {createHash,randomUUID} from 'node:crypto';
import {fetchGatewayModels,errorText} from './core/gateway';
import {normalizeBaseUrl,validateCapabilities,DEFAULT_TEMPLATE,copilotModel,effectiveCapabilities,validId,gatewayLimits,withGatewayLimits} from './core/models';
import {Provider,Store,PendingGroup,ApprovedGroup} from './vscode/storage';
import {GroupJournal,applyProvider,removeProviderModels,rebuild,recoverForApply,activeModelFile} from './vscode/bridge';
import {snapshotFromUri,scopedProviders,profileEntry,applyProfileEntry,rememberProfile,sameProfile,ProfileSnapshot} from './core/profile';
import {probeCount,FullResult} from './core/probe';
import {runProbeBatch,BatchProgress} from './core/probe-runner';
import {runDetection,DetectionProgress,DetectionResult} from './core/detection-runner';
import {DEFAULT_PREFERENCES,ProbePreferences,validatePreferences} from './core/probe-preferences';
import {compareProtocols,recommendedCapabilities,ProtocolComparison} from './core/protocol-selection';
import {prepareApplication} from './core/application';
import {renderPage} from './webview';
export function activate(context:vscode.ExtensionContext){
 let feedback:{message:string;error:boolean}|undefined;
 let panel:vscode.WebviewPanel|undefined;let store:Store={providers:[]};let busy=false;let cancel:AbortController|undefined;
 const detections:Record<string,Record<string,DetectionResult>>={};
 const comparisons:Record<string,Record<string,ProtocolComparison>>={};
 const results:Record<string,Record<string,FullResult>>={};const output=vscode.window.createOutputChannel('Copilot Gateway Sync');
 let progress:(BatchProgress&Partial<DetectionProgress>&{providerId:string;timeoutMs:number})|undefined;let operation:{label:string;startedAt:number}|undefined;
 const preferences=()=>validatePreferences(context.globalState.get<Partial<ProbePreferences>>('probePreferences')??{});
 const state=()=>panel?.webview.postMessage({type:'state',version:context.extension.packageJSON.version,...store,results,comparisons,detections,feedback,detecting:!!cancel,busy,progress,operation,preferences:preferences()});
 const stage=(label:string)=>{operation={label,startedAt:Date.now()};panel?.webview.postMessage({type:'operation',operation});};
 const persist=async()=>{await context.globalState.update('store.v2',store);};
 const find=(id:any)=>{if(typeof id!=='string')throw Error('供应商ID无效');const p=store.providers.find(p=>p.id===id);if(!p)throw Error('请先保存供应商');return p;};
 const keyFor=async(p:Provider)=>{const k=await context.secrets.get(p.keySlot??'key.'+p.id);if(!k)throw Error('缺少API Key，请重新填写');return k;};
 let confirmHook:undefined|((text:string)=>Promise<boolean>);
 const requested=async(text:string)=>confirmHook?confirmHook(text):await vscode.window.showWarningMessage(text,{modal:true},'继续')==='继续';
 const withProgress=async<T>(title:string,task:(reporter:any,token:any)=>Promise<T>):Promise<T>=>{const fn=(vscode.window as any).withProgress;if(typeof fn!=='function')return task({report(){}},{isCancellationRequested:false,onCancellationRequested:()=>({dispose(){}})});const loc=(vscode.ProgressLocation as any)?.Notification??(vscode.ProgressLocation as any)?.Window??15;return fn.call(vscode.window,{location:loc,title,cancellable:true},task);};
 const currentProfile=async(create=false)=>snapshotFromUri({scheme:'file',fsPath:await activeModelFile(create)});
 let verifiedFile:string|undefined;
 const profileScoped=(p:Provider,snapshot:ProfileSnapshot):Provider=>{
  if(sameProfile(p.binding,snapshot))return p;
  if(!p.binding&&!p.profileBindings)return p;
  const profiles={...p.profileBindings};if(p.binding)profiles[snapshotFromUri({scheme:'file',fsPath:p.binding.file}).key]=profileEntry(p);
  return applyProfileEntry({...p,profileBindings:profiles},profiles[snapshot.key]);
 };
 const sync=async(p:Provider,targetFile?:string,journal?:GroupJournal)=>{
  if(p.binding&&(targetFile?targetFile!==p.binding.file:((vscode.env?.remoteName||p.profileBindings)&&verifiedFile!==p.binding.file)))throw Error('当前 Profile 尚未确认目标文件，请在当前窗口点击“应用”重试');
  if(!p.selected.length&&!p.binding)return {...p,syncError:undefined};
  const chosen=p.selected.map(id=>{const m=[...p.models,...(p.archivedModels??[])].find(m=>m.id===id);if(!m)throw Error('所选模型缺少缓存，请刷新列表');return copilotModel(p.baseUrl,m,p.template,p.overrides[id]);});
  stage('正在写入 Copilot 模型配置');
  return {...await applyProvider(p,await keyFor(p),chosen,undefined,targetFile,journal),syncError:undefined};
 };
 const replace=async(p:Provider)=>{const next={...store,providers:store.providers.map(e=>e.id===p.id?p:e)};await context.globalState.update('store.v2',next);store=next;};
 const journalKeyFor=(p:Provider,profileKey:string)=>'pendingGroup.'+JSON.stringify([p.id,profileKey,p.baseUrl,p.keySlot??'']);
 const approvalSource=(p:Provider)=>createHash('sha256').update(JSON.stringify([p.baseUrl,p.keySlot,p.template,p.overrides,p.models,p.archivedModels,p.binding,p.selected,p.owned,p.profileBindings,p.rotation,p.importDraft])).digest('hex');
 const finishProfile=async(updated:Provider,snapshot:ProfileSnapshot,key:string)=>{
  const bound=rememberProfile(updated,snapshot);
  await replace({...bound,profileBindings:{...bound.profileBindings,[snapshot.key]:profileEntry(bound)}});
  if(context.globalState.get(key))await context.globalState.update(key,undefined);
  verifiedFile=snapshot.file;
 };
 const invalidate=(id:string)=>{delete results[id];delete comparisons[id];delete detections[id];if(progress?.providerId===id)progress=undefined;};
 const cleanup=async(p:Provider)=>{const old=p.rotation!.candidate;await removeProviderModels(old);await context.secrets.delete(old.keySlot??'key.'+old.id);await replace({...p,rotation:undefined,syncError:undefined});};
 const finishRotation=async(old:Provider)=>{
  const r=old.rotation!;let candidate=r.candidate;
  if(r.phase==='cleanup'){await cleanup(old);return;}
  const key=await keyFor(candidate);
  if(r.phase==='prepare'&&(old.binding||r.file)){
   candidate=await applyProvider(candidate,key,[],{file:r.file??old.binding!.file,group:r.group});
   await replace({...old,rotation:{...r,phase:'bound',candidate}});
  }
  if(candidate.binding){const wanted=candidate.selected.map(id=>copilotModel(candidate.baseUrl,candidate.models.find(m=>m.id===id)!,candidate.template,candidate.overrides[id]));candidate=await applyProvider(candidate,key,wanted);}
  const committed:Provider={...candidate,syncError:'新连接已启用；旧连接清理待完成',rotation:{...r,phase:'cleanup',candidate:{...old,rotation:undefined}}};
  await replace(committed);invalidate(old.id);await cleanup(committed);
 };
 const saveLocal=async(p:Provider)=>{await replace({...p,syncError:p.selected.length||p.binding?'本地已保存，等待同步':undefined});try{await replace(await sync(p));}catch(e){const message='本地已保存，Copilot未同步：'+errorText(e);await replace({...p,syncError:message});throw Error(message);}};
 const missingIds=(p:Provider)=>p.catalogDelta?[...new Set([...p.selected,...p.owned])].filter(id=>!p.models.some(m=>m.id===id)):[];
 const withArchived=(p:Provider)=>({...p,models:[...p.models,...(p.archivedModels??[])]});
 const refresh=async(p:Provider,interactive=false)=>{
  stage('正在连接网关并获取模型列表');
  let remote:Provider['models'];
  try{remote=await fetchGatewayModels(p.baseUrl,await keyFor(p),'models',undefined,true);}catch(e){await replace({...p,error:errorText(e)});throw e;}
  const live=new Set(remote.map(m=>m.id)),previous=new Set(p.models.map(m=>m.id));
  const relevant=new Set([p,...Object.values(p.profileBindings??{})].flatMap(entry=>[...entry.selected,...entry.owned]));
  const archivedModels=withArchived(p).models.filter(m=>!live.has(m.id)&&relevant.has(m.id));
  const catalogDelta={added:remote.filter(m=>!previous.has(m.id)).map(m=>m.id),removed:p.models.filter(m=>!live.has(m.id)).map(m=>m.id)};
  for(const id of catalogDelta.removed){delete results[p.id]?.[id];delete comparisons[p.id]?.[id];delete detections[p.id]?.[id];}
  p={...p,models:remote,archivedModels,catalogDelta,lastRefresh:new Date().toISOString(),error:undefined};await replace(p);
  const pending=[...relevant].filter(id=>!live.has(id));
  if(interactive)feedback={message:`同步完成：${remote.length?`可用模型 ${remote.length} 个`:'网关目录为空'}。${catalogDelta.added.length?' 新增：'+catalogDelta.added.join('、')+'。':''}${catalogDelta.removed.length?' 已不在目录：'+catalogDelta.removed.join('、')+'。':''}${pending.length?' 已应用清单有待移除项，点击“应用”查看并确认。':''}`,error:false};
  // A background refresh is never authorization to remove a model.
  if(!missingIds(p).length&&(!p.binding||verifiedFile===p.binding.file))try{await replace(await sync(p));}catch(e){await replace({...p,syncError:errorText(e)});throw e;}
 };
 const detectModels=async(p:Provider,models:Provider['models'],pref:ProbePreferences)=>{
    await context.globalState.update('probePreferences',pref);
    const targets=models.map(model=>({model,capabilities:effectiveCapabilities(model,p.template,p.overrides[model.id])})),maximum=targets.reduce((n,t)=>n+6+probeCount(t.capabilities),0);
    if(!(await requested(`检测${models.length}个模型，最多${maximum}次请求（按需回退协议，复用本轮结果）。全局${pref.concurrency}/同模型${pref.perModelConcurrency}并发，超时${pref.timeoutSeconds}秒；常规128/推理1024输出token，可能计费。高并发可能触发限流，不自动重试。继续？`)))return false;
    const controller=new AbortController();cancel=controller;state();const key=await keyFor(p);operation=undefined;detections[p.id]??={};comparisons[p.id]??={};results[p.id]??={};
    await withProgress('统一模型检测',async(reporter,token)=>{const sub=token.onCancellationRequested(()=>controller.abort());let timer:ReturnType<typeof setTimeout>|undefined,last=0,previous=0;const pending:Record<string,DetectionResult>={};
     const push=()=>{clearTimeout(timer);timer=undefined;last=Date.now();panel?.webview.postMessage({type:'detectionProgress',providerId:p.id,progress,patch:{...pending}});for(const id of Object.keys(pending))delete pending[id];const x=progress as DetectionProgress;const percent=x.total?(x.completed+x.skipped+x.omitted)/x.total*100:0;reporter.report({increment:Math.max(0,percent-previous),message:`已检测${x.completed}，省略${x.omitted}，跳过${x.skipped}，运行${x.running.length}`});previous=percent;};
     try{await runDetection(p.baseUrl,key,targets,pref,controller.signal,(update,patch)=>{progress={...update,providerId:p.id,timeoutMs:pref.timeoutSeconds*1000};for(const[id,r]of Object.entries(patch)){detections[p.id][id]=r;comparisons[p.id][id]=r.comparison;if(r.full.protocol===r.capabilities.apiType)results[p.id][id]=r.full;else delete results[p.id][id];pending[id]=r;}if(update.finishedAt||Date.now()-last>=100)push();else timer??=setTimeout(push,100-(Date.now()-last));});}finally{clearTimeout(timer);sub.dispose();}
    });
    cancel=undefined;state();return !controller.signal.aborted;
 };
 const dispatch=async(m:any)=>{
  if(!m||typeof m.type!=='string')throw Error('请求格式无效');
  if(m.type==='load'){state();return;}
  if(m.type==='cancel'){cancel?.abort();return;}
  if(m.type==='selectProvider'&&!busy){find(m.id);store.activeId=m.id;await persist();state();return;}
  if(busy)throw Error('操作进行中，请稍候');busy=true;feedback=undefined;operation={label:'正在处理',startedAt:Date.now()};state();
  try{
   if(m.type==='migrate'){await migrate(context,()=>store,async p=>{const next={...store,providers:[...store.providers,p]};await context.globalState.update('store.v2',next);store=next;},async(p,key)=>{await replace(p);await context.secrets.store(p.rotation!.slot,key);await finishRotation(p);},replace);return;}
   if(m.type==='rebuild'){const done=await rebuild(file=>store.providers.map(p=>withArchived(profileScoped(p,snapshotFromUri({scheme:'file',fsPath:file})))),requested);feedback={message:done?'已重建 Copilot 配置':'已取消重建',error:false};return;}
   if(m.id&&find(m.id).importDraft&&!['recover','deleteProvider'].includes(m.type))throw Error('请通过迁移命令继续，或删除未绑定草稿');
   if(m.id&&find(m.id).rotation&&m.type!=='recover')throw Error('切换待处理：请运行命令 Copilot: 恢复未完成的网关切换');
   if(m.type==='recover'){
    const p=find(m.id),r=p.rotation;if(!r)return;
    if(m.abandon&&r.phase!=='cleanup'&&await requested(`尚未提交，放弃本次切换？未登记的组 ${r.group} 需手动核对，不会按名称删除。`)){
     if(r.candidate.binding)await removeProviderModels(r.candidate);await context.secrets.delete(r.slot);await replace({...p,rotation:undefined,syncError:undefined});return;
    }
    if(m.abandon)return;
    await finishRotation(p);feedback={message:'切换和清理已完成',error:false};return;
   }
   if(m.type==='new'){store.activeId=undefined;state();return;}
   if(m.type==='save'){
    const old=m.id?find(m.id):undefined;const baseUrl=normalizeBaseUrl(m.baseUrl);
    if(typeof m.name!=='string'||!m.name.trim()||m.name.length>100)throw Error('供应商名称不能为空，最多100字符');
    const inputKey=typeof m.apiKey==='string'?m.apiKey.trim():'';const key=inputKey|| (old&&normalizeBaseUrl(old.baseUrl)===baseUrl?await keyFor(old):'');
    if(!key||/[^\x21-\x7e]/.test(key))throw Error('请输入有效Key，不要包含空格、中文或Bearer前缀');
    const rotating=!!old&&(baseUrl!==normalizeBaseUrl(old.baseUrl)||!!inputKey&&inputKey!==await context.secrets.get(old.keySlot??'key.'+old.id));
    if((rotating||baseUrl.startsWith('http:')&&(!old?.httpApproved||old.baseUrl!==baseUrl))&&!(await requested(`将凭据发送至 ${baseUrl}/models 验证。${baseUrl.startsWith('http:')?'HTTP 会明文传输 Key。':''}继续？`)))throw Error('已取消；原连接未修改');
    const template=validateCapabilities(m.template);const source='models' as const;
    stage('正在连接网关并获取模型列表');
    const models=await fetchGatewayModels(baseUrl,key,source);
    const p:Provider={...(old??{id:randomUUID(),selected:[],owned:[],overrides:{}}),name:m.name.trim(),baseUrl,source,providerId:undefined,automatic:!!m.automatic,interval:Math.max(5,Math.min(1440,Number(m.interval)||60)),httpApproved:baseUrl.startsWith('http:'),template,templateConfirmed:!!m.templateConfirmed,models,lastRefresh:new Date().toISOString(),error:undefined};
    const missing=p.selected.filter(id=>!models.some(x=>x.id===id));if(missing.length)throw Error('未保存：网关缺少已选模型，请先核对并调整选择：'+missing.join('、'));
    if(old&&rotating){
     const token=randomUUID(),slot='rotation.'+token;
     const pending:Provider={...old,syncError:'旧连接仍有效；切换待处理，请运行“恢复未完成的网关切换”',rotation:{slot,group:'Gateway Sync · '+token,phase:'prepare',candidate:{...p,keySlot:slot,binding:undefined,owned:[],syncError:undefined}}};
     await replace(pending);
     try{await context.secrets.store(slot,key);await finishRotation(pending);}catch(e){throw Error((find(old.id).rotation?.phase==='cleanup'?'新连接已启用；清理待重试':'旧连接仍有效；切换未提交')+'。运行恢复命令。'+errorText(e));}
    }else{
     const updated=old?.binding?await applyProvider(p,key,p.selected.map(id=>copilotModel(baseUrl,models.find(x=>x.id===id)!,template,p.overrides[id]))):p;
     if(!old)await context.secrets.store('key.'+p.id,key);
     const next={...store,providers:old?store.providers.map(x=>x.id===p.id?{...updated,syncError:undefined}:x):[...store.providers,updated],activeId:p.id};await context.globalState.update('store.v2',next);store=next;
    }
    invalidate(p.id);feedback={message:`已保存并验证 ${baseUrl}（模型列表）`,error:false};
   }else if(m.type==='deleteProvider'){
    const p=find(m.id);
    if(!(await requested(`删除供应商“${p.name}”？将停止自动刷新，移除本扩展管理的${p.owned.length}个Copilot模型（当前选择${p.selected.length}个），删除本扩展保存的API Key和供应商记录。其他供应商及手动模型不变；清理后为空的绑定管理组及其apiKey配置引用将删除，仍有手动模型的组保留引用。Copilot密钥库中的独立凭据不由本扩展删除。此操作不可撤销。`))){feedback={message:'已取消删除供应商',error:false};return;}
    let phase='尚未修改';
    try{
     await replace({...p,automatic:false});phase='已停止自动刷新，尚未清理模型';stage('正在清理本扩展管理的模型');
     const cleanup=await removeProviderModels(p);phase='已清理管理模型及可删除的空组，尚未删除本扩展API Key';
     await replace({...p,automatic:false,selected:[],owned:[],syncError:undefined});
     await context.secrets.delete(p.keySlot??'key.'+p.id);phase='已清理模型及本扩展API Key，尚未删除供应商记录';
     const providers=store.providers.filter(x=>x.id!==p.id),next={...store,providers,activeId:store.activeId===p.id?providers[0]?.id:store.activeId};
     await context.globalState.update('store.v2',next);store=next;
     delete results[p.id];delete comparisons[p.id];delete detections[p.id];if(progress?.providerId===p.id)progress=undefined;
     feedback={message:`已删除供应商“${p.name}”及本扩展API Key，自动刷新已停止。${cleanup.groupRemoved?'Copilot空管理组及apiKey配置引用已删除。':cleanup.reason??''}`,error:false};
    }catch(e){throw Error(`删除未完成：${phase}。供应商记录保留，可排除问题后重试删除。${errorText(e)}`);}
   }else if(m.type==='refresh'){await refresh(find(m.id),true);}
   else if(m.type==='selection'){
    const p=find(m.id);if(!Array.isArray(m.ids)||!m.ids.every(validId))throw Error('模型选择格式无效');const ids=[...new Set<string>([...m.ids,...missingIds(p).filter(id=>p.selected.includes(id))])];if(m.ids.some((id:string)=>!p.models.some(x=>x.id===id)))throw Error('模型不在缓存列表中');
    if(ids.length===0&&p.selected.length&&!(await requested('将从Copilot移除本扩展已添加的全部模型，继续？')))throw Error('已取消');
    if(m.ids.some((id:string)=>!p.models.find(x=>x.id===id)?.capabilities&&!p.overrides[id])&&!p.templateConfirmed)throw Error('请先在连接设置中确认能力模板（这些参数不是网关实测结果）');
    const updated=await sync({...p,selected:ids});await replace(updated);
   }else if(m.type==='saveTemplate'){
    const p=find(m.id),template=validateCapabilities(m.template);delete results[p.id];await saveLocal({...p,template,templateConfirmed:!!m.templateConfirmed});
   }else if(m.type==='retrySync'){await saveLocal(find(m.id));}
   else if(m.type==='configure'){
    const p=find(m.id);if(!validId(m.modelId)||!p.models.some(x=>x.id===m.modelId))throw Error('无效模型');const c=validateCapabilities(m.capabilities);delete results[p.id]?.[m.modelId];await saveLocal({...p,overrides:{...p.overrides,[m.modelId]:c}});
   }else if(m.type==='applyVerified'){
    const p=find(m.id);const model=p.models.find(x=>x.id===m.modelId);const r=results[p.id]?.[m.modelId];if(!model||!r)throw Error('请先完成能力检测');
    const c=effectiveCapabilities(model,p.template,p.overrides[model.id]);const verified={...c,toolCalling:c.toolCalling||r.items.tools?.status==='success',vision:c.vision||r.items.image?.status==='success'};
    if(!(await requested('仅将已通过的工具/图片能力设为启用，未确认项保留原值；推理档位通过仅说明请求被接受，不自动宣称支持。继续？')))return;
    await replace(await sync({...p,overrides:{...p.overrides,[model.id]:verified}}));
   }else if(m.type==='restoreLimits'){
    const p=find(m.id),model=p.models.find(x=>x.id===m.modelId);if(!model)throw Error('模型不存在');const limits=model.capabilities??model.limits;if(!limits)throw Error('网关未提供最大限制，不能自动恢复');
    const c=effectiveCapabilities(model,p.template,p.overrides[model.id]);const next=withGatewayLimits(model,c);
    delete results[p.id]?.[model.id];await saveLocal({...p,overrides:{...p.overrides,[model.id]:next}});
   }else if(m.type==='maximizeLimits'){
    const p=find(m.id),overrides={...p.overrides},applied:string[]=[],skipped:string[]=[],preview:string[]=[];
    for(const model of p.models){if(!gatewayLimits(model)){skipped.push(model.id+'（上限未知）');continue;}try{const c=withGatewayLimits(model,p.overrides[model.id]??model.capabilities??p.template);overrides[model.id]=c;applied.push(model.id);preview.push(`${model.id}: 上下文 ${c.contextWindow} / 输入 ${c.maxInputTokens??'未知'} / 输出 ${c.maxOutputTokens}`);}catch{skipped.push(model.id+'（元数据组合无效，保留原值）');}}
    if(!applied.length)throw Error('没有可应用的网关上限。'+skipped.join('、'));
    if(!(await requested(`对当前供应商${applied.length}个模型应用网关声明上限（非实测），只替换网关已提供字段，覆盖对应手动限制。\n${preview.join('\n')}\n保留${skipped.length}项：${skipped.join('、')||'无'}。继续？`)))throw Error('已取消');
    delete results[p.id];await saveLocal({...p,overrides});
   }else if(m.type==='detect'){
    const p=find(m.id),models=p.models.filter(x=>Array.isArray(m.ids)&&m.ids.includes(x.id));if(!models.length)throw Error('未选择模型');await detectModels(p,models,validatePreferences(m.preferences??preferences()));
   }else if(m.type==='apply'||m.type==='remove'){
    const p=find(m.id);if(!Array.isArray(m.ids)||!m.ids.every(validId))throw Error('模型选择格式无效');const ids=p.models.filter(x=>m.ids.includes(x.id)).map(x=>x.id);if(!ids.length&&(m.type==='remove'||m.single||!p.catalogDelta))throw Error('筛选范围为空');
    if(m.type==='remove'){const removed=p.selected.filter(id=>ids.includes(id));if(!removed.length)return;if(!(await requested(`从Copilot移除筛选范围${removed.length}个模型：${removed.join('、')}？`)))return;await saveLocal({...p,selected:p.selected.filter(id=>!ids.includes(id))});}
    else{
     const commands=await vscode.commands.getCommands?.(true);
     const snapshot=commands?.includes('workbench.action.openLanguageModelsJson')?await currentProfile():undefined;
     if(!snapshot&&(commands||vscode.env?.remoteName||p.profileBindings))throw Error('当前 VS Code 缺少模型配置命令，未应用');
     const scoped=snapshot?profileScoped(p,snapshot):p;
     const file=snapshot?.file??scoped.binding?.file;
     const needsRecovery=()=>!!file&&(!existsSync(file)||emptyModelFile(readFileSync(file,'utf8')));
     const rebuilding=needsRecovery();
     const removed=m.single||scoped.error?[]:missingIds(scoped);
     const targets=[...new Set([...ids,...(rebuilding?scoped.selected.filter(id=>p.models.some(model=>model.id===id)):[])])];
     const required=new Set(targets.filter(id=>rebuilding||!scoped.selected.includes(id)));
     const pending=p.models.filter(model=>{if(!required.has(model.id))return false;const r=detections[p.id]?.[model.id];const matches=r?.baseUrl===p.baseUrl&&JSON.stringify(r.capabilities)===JSON.stringify(effectiveCapabilities(model,p.template,p.overrides[model.id]));return !matches||(!r?.complete&&!(progress?.providerId===p.id&&progress.reason?.includes('限流')));});
     if(pending.length&&!await detectModels(p,pending,validatePreferences(m.preferences??preferences()))){feedback={message:'已取消检测和应用，未修改 Copilot 配置',error:false};return;}
     if(snapshot&&(await currentProfile()).key!==snapshot.key)throw Error('检测期间当前 Profile 已改变，请在目标窗口重新应用');
     const current=find(p.id);if(current!==p)throw Error('检测期间供应商配置已改变，请重新应用');
     const {overrides,applied,skipped,preview}=prepareApplication(scoped,targets,detections[p.id],required);
     if(!applied.length&&!removed.length)throw Error('没有可应用的模型。\n'+skipped.join('\n'));
     if(!(await requested(`若当前模型配置为空，将先备份并恢复本地受管组（不恢复手写条目）。\n将应用并添加${applied.length}个模型，跳过${skipped.length}个；保留用户上限，只启用正向验证能力。\n${preview.join('\n')}\n${removed.length?'将从当前 Copilot 配置移除以下不在最新网关目录中的模型：'+removed.join('、')+'\n':''}${skipped.length?'跳过原因：\n'+skipped.join('\n'):''}\n继续？`))){feedback={message:'已取消应用，未修改配置',error:false};return;}
     if(snapshot&&(await currentProfile()).key!==snapshot.key)throw Error('当前 Profile 已改变，请重新应用');
     if(needsRecovery()!==rebuilding)throw Error('模型配置已变化，请重新应用');
     const targetFile=snapshot?.file;
     if(targetFile)await activeModelFile(true,targetFile);
     const selected=[...new Set([...scoped.selected.filter(id=>!removed.includes(id)&&(!rebuilding||!required.has(id)||applied.includes(id))),...applied])];
     const restoreScoped=rebuilding?{...scoped,selected:scoped.selected.filter(id=>selected.includes(id)),owned:scoped.owned.filter(id=>selected.includes(id))}:scoped;
     const restored=await recoverForApply(scoped,()=>store.providers.map(other=>withArchived(other.id===p.id?restoreScoped:snapshot?profileScoped(other,snapshot):other)),targetFile);
     const next={...scoped,overrides,selected};
     try{if(!snapshot&&!removed.length)await saveLocal(next);else if(!snapshot)await replace(await sync(next));else{const journalKey=journalKeyFor(p,snapshot.key);
       const pending=context.globalState.get<PendingGroup>(journalKey);
       const approved:ApprovedGroup={providerId:p.id,profileKey:snapshot.key,source:approvalSource(p),selected,overrides};
       const journal=next.binding?undefined:{pending,save:async(value:PendingGroup)=>{await context.globalState.update(journalKey,{...value,approved});watchPending(value.file);queueResume(value.file);},confirmLegacy:()=>requested('发现未绑定的同名模型组，可能是旧版未写完的组。保留原组，并为当前供应商新建独立的安全组，继续？')};
       await finishProfile(await sync(next,targetFile,journal),snapshot,journalKey);}}catch(err){if(restored)throw Error('配置已重建，但应用失败：'+errorText(err));throw err;}
     for(const id of applied){const r=detections[p.id]?.[id];if(r&&JSON.stringify(r.capabilities)!==JSON.stringify(overrides[id])){delete results[p.id]?.[id];delete detections[p.id]?.[id];delete comparisons[p.id]?.[id];}}
     feedback={message:`${restored?'已从本地记录重建配置；':''}已应用${applied.length}个模型；移除${removed.length}个；跳过${skipped.length}个。${skipped.length?'\n'+skipped.join('\n'):''}`,error:false};
    }
   }else if(m.type==='probePreferences'){
    await context.globalState.update('probePreferences',validatePreferences({concurrency:m.concurrency,timeoutSeconds:m.timeoutSeconds,...(m.perModelConcurrency!==undefined?{perModelConcurrency:m.perModelConcurrency}:{}),...(m.forceAllProtocols!==undefined?{forceAllProtocols:m.forceAllProtocols}:{})}));
   }else if(m.type==='applyProtocol'){
    const p=find(m.id),ids=Array.isArray(m.ids)?m.ids:[],overrides={...p.overrides},changes:string[]=[];
    for(const id of [...new Set<string>(ids)]){const model=p.models.find(x=>x.id===id),comparison=comparisons[p.id]?.[id];if(!model||!comparison)throw Error('请先完成协议比较');const c=effectiveCapabilities(model,p.template,p.overrides[id]);overrides[id]=recommendedCapabilities(comparison,c,p.baseUrl);changes.push(`${id}: ${c.apiType} → ${overrides[id].apiType}`);}
    if(!changes.length)throw Error('未选择推荐');if(!(await requested('仅更改API协议，保留上限及能力；推理档位未比较。\n'+changes.join('\n')+'\n应用到本地并同步已添加模型？')))return;
    for(const id of ids)delete results[p.id]?.[id];await saveLocal({...p,overrides});
   }else if(m.type==='probe'||m.type==='compareProtocols'){
    const comparing=m.type==='compareProtocols';
    const p=find(m.id);const ids=Array.isArray(m.ids)?m.ids:[];const models=p.models.filter(x=>ids.includes(x.id));if(!models.length)throw Error('未选择检测模型');
    const estimate=comparing?models.length*9:models.reduce((n,model)=>n+probeCount(effectiveCapabilities(model,p.template,p.overrides[model.id])),0);
    const pref=preferences();
    if(!(await requested(`${comparing?'三协议比较（文本/工具/图片，不比较推理）':'完整检测'}${models.length}个模型，最多${estimate}次请求；全局并发${pref.concurrency}、同模型跨协议最多2项，单项超时${pref.timeoutSeconds}秒。${comparing?'每项最多128':'常规128/推理1024'}输出token预算，可能计费，无自动重试。${pref.timeoutSeconds===15?'15秒可能过短，超时不代表不支持。':''}继续？`)))return;
    cancel=new AbortController();state();const key=await keyFor(p);results[p.id]??={};comparisons[p.id]??={};operation=undefined;
    await withProgress('网关模型能力检测',async(reporter,token)=>{
     const subscription=token.onCancellationRequested(()=>cancel?.abort());let previous=0,lastPush=0,pushTimer:ReturnType<typeof setTimeout>|undefined;
     const pending=new Map<string,FullResult>();
     const push=()=>{clearTimeout(pushTimer);pushTimer=undefined;lastPush=Date.now();panel?.webview.postMessage({type:comparing?'protocolProgress':'probeProgress',progress,providerId:p.id,patch:comparing?Object.fromEntries([...pending.keys()].map(id=>[id,comparisons[p.id][id]])):Object.fromEntries(pending)});pending.clear();};
     try{
      await runProbeBatch(p.baseUrl,key,models.map(model=>({model,capabilities:effectiveCapabilities(model,p.template,p.overrides[model.id])})),{protocolComparison:comparing,concurrency:pref.concurrency,timeoutMs:pref.timeoutSeconds*1000,signal:cancel!.signal,onUpdate:(update,batch,changed)=>{
       progress={...update,providerId:p.id,timeoutMs:pref.timeoutSeconds*1000};if(comparing){for(const [id,r]of Object.entries(batch)){const model=models.find(x=>x.id===id)!;comparisons[p.id][id]=compareProtocols(r,effectiveCapabilities(model,p.template,p.overrides[id]),p.baseUrl,!!update.finishedAt&&!update.reason);}}else Object.assign(results[p.id],batch);
       if(changed)pending.set(changed,batch[changed]);else for(const [id,r]of Object.entries(batch))pending.set(id,r);
       const percent=update.total?(update.completed+update.skipped)/update.total*100:0;
       reporter.report({increment:Math.max(0,percent-previous),message:`完成 ${update.completed}/${update.total}，跳过 ${update.skipped}，运行 ${update.running.length} · ${update.reason??'检测中'}`});previous=percent;
       if(update.finishedAt||Date.now()-lastPush>=100)push();else pushTimer??=setTimeout(push,100-(Date.now()-lastPush));
      }});
     }finally{subscription.dispose();push();}
    });
   }else if(m.type==='openConfig'){const p=find(m.id);if(p.binding)await vscode.window.showTextDocument(vscode.Uri.file(p.binding.file));}
   else if(m.type==='logs'){output.show();}
   else throw Error('未知操作');
  }finally{busy=false;operation=undefined;cancel=undefined;state();}
 };
 const safe=async(m:any)=>{let response:{ok:boolean;error?:string};try{await dispatch(m);response={ok:true};}catch(e){const message=errorText(e);feedback={message,error:true};output.appendLine(new Date().toISOString()+' '+message);panel?.webview.postMessage({type:'error',message,requestId:m?.requestId});response={ok:false,error:message};}if(m?.requestId)panel?.webview.postMessage({type:'actionResult',requestId:m.requestId,...response});return response;};
 const open=async()=>{
  if(panel){panel.reveal();return;}
  panel=vscode.window.createWebviewPanel('gatewaySync','网关模型管理',vscode.ViewColumn.One,{enableScripts:true,retainContextWhenHidden:true,localResourceRoots:[vscode.Uri.joinPath(context.extensionUri,'media')]});
  panel.webview.html=renderPage(panel.webview,context.extensionUri);
  panel.onDidDispose(()=>panel=undefined,undefined,context.subscriptions);panel.webview.onDidReceiveMessage(m=>void safe(m),undefined,context.subscriptions);
 };
 // Register before reading persistent state or starting any network activity.
 const oldExtension=vscode.extensions?.getExtension(legacyId);const competing=!!oldExtension&&oldExtension.packageJSON.gatewayMigrationSchema!==1;context.subscriptions.push(output);
 if(!competing)context.subscriptions.push(vscode.commands.registerCommand('gatewaySync.open',open),vscode.commands.registerCommand('gatewaySync.sync',()=>{const p=store.providers.find(x=>x.id===store.activeId);return p?safe({type:'refresh',id:p.id}):open();}));
 store=context.globalState.get<Store>('store.v2')??{providers:[]};store={...store,providers:store.providers.map(p=>({...p,source:'models',providerId:undefined}))};
 context.subscriptions.push(vscode.commands.registerCommand('jiangyx.gatewaySync.recover',async()=>{const p=await vscode.window.showQuickPick(store.providers.filter(p=>p.rotation).map(p=>({label:p.name,description:p.syncError,id:p.id})));if(p){const op=await vscode.window.showQuickPick(find(p.id).rotation?.phase==='cleanup'?['继续清理']:['继续重试','放弃未提交切换']);if(!op)return;const r=await safe({type:'recover',id:p.id,abandon:op==='放弃未提交切换'});if(!r.ok)await vscode.window.showErrorMessage(r.error!);}}));
 for(const [command,type] of [['jiangyx.gatewaySync.migrate','migrate'],['jiangyx.gatewaySync.rebuild','rebuild']])context.subscriptions.push(vscode.commands.registerCommand(command,async()=>{const result=await safe({type});if(!result.ok)await vscode.window.showErrorMessage(result.error!);}));
 if(vscode.extensions?.getExtension(legacyId))void vscode.window.showInformationMessage('检测到旧版网关扩展。请使用一次性迁移助手，不要先卸载旧版。','迁移说明').then(choice=>{if(choice)void vscode.commands.executeCommand('jiangyx.gatewaySync.migrate');});
 // Native compare/overwrite buttons are not extension events. Observe the actual saved file.
 const scheduled=new Map<string,ReturnType<typeof setTimeout>>(),watchers=new Map<string,vscode.FileSystemWatcher>();
 let stopped=false;const pendingKeys=()=>context.globalState.keys?.().filter(key=>key.startsWith('pendingGroup.'))??[];
 const resumeSaved=async(file:string)=>{
  if(stopped||competing)return;
  if(busy){queueResume(file);return;}
  if(vscode.workspace.textDocuments.some(doc=>doc.uri.fsPath===file&&doc.isDirty)||!existsSync(file))return;
  const items=pendingKeys().map(key=>({key,pending:context.globalState.get<PendingGroup>(key)})).filter(item=>item.pending?.approved&&item.pending.file===file);
  if(!items.length){watchers.get(file)?.dispose();watchers.delete(file);return;}
  busy=true;
  try{for(const {key,pending} of items){
   if(stopped)break;
   const approved=pending!.approved!,p=store.providers.find(v=>v.id===approved.providerId);
   if(!p||key!==journalKeyFor(p,approved.profileKey)||p.rotation||p.importDraft)continue;
   try{
    if(!decode(readFileSync(file,'utf8')).some(g=>g?.vendor==='customendpoint'&&g.name===pending!.group))continue;
    const snapshot=await currentProfile();if(snapshot.file!==file||snapshot.key!==approved.profileKey||stopped)continue;
    const scoped=profileScoped(p,snapshot);
    if(scoped.binding?.group===pending!.group&&scoped.binding.reference===pending!.reference){await context.globalState.update(key,undefined);continue;}
    if(approvalSource(p)!==approved.source)throw Error('供应商或模型配置已变化，请重新确认应用');
    const models=[...scoped.models,...(scoped.archivedModels??[])];
    const wanted=approved.selected.map(id=>{const model=models.find(m=>m.id===id);if(!model)throw Error('模型已变化，请重新应用');return copilotModel(scoped.baseUrl,model,scoped.template,approved.overrides[id]);});
    const journal:GroupJournal={pending,resumeOnly:true,confirmLegacy:async()=>false,save:async value=>context.globalState.update(key,{...value,approved})};
    const next={...scoped,selected:approved.selected,overrides:approved.overrides};
    const updated=await applyProvider(next,'',wanted,undefined,file,journal);
    await finishProfile({...updated,syncError:undefined},snapshot,key);
    feedback={message:`已自动完成保存：${approved.selected.length} 个模型`,error:false};
   }catch(e){const message='配置尚未自动完成：'+errorText(e);feedback={message,error:true};output.appendLine(message);}
  }}finally{busy=false;operation=undefined;state();}
 };
 const queueResume=(file:string)=>{
  if(stopped||competing||scheduled.has(file))return;
  scheduled.set(file,setTimeout(()=>{scheduled.delete(file);void resumeSaved(file);},250));
 };
 const watchPending=(file:string)=>{
  if(stopped||competing||watchers.has(file)||!vscode.workspace.createFileSystemWatcher)return;
  try{const watcher=vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(dirname(file)),basename(file)),false,false,true);
   const changed=()=>queueResume(file);watcher.onDidChange(changed);watcher.onDidCreate(changed);watchers.set(file,watcher);
  }catch{output.appendLine('无法监听模型文件变化，仍可通过 VS Code 保存事件续接');}
 };
 const documentChanged=(doc:vscode.TextDocument)=>{
  if(!doc.isDirty&&!doc.uri.authority&&['file','vscode-userdata'].includes(doc.uri.scheme)&&pendingKeys().some(key=>context.globalState.get<PendingGroup>(key)?.file===doc.uri.fsPath))queueResume(doc.uri.fsPath);
 };
 if(vscode.workspace.onDidSaveTextDocument)context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(documentChanged));
 if(vscode.workspace.onDidChangeTextDocument)context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(event=>documentChanged(event.document)));
 for(const key of pendingKeys()){const pending=context.globalState.get<PendingGroup>(key);if(pending?.approved){watchPending(pending.file);queueResume(pending.file);}}
 context.subscriptions.push({dispose(){stopped=true;for(const timer of scheduled.values())clearTimeout(timer);for(const watcher of watchers.values())watcher.dispose();}});
 let ticking=false;const tick=async()=>{if(competing||busy||ticking)return;ticking=true;try{for(const id of store.providers.map(p=>p.id)){const p=store.providers.find(p=>p.id===id);if(p?.automatic&&!p.rotation&&(!p.lastRefresh||Date.now()-Date.parse(p.lastRefresh)>p.interval*60000)){busy=true;try{await refresh(p);}catch(e){output.appendLine(errorText(e));}finally{busy=false;operation=undefined;state();}}}}finally{ticking=false;}};
 const timer=setInterval(()=>void tick(),60000);const startup=setTimeout(()=>void tick(),3000);
 context.subscriptions.push({dispose(){clearInterval(timer);clearTimeout(startup);cancel?.abort();panel?.dispose();}});
 // Isolated integration harness calls the same handlers; unavailable as a user command.
 return (context.extensionMode===vscode.ExtensionMode?.Development||context.extensionMode===vscode.ExtensionMode?.Test)&&context.extensionMode!==undefined?{dispatch:safe,state:()=>structuredClone(store),diagnostics:()=>structuredClone({busy,progress,results,comparisons,detections,preferences:preferences()}),setConfirmForTest:(fn:(text:string)=>Promise<boolean>)=>confirmHook=fn}:undefined;
}
