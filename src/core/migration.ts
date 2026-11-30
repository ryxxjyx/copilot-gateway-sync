import {createHash} from 'node:crypto';
import {DEFAULT_TEMPLATE,normalizeBaseUrl,validId,validateCapabilities} from './models';
export const legacyId='local-gateway-tools.copilot-gateway-sync';
const invalid=()=>{throw Error('旧配置为空、重复或格式不受支持。保留旧扩展；请在新面板手动配置。');};
const identifier=(s:unknown):s is string=>validId(s)&&!(s in Object.prototype)&&s!=='prototype';
export function portable(p:any){
 if(!p||!identifier(p.id)||typeof p.name!=='string'||!p.name.trim()||p.name.length>100||typeof p.automatic!=='boolean'||!Number.isInteger(p.interval)||p.interval<5||p.interval>1440||typeof p.templateConfirmed!=='boolean'||!Array.isArray(p.selected)||!p.selected.every(identifier)||new Set(p.selected).size!==p.selected.length||!p.overrides||typeof p.overrides!=='object'||Array.isArray(p.overrides))return invalid();
 return {id:p.id,name:p.name,baseUrl:normalizeBaseUrl(p.baseUrl),template:validateCapabilities(p.template),templateConfirmed:p.templateConfirmed,automatic:p.automatic,interval:p.interval,selected:[...p.selected] as string[],overrides:Object.fromEntries(Object.entries(p.overrides).map(([k,v])=>{if(!identifier(k))return invalid();return [k,validateCapabilities(v)];}))};
}
export function records(x:any){if(!Array.isArray(x)||!x.length||x.length>1000)return invalid();const out=x.map(portable);if(new Set(out.map(p=>p.id)).size!==out.length)return invalid();return out;}
export function legacyRecords(v2:any,v1:any){
 if(v2!==undefined&&v1!==undefined)throw Error('存在两个年代的配置，不能确认完整性。请保留旧扩展并手动核对。');
 if(v2!==undefined)return records(v2?.providers);
 if(!v1||!['opencode','models'].includes(v1.source))return invalid();
 return records([{id:'legacy-single',name:v1.groupName,baseUrl:v1.baseUrl,automatic:v1.automatic,interval:v1.intervalMinutes,template:DEFAULT_TEMPLATE,templateConfirmed:false,selected:[],overrides:{}}]);
}

export function verifiedHelper(bytes:Buffer,meta:any,version:string){
 if(meta?.id!==legacyId||meta.version!==version||createHash('sha256').update(bytes).digest('hex')!==meta.sha256)throw Error('内置迁移助手校验失败，未安装');
}
