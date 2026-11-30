import type {Provider} from '../vscode/storage';
import {validId,copilotModel,normalizeBaseUrl,validateCapabilities} from './models';
import {atomicWrite,withFileLock} from './files';
import {lstatSync,readFileSync} from 'node:fs';

const fail=(reason:string):never=>{throw Error('不能重建：'+reason);};
const identifier=(s:unknown)=>validId(s)&&!(s in Object.prototype)&&s!=='prototype';
export function recoveryPlan(file:string,providers:Provider[]){
 const ids=new Set<string>(),names=new Set<string>(),refs=new Set<string>(),groups=[];
 for(const p of providers){
  if(!identifier(p.id)||ids.has(p.id)||p.rotation)fail('供应商记录冲突或正在切换');ids.add(p.id);
  const b=p.binding;
  if(!Array.isArray(p.owned)||!Array.isArray(p.selected))fail('缺少模型归属');
  if(b===undefined){if(p.owned.length||p.selected.length)fail('缺少绑定');continue;}
  if(!b||b.file!==file||p.importDraft)fail('绑定不属于当前配置文件或尚未完成');
  if(typeof b.group!=='string'||!b.group.trim()||/[\x00-\x1f\x7f]/.test(b.group)||names.has(b.group))fail('组名无效或重复');names.add(b.group);
  if(typeof b.reference!=='string'||!/^\$\{input:chat\.lm\.secret\.[A-Za-z0-9_.:-]+\}$/.test(b.reference)||refs.has(b.reference))fail('安全引用无效或重复');refs.add(b.reference);
  if(normalizeBaseUrl(p.baseUrl)!==p.baseUrl||!p.overrides||typeof p.overrides!=='object'||Array.isArray(p.overrides)||!Array.isArray(p.models))fail('模型元数据无效');
  validateCapabilities(p.template);
  const cache=new Map(p.models.map(m=>[m.id,m]));
  if(cache.size!==p.models.length||!p.models.every(m=>identifier(m.id))||new Set(p.selected).size!==p.selected.length||new Set(p.owned).size!==p.owned.length||p.owned.length!==p.selected.length)fail('模型归属冲突');
  const owned=new Set(p.owned),settings:Record<string,{reasoningEffort:string}>=Object.create(null);
  const models=p.selected.map(id=>{
   const m=cache.get(id);if(!owned.has(id)||!m||typeof m.name!=='string'||!m.name.trim())return fail('缺少已管理模型元数据');
   if(!['gateway','user-template'].includes(m.source)||m.source==='gateway'&&!m.capabilities)fail('模型来源无效');
   if(m.limits!==undefined){if(!m.limits||typeof m.limits!=='object'||Array.isArray(m.limits)||Object.entries(m.limits).some(([k,v])=>!['contextWindow','maxInputTokens','maxOutputTokens'].includes(k)||!Number.isSafeInteger(v)||v<1))fail('模型上限无效');}
   if(m.capabilities!==undefined)validateCapabilities(m.capabilities);
   if(Object.hasOwn(p.overrides,id))validateCapabilities(p.overrides[id]);
   if(!m.capabilities&&!p.overrides[id]&&p.templateConfirmed!==true)fail('缺少已确认模板');
   const {defaultReasoningEffort,...model}=copilotModel(p.baseUrl,m,p.template,p.overrides[id]);
   if(defaultReasoningEffort)settings[id]={reasoningEffort:defaultReasoningEffort};return model;
  });
  groups.push({name:b.group,vendor:'customendpoint',apiKey:b.reference,models,...(Object.keys(settings).length?{settings}:{})});
 }
 return groups;
}
export function emptyModelFile(raw:string){
 const body=raw.replace(/^﻿/,'').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g,'');
 return body===''||(body.startsWith('[')&&body.endsWith(']')&&!/[^ \t\r\n]/.test(body.slice(1,-1)));
}
export async function recoverFile(file:string,providers:()=>Provider[],check:()=>void,approve:(preview:string)=>Promise<boolean>,current:()=>Promise<string>){
 check();const stat=()=>{const s=lstatSync(file,{bigint:true});if(!s.isFile())fail('目标不是普通文件');return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;};
 const stamp=stat(),bytes=readFileSync(file),raw=bytes.toString('utf8');
 if(!emptyModelFile(raw))fail('仅可重建已保存的空文件或纯空数组');
 const groups=recoveryPlan(file,providers()),after=JSON.stringify(groups,null,2)+'\n';
 if(!await approve(`请先尝试撤销、文件历史或有效备份；重建无法找回手写条目或自定义设置。\n${file}\n`+ (groups.map(g=>`${g.name}：${g.models.length} 个模型`).join('\n')||'无已绑定组：仅初始化空数组；之后使用正常应用操作。')))return false;
 await withFileLock(file,async()=>{
  if(await current()!==file)fail('当前配置文件已切换');
  if(JSON.stringify(recoveryPlan(file,providers()),null,2)+'\n'!==after)fail('本地记录已改变');
  const guard=()=>{check();if(stat()!==stamp||!readFileSync(file).equals(bytes))fail('文件已改变');};
  await atomicWrite(file,raw,after,guard);
 });return true;
}
