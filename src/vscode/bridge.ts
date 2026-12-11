import {recoverFile,emptyModelFile} from '../core/recovery';
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {modify,applyEdits,parseTree,createScanner,SyntaxKind} from 'jsonc-parser';
import {createHash,randomUUID} from 'node:crypto';
import {Provider,PendingGroup} from './storage';
import {backup,atomicWrite,withFileLock} from '../core/files';
import {decode,reconcile} from '../core/sync';
const secretRef=(value:any)=>typeof value==='string'&&/^\$\{input:chat\.lm\.secret\.[^}]+\}$/.test(value);
export async function activeModelFile(createIfMissing=false,expectedFile?:string):Promise<string>{
 const commands=await vscode.commands.getCommands(true);
 if(!commands.includes('workbench.action.openLanguageModelsJson'))throw Error('当前VS Code缺少模型配置命令，请使用受支持的桌面版本');
 await vscode.commands.executeCommand('workbench.action.openLanguageModelsJson');
 let doc=vscode.window.activeTextEditor?.document;
 for(let attempt=0;attempt<40;attempt++){
  doc=vscode.window.activeTextEditor?.document;
  if(doc&&path.basename(doc.uri.fsPath)==='chatLanguageModels.json'){if(!['file','vscode-userdata'].includes(doc.uri.scheme)||doc.uri.authority)throw Error('模型配置不是当前本机 Profile 文件（'+doc.uri.scheme+'）；未访问远程路径');break;}
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 if(!doc||!['file','vscode-userdata'].includes(doc.uri.scheme)||path.basename(doc.uri.fsPath)!=='chatLanguageModels.json')throw Error('未能确定当前profile的模型配置文件，请先在VS Code打开“语言模型(JSON)”');
 if(doc.isDirty)throw Error('模型配置有未保存编辑，请先保存或撤销');
 const file=doc.uri.fsPath;
 if(doc.uri.authority||!path.isAbsolute(file))throw Error('当前模型配置不是可验证的本机 Profile 文件；未访问远程路径');
 if(expectedFile!==undefined&&file!==expectedFile)throw Error('当前 Profile 已改变，未写入');
 if(createIfMissing&&!fs.existsSync(file)){
  if(!emptyModelFile(doc.getText()))throw Error('模型文档尚未落盘且不为空，请先保存');
  fs.writeFileSync(file,'[]\n',{flag:'wx'});
 }
 return file;
}
function checkDirty(file:string){if(vscode.workspace.textDocuments.some(d=>['file','vscode-userdata'].includes(d.uri.scheme)&&d.uri.fsPath.toLowerCase()===file.toLowerCase()&&d.isDirty))throw Error('模型配置文件有未保存更改，请先处理');}
export interface RemoveProviderResult{groupRemoved:boolean;apiKeyRetained:boolean;reason?:string;}
export async function removeProviderModels(provider:Provider):Promise<RemoveProviderResult>{
 const binding=provider.binding;if(!binding)return{groupRemoved:false,apiKeyRetained:false};const file=binding.file;checkDirty(file);
 return withFileLock(file,async()=>{const raw=fs.readFileSync(file,'utf8');const data=decode(raw);const matches=data.map((g:any,i:number)=>({g,i})).filter(({g})=>g?.vendor==='customendpoint'&&g?.name===binding.group);
  if(matches.length===0)return{groupRemoved:false,apiKeyRetained:false,reason:'管理组已不存在'};
  if(matches.length!==1)throw Error('管理组名称冲突，未继续删除');const {g,i}=matches[0];if(g.apiKey!==binding.reference)throw Error('Copilot密钥引用已变化，请停止删除并检查配置');if(!Array.isArray(g.models)||new Set(g.models.map((m:any)=>m?.id)).size!==g.models.length)throw Error('管理组models无效');
  const managed=new Set<string>(provider.owned),unowned=g.models.filter((m:any)=>!managed.has(m.id));
  if(unowned.length){const result=reconcile(raw,binding.group,binding.reference,[...managed],[]);checkDirty(file);if(result.text!==raw)await atomicWrite(file,raw,result.text);return{groupRemoved:false,apiKeyRetained:true,reason:`保留API Key引用：管理组仍有${unowned.length}个非本扩展模型`};}
  const text=applyEdits(raw,modify(raw,[i],undefined,{formattingOptions:{insertSpaces:!raw.includes('\n\t'),tabSize:2,eol:raw.includes('\r\n')?'\r\n':'\n'}}));decode(text);checkDirty(file);await atomicWrite(file,raw,text);return{groupRemoved:true,apiKeyRetained:false};});
}
// Compare JSONC tokens, including comments and literal spellings, ignoring only whitespace.
function tokens(text:string){const scanner=createScanner(text,false),out:string[]=[];for(let t=scanner.scan();t!==SyntaxKind.EOF;t=scanner.scan())if(t!==SyntaxKind.Trivia&&t!==SyntaxKind.LineBreakTrivia)out.push(text.slice(scanner.getTokenOffset(),scanner.getTokenOffset()+scanner.getTokenLength()));return out;}
function newReference(text:string,original:string,group:string){
 const rows=decode(text),i=rows.findIndex(g=>g?.name===group&&g?.vendor==='customendpoint'),g=rows[i];
 if(!g||rows.filter(x=>x?.name===group&&x?.vendor==='customendpoint').length!==1||!secretRef(g.apiKey)||rows.filter(x=>x?.apiKey===g.apiKey).length!==1||decode(original).some(x=>x?.apiKey===g.apiKey))return;
 return {i,reference:g.apiKey as string};
}
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const fingerprint=(ts:string[])=>digest(JSON.stringify(ts));
function onlyGroupAdded(baseline:string,text:string,i:number){
 const node=parseTree(text)?.children?.[i];if(!node)return false;
 const before=tokens(text.slice(0,node.offset)),after=tokens(text.slice(node.offset+node.length));
 const same=(ts:string[])=>fingerprint(ts)===baseline;
 if(same([...before,...after]))return true;
 return (after[0]===','&&same([...before,...after.slice(1)]))||(before.at(-1)===','&&same([...before.slice(0,-1),...after]));
}
function verifiedEmptyGroup(text:string,group:string,baseline?:string){
 const found=newReference(text,'[]',group);if(!found||(baseline!==undefined&&!onlyGroupAdded(baseline,text,found.i)))return;
 const row=decode(text)[found.i],node=parseTree(text)?.children?.[found.i];
 if(node?.children?.length===4&&Object.keys(row).length===4&&Array.isArray(row.models)&&!row.models.length&&!tokens(text.slice(node.offset,node.offset+node.length)).some(t=>t.startsWith('//')||t.startsWith('/*')))return found.reference;
}
export interface GroupJournal {resumeOnly?:boolean;pending?:PendingGroup; save:(value:PendingGroup)=>Promise<void>; confirmLegacy:()=>Promise<boolean>;}
async function awaitCreatedGroup(file:string,original:string,group:string,record?:(ref:string)=>Promise<void>){
 const baseline=fingerprint(tokens(original));
 for(let attempt=0;attempt<21;attempt++){
  const disk=fs.readFileSync(file,'utf8');const docs=vscode.workspace.textDocuments.filter(d=>['file','vscode-userdata'].includes(d.uri.scheme)&&d.uri.fsPath===file&&d.isDirty);
  if(docs.length){
   if(docs.length!==1||disk!==original)throw Error('模型配置存在编辑与磁盘冲突；请比较版本，未自动覆盖');
   const doc=docs[0],text=doc.getText(),found=verifiedEmptyGroup(text,group,baseline);
   if(!found||decode(original).some(g=>g?.apiKey===found))throw Error('模型配置有其他未保存更改或新组包含非预期内容；请比较版本');
   await record?.(found);
   if(doc.getText()!==text||fs.readFileSync(file,'utf8')!==original)throw Error('模型配置已变化，请比较版本');
   if(!await doc.save())throw Error('VS Code 未能保存当前模型配置；请比较并保存，插件将在安全时自动续接');
   checkDirty(file);if(verifiedEmptyGroup(fs.readFileSync(file,'utf8'),group,baseline)!==found)throw Error('模型组保存后与预期不符，未写入模型列表');return found;
  }
  if(disk!==original){const found=verifiedEmptyGroup(disk,group,baseline);if(found&&!decode(original).some(g=>g?.apiKey===found)){await record?.(found);return found;}throw Error('当前模型文件已变化，无法单独确认本次新增组；未覆盖');}
  if(attempt<20)await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error('未在当前profile找到安全密钥引用，已停止；请检查模型配置');
}
export async function applyProvider(provider:Provider,key:string,wanted:any[],stage?:{group:string;file:string},targetFile?:string,journal?:GroupJournal):Promise<Provider>{
 const file=provider.binding?.file??stage?.file??targetFile??await activeModelFile();
 if(targetFile&&(file!==targetFile||await activeModelFile()!==file))throw Error('应用前当前 Profile 已改变，未写入');checkDirty(file);
 return withFileLock(file,async()=>{
  let binding=provider.binding,pending=journal?.pending,owned=provider.owned;
  if(!binding&&pending){
   if(pending.file!==file)throw Error('待完成模型组不属于当前 Profile');
   const raw=fs.readFileSync(file,'utf8');
   if(decode(raw).some(g=>g?.name===pending!.group&&g.vendor==='customendpoint')){
    const reference=newReference(raw,'[]',pending.group)?.reference;
    const completed=pending.planned&&pending.planned.digest===digest(raw);
    if(!reference||(pending.reference&&reference!==pending.reference)||(!completed&&verifiedEmptyGroup(raw,pending.group,pending.reference?undefined:pending.baseline)!==reference))throw Error('待完成模型组或文件已变化，未接管；请比较配置与备份');
    if(completed)owned=pending.planned!.owned;
    pending={...pending,reference};await journal!.save(pending);
    checkDirty(file);if(fs.readFileSync(file,'utf8')!==raw)throw Error('待完成模型组文件已变化，请重新应用');
    binding={file,group:pending.group,reference};
   }else if(pending.reference)throw Error('待完成的安全组已消失；请先检查配置和备份');
  }
  if(!binding){
   if(journal?.resumeOnly)throw Error('等待安全模型组保存到磁盘');
   const copilot=vscode.extensions.getExtension('GitHub.copilot-chat');
   if(copilot&&!copilot.isActive)await copilot.activate();
   if(!(await vscode.commands.getCommands(true)).includes('lm.addLanguageModelsProviderGroup'))throw Error('当前VS Code / Copilot不提供安全模型组配置命令；可继续管理列表和检测，请升级VS Code或启用兼容Copilot后再应用。未写入明文Key。');
   if(stage&&await activeModelFile()!==file)throw Error('当前 profile 与待切换绑定不一致，已停止');
   const legacy=stage?.group??`Gateway Sync · ${provider.name} · ${provider.id.slice(0,8)}`;
   const original=fs.readFileSync(file,'utf8');
   if(decode(original).some(g=>g?.name===legacy&&g.vendor==='customendpoint')){
    if(!journal)throw Error('模型组已存在但未绑定，不会接管未知配置');
    if(!await journal.confirmLegacy())throw Error('已取消创建新组，未改动已有组');
   }
   if(targetFile&&await activeModelFile()!==file)throw Error('当前 Profile 已改变，未应用');
   const group=journal?`${legacy} · ${randomUUID()}`:legacy;
   checkDirty(file);if(fs.readFileSync(file,'utf8')!==original)throw Error('模型配置已变化，请重新应用');
   backup(file);
   if(journal){pending={file,group,baseline:fingerprint(tokens(original))};await journal.save(pending);}
   checkDirty(file);if(fs.readFileSync(file,'utf8')!==original)throw Error('模型配置已变化，请重新应用');
   try{await vscode.commands.executeCommand('lm.addLanguageModelsProviderGroup',{name:group,vendor:'customendpoint',apiKey:key,models:[]});}
   catch{throw Error('原生安全建组未完成，请检查模型配置后重新应用');}
   const reference=await awaitCreatedGroup(file,original,group,journal?async ref=>{pending={...pending!,reference:ref};await journal.save(pending);}:undefined);
   binding={file,group,reference};
  }
  const raw=fs.readFileSync(file,'utf8');const current=decode(raw).find(g=>g?.name===binding!.group&&g?.vendor==='customendpoint');if(Array.isArray(current?.models)&&new Set(current.models.map((m:any)=>m?.id)).size!==current.models.length)throw Error('模型 ID 重复，无法确认归属；未写入');const result=reconcile(raw,binding.group,binding.reference,owned,wanted);
  if(pending&&journal)await journal.save({...pending,planned:{digest:digest(result.text),owned:result.ownedIds}});
  if(targetFile&&await activeModelFile()!==file)throw Error('当前 Profile 已改变，未写入模型列表');
  await atomicWrite(file,raw,result.text,()=>checkDirty(file));
  if(fs.readFileSync(file,'utf8')!==result.text)throw Error('模型列表未通过保存回读，请重新应用');
  return {...provider,binding,owned:result.ownedIds};
 });
}

export async function recoverForApply(p:Provider,providers:()=>Provider[],targetFile?:string){
 // If the host lacks this command, let normal application report it and retain the local selection.
 if(!p.binding&&!(await vscode.commands.getCommands(true)).includes('workbench.action.openLanguageModelsJson'))return false;
 const file=targetFile??p.binding?.file??await activeModelFile(true);if(targetFile&&p.binding&&p.binding.file!==file)throw Error('恢复目标与当前 Profile 不一致');checkDirty(file);
 const raw=fs.readFileSync(file,'utf8');if(!emptyModelFile(raw)){decode(raw);return false;}
 // An already initialized empty array needs no disk rewrite when there are no bindings to restore.
 if(!p.binding&&/^[ \t\r\n]*\[/.test(raw)&&!providers().some(other=>other.binding||other.selected.length||other.owned.length))return false;
 if(await activeModelFile()!==file)throw Error('当前 profile 与待恢复绑定不一致');
 return recoverFile(file,providers,()=>checkDirty(file),async()=>true,activeModelFile);
}
export async function rebuild(providers:(file:string)=>Provider[],confirm:(text:string)=>Promise<boolean>){
 const file=await activeModelFile();return recoverFile(file,()=>providers(file),()=>checkDirty(file),confirm,activeModelFile);
}
