import * as vscode from 'vscode';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {verifiedHelper} from '../core/migration';
import {legacyId,records} from '../core/migration';
import {Provider,Store} from './storage';
import {fetchGatewayModels} from '../core/gateway';
import {activeModelFile} from './bridge';
const approve=async(text:string)=>await vscode.window.showWarningMessage(text,{modal:true},'继续')==='继续';
export async function migrate(context:vscode.ExtensionContext,store:()=>Store,insert:(p:Provider)=>Promise<void>,rotate:(p:Provider,key:string)=>Promise<void>,replace:(p:Provider)=>Promise<void>){
 const ext=vscode.extensions.getExtension(legacyId);
 if(!ext){void vscode.window.showInformationMessage('当前配置文件没有旧发布者扩展。jiangyx 0.4.5 及以上升级无需助手。');return;}
 if(ext.packageJSON.gatewayMigrationSchema!==1){
  if(!await approve(`将在当前配置文件用主包内置助手替换 ${legacyId}，不会下载代码。不要先卸载旧版。安装后重载窗口并再次运行迁移。`))return;
  const dir=join(context.extensionPath,'dist'),file=join(dir,'migration-helper.vsix');
  verifiedHelper(readFileSync(file),JSON.parse(readFileSync(join(dir,'migration-helper.json'),'utf8')),context.extension.packageJSON.version);
  await vscode.commands.executeCommand('workbench.extensions.installExtension',vscode.Uri.file(file));
  void vscode.window.showInformationMessage('请重载窗口后再次运行“从旧版迁移网关 / 继续迁移”。','重载窗口').then(choice=>{if(choice==='重载窗口')return vscode.commands.executeCommand('workbench.action.reloadWindow');});
  return;
 }
 const api=await ext.activate(),payload=await api.exportPortable();if(!payload)return;if(payload.schema!==1)throw Error('未知迁移格式；保留旧扩展');
 const batch=records(payload.providers),plans=batch.map(r=>{const token=createHash('sha256').update(JSON.stringify(r)).digest('hex');const existing=store().providers.find(p=>p.migration===token);const conflict=!existing&&(store().providers.some(p=>p.id===r.id||p.name===r.name||p.baseUrl===r.baseUrl)||batch.some(x=>x.id!==r.id&&(x.name===r.name||x.baseUrl===r.baseUrl)));return {r,token,existing,conflict};});
 if(!await approve('预览（不覆盖现有设置）：\n'+plans.map(({r,existing,conflict})=>`${r.name} — ${r.baseUrl}：${conflict?'冲突，跳过':existing?'继续核对':'新增'}`).join('\n')))return;
 let complete=true;
 for(const {r,token,existing,conflict} of plans){
  if(conflict){complete=false;continue;}
  let p=existing;
  if(p?.rotation){void vscode.window.showInformationMessage('请先运行“恢复未完成的网关切换”，然后重新迁移。');return;}
  if(!p||p.importDraft){
   if(p&&(p.baseUrl!==r.baseUrl||p.binding||p.selected.length)){complete=false;continue;}
   if(!await approve(`验证 ${r.name}：向 ${r.baseUrl}/models 发送新输入的 Key。${r.baseUrl.startsWith('http:')?'HTTP 明文传输。':''}`))return;
   const key=(await vscode.window.showInputBox({password:true,ignoreFocusOut:true,prompt:`重新输入 ${r.baseUrl} 的 API Key`}))?.trim();if(!key)return;if(!/^[\x21-\x7e]+$/.test(key))throw Error('Key 格式无效');
   const models=await fetchGatewayModels(r.baseUrl,key);const selected=[...r.selected];if(!selected.length){const pick=await vscode.window.showQuickPick(models.map(m=>m.id),{placeHolder:'选择一个模型以验证新的 Copilot 绑定'});if(!pick)return;selected.push(pick);}
   const missing=selected.filter(id=>!models.some(m=>m.id===id));if(missing.length)throw Error('目的地缺少模型：'+missing.join('、'));
   if(!await approve(`创建全新的 Copilot 组，不接管旧组。目的地 ${r.baseUrl}，模型：${selected.join('、')}；模型未声明能力时使用模板 ${JSON.stringify(r.template)}。`))return;
   const file=await activeModelFile();if(!p){p={...r,id:randomUUID(),importDraft:true,migration:token,models:[],selected:[],owned:[],automatic:false,source:'models',httpApproved:r.baseUrl.startsWith('http:')};await insert(p);}
   const nonce=randomUUID(),slot='rotation.'+nonce;const pending:Provider={...p,syncError:'迁移绑定待完成',rotation:{file,slot,group:'Gateway Sync · '+nonce,phase:'prepare',candidate:{...p,importDraft:undefined,templateConfirmed:true,models,selected,keySlot:slot,lastRefresh:new Date().toISOString()}}};await rotate(pending,key);p=store().providers.find(x=>x.id===p!.id)!;
  }
  if(!p.binding||p.rotation||p.syncError||!p.selected.length||p.baseUrl!==r.baseUrl){complete=false;continue;}
  if(!await approve(`请先在 Copilot 中选择新组 ${p.binding.group} 并实际完成一次请求。已确认 ${p.name}（${p.baseUrl}）的新组可用？尚未测试请取消，稍后重新运行。`))return;
  if(!p.importConfirmed)await replace({...p,importConfirmed:true,automatic:r.automatic});
 }
 if(!complete){void vscode.window.showInformationMessage('迁移部分完成。保留旧扩展；在新面板手动处理冲突。');return;}
 if(await approve(`所有记录均已核对。打开原生卸载流程，仅卸载当前配置文件的 ${legacyId}？不会删除旧模型组。`)){
  try{await vscode.commands.executeCommand('workbench.extensions.uninstallExtension',legacyId);}catch{await vscode.commands.executeCommand('extension.open',legacyId);void vscode.window.showInformationMessage('请在此旧扩展详情页核对 ID 后手动卸载。');}
 }
}
