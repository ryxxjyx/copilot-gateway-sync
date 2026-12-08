import {recoverFile,emptyModelFile} from '../core/recovery';
import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {modify,applyEdits,parseTree,createScanner,SyntaxKind} from 'jsonc-parser';
import {Provider} from './storage';
import {backup,atomicWrite,withFileLock} from '../core/files';
import {decode,reconcile} from '../core/sync';
const secretRef=(value:any)=>typeof value==='string'&&/^\$\{input:chat\.lm\.secret\.[^}]+\}$/.test(value);
export async function activeModelFile(createIfMissing=false):Promise<string>{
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
function onlyGroupAdded(original:string,text:string,i:number){
 const node=parseTree(text)?.children?.[i];if(!node)return false;
 const before=tokens(text.slice(0,node.offset)),after=tokens(text.slice(node.offset+node.length));
 const expected=tokens(original),same=(ts:string[])=>JSON.stringify(ts)===JSON.stringify(expected);
 if(same([...before,...after]))return true;
 return (after[0]===','&&same([...before,...after.slice(1)]))||(before.at(-1)===','&&same([...before.slice(0,-1),...after]));
}
async function awaitCreatedGroup(file:string,original:string,group:string){
 for(let attempt=0;attempt<21;attempt++){
  const disk=fs.readFileSync(file,'utf8');const docs=vscode.workspace.textDocuments.filter(d=>['file','vscode-userdata'].includes(d.uri.scheme)&&d.uri.fsPath===file&&d.isDirty);
  if(docs.length){
   if(docs.length!==1||disk!==original)throw Error('模型配置存在编辑与磁盘冲突；请比较版本，未自动覆盖');
   const doc=docs[0],text=doc.getText(),found=newReference(text,original,group);
   if(!found||!onlyGroupAdded(original,text,found.i))throw Error('模型配置有其他未保存更改；未自动保存，请比较版本');
   const row=decode(text)[found.i],node=parseTree(text)?.children?.[found.i];if(!node||node.children?.length!==4||Object.keys(row).length!==4||!Array.isArray(row.models)||row.models.length||tokens(text.slice(node.offset,node.offset+node.length)).some(t=>t.startsWith('//')||t.startsWith('/*')))throw Error('待保存的新组包含非预期内容，已停止');
   if(!await doc.save())throw Error('VS Code 未能保存当前模型配置，请比较版本后重试');
   checkDirty(file);const saved=fs.readFileSync(file,'utf8'),verified=newReference(saved,original,group);
   if(verified?.reference!==found.reference||!onlyGroupAdded(original,saved,verified.i))throw Error('模型组保存后与预期不符，未写入模型列表');return found.reference;
  }
  if(disk!==original){const found=newReference(disk,original,group);if(found&&onlyGroupAdded(original,disk,found.i))return found.reference;throw Error('当前模型文件已变化，无法单独确认本次新增组；未覆盖');}
  if(attempt<20)await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error('未在当前profile找到安全密钥引用，已停止；请检查模型配置');
}
export async function applyProvider(provider:Provider,key:string,wanted:any[],stage?:{group:string;file:string},targetFile?:string):Promise<Provider>{
 const file=provider.binding?.file??stage?.file??targetFile??await activeModelFile();
 if(targetFile&&(file!==targetFile||await activeModelFile()!==file))throw Error('应用前当前 Profile 已改变，未写入');checkDirty(file);
 return withFileLock(file,async()=>{
  let binding=provider.binding;
  if(!binding){
   const copilot=vscode.extensions.getExtension('GitHub.copilot-chat');
   if(copilot&&!copilot.isActive)await copilot.activate();
   if(!(await vscode.commands.getCommands(true)).includes('lm.addLanguageModelsProviderGroup'))throw Error('当前VS Code / Copilot不提供安全模型组配置命令；可继续管理列表和检测，请升级VS Code或启用兼容Copilot后再应用。未写入明文Key。');
   if(stage&&await activeModelFile()!==file)throw Error('当前 profile 与待切换绑定不一致，已停止');
   const group=stage?.group??`Gateway Sync · ${provider.name} · ${provider.id.slice(0,8)}`;
   const original=fs.readFileSync(file,'utf8');
   if(decode(original).some(g=>g.name===group&&g.vendor==='customendpoint'))throw Error('模型组已存在但未绑定，请新建供应商，不会接管未知配置');
   checkDirty(file);
   backup(file);
   try{await vscode.commands.executeCommand('lm.addLanguageModelsProviderGroup',{name:group,vendor:'customendpoint',apiKey:key,models:[]});}
   catch{throw Error('Copilot未注册customendpoint或原生命令不可用；请先启用Copilot模型服务并重新加载窗口');}
   binding={file,group,reference:await awaitCreatedGroup(file,original,group)};
  }
  const raw=fs.readFileSync(file,'utf8');const current=decode(raw).find(g=>g?.name===binding!.group&&g?.vendor==='customendpoint');if(Array.isArray(current?.models)&&new Set(current.models.map((m:any)=>m?.id)).size!==current.models.length)throw Error('模型 ID 重复，无法确认归属；未写入');const result=reconcile(raw,binding.group,binding.reference,provider.owned,wanted);
  checkDirty(file);await atomicWrite(file,raw,result.text);
  return {...provider,binding,owned:result.ownedIds};
 });
}

export async function recoverForApply(p:Provider,providers:()=>Provider[],targetFile?:string){
 // If the host lacks this command, let normal application report it and retain the local selection.
 if(!p.binding&&!(await vscode.commands.getCommands(true)).includes('workbench.action.openLanguageModelsJson'))return false;
 const file=targetFile??p.binding?.file??await activeModelFile(true);if(targetFile&&p.binding&&p.binding.file!==file)throw Error('恢复目标与当前 Profile 不一致');checkDirty(file);
 const raw=fs.readFileSync(file,'utf8');if(!emptyModelFile(raw)){decode(raw);return false;}
 if(await activeModelFile()!==file)throw Error('当前 profile 与待恢复绑定不一致');
 return recoverFile(file,providers,()=>checkDirty(file),async()=>true,activeModelFile);
}
export async function rebuild(providers:(file:string)=>Provider[],confirm:(text:string)=>Promise<boolean>){
 const file=await activeModelFile();return recoverFile(file,()=>providers(file),()=>checkDirty(file),confirm,activeModelFile);
}
