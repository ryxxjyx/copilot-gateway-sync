import {test,expect} from 'bun:test';
import {mkdtempSync,readFileSync,writeFileSync,readdirSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {recoverFile,recoveryPlan} from '../src/core/recovery';
import {decode,reconcile} from '../src/core/sync';
import {DEFAULT_TEMPLATE,copilotModel} from '../src/core/models';
function fixture(){const dir=mkdtempSync(join(tmpdir(),'rebuild-')),file=join(dir,'chatLanguageModels.json');
 const providers=['a','b'].map(id=>({id,name:id,baseUrl:'https://example.invalid/v1',source:'models' as const,automatic:false,httpApproved:false,interval:60,template:{...DEFAULT_TEMPLATE,defaultReasoningEffort:'high'},templateConfirmed:true,owned:[id],selected:[id],models:[{id,name:id,source:'user-template' as const}],overrides:{},binding:{file,group:id,reference:'${input:chat.lm.secret.'+id+'}'}}));
 return{file,dir,providers,run:(confirm=async(_:string)=>true,check=()=>{},current=async()=>file)=>recoverFile(file,()=>providers,check,confirm,current),close:()=>rmSync(dir,{recursive:true,force:true})};}
for(const raw of ['', '﻿\t\r\n','[]','﻿ [ \n ]\t'])test('recover two groups atomically and sync again: '+JSON.stringify(raw),async()=>{
 const f=fixture();try{writeFileSync(f.file,raw);expect(await f.run(async preview=>{expect(preview).toContain(f.file);expect(preview).toContain('手写');expect(preview).toContain('b：1');return true;})).toBe(true);
 const text=readFileSync(f.file,'utf8'),groups=decode(text);expect(groups.length).toBe(2);for(const [i,p] of f.providers.entries()){
 expect(groups[i].apiKey).toBe(p.binding.reference);expect(groups[i].settings[p.id].reasoningEffort).toBe('high');expect(reconcile(text,p.id,p.binding.reference,p.owned,[copilotModel(p.baseUrl,p.models[0],p.template)]).text).toBe(text);}
 await expect(f.run()).rejects.toThrow();expect(readFileSync(f.file,'utf8')).toBe(text);const backups=join(f.dir,'GatewaySync-backups');expect(readdirSync(backups)).toHaveLength(1);expect(readFileSync(join(backups,readdirSync(backups)[0]),'utf8')).toBe(raw);
 }finally{f.close();}});
test('reject missing, nonempty, malformed, comment-only and invalid bytes without a backup',async()=>{const f=fixture();try{
 await expect(f.run()).rejects.toThrow();expect(existsSync(f.file)).toBe(false);for(const raw of ['//empty','[/*empty*/]','{}','[{}]','[','[[]]','null','x','[] ',Buffer.from([0xff])]){writeFileSync(f.file,raw);await expect(f.run()).rejects.toThrow();expect(readFileSync(f.file)).toEqual(Buffer.from(raw));}expect(existsSync(join(f.dir,'GatewaySync-backups'))).toBe(false);expect(()=>decode('')).toThrow();}finally{f.close();}});
test('cancel, dirty, changed bytes/records, locked and switched profile do not commit',async()=>{const f=fixture();try{writeFileSync(f.file,'');expect(await f.run(async()=>false)).toBe(false);
 let dirty=false;await expect(f.run(async()=>{dirty=true;return true;},()=>{if(dirty)throw Error('dirty');})).rejects.toThrow('dirty');await expect(f.run(undefined,undefined,async()=>f.file+'other')).rejects.toThrow();
 await expect(f.run(async()=>{writeFileSync(f.file,' [] ');return true;})).rejects.toThrow();expect(readFileSync(f.file,'utf8')).toBe(' [] ');
 await expect(f.run(async()=>{f.providers[0].binding.group='different';return true;})).rejects.toThrow();writeFileSync(f.file+'.gateway-sync.lock','held');await expect(f.run()).rejects.toThrow();expect(readFileSync(f.file,'utf8')).toBe(' [] ');expect(existsSync(join(f.dir,'GatewaySync-backups'))).toBe(false);
 }finally{f.close();}});
test('one invalid provider prevents any reconstruction; no binding initializes only after confirmation',async()=>{const f=fixture();try{writeFileSync(f.file,'');const [a,b]=f.providers;
 for(const bad of [{binding:null},{rotation:{}},{id:a.id},{owned:[]},{selected:['unknown']},{models:[]},{models:[{...b.models[0],name:3}]},{overrides:{b:{}}},{binding:{...b.binding,file:'other'}},{binding:{...b.binding,group:a.binding.group}},{binding:{...b.binding,reference:a.binding.reference}},{binding:{...b.binding,reference:'plaintext'}}]){expect(()=>recoveryPlan(f.file,[a,{...b,...bad} as any])).toThrow();}
 f.providers.splice(0);expect(await f.run(async preview=>{expect(preview).toContain('初始化空数组');return true;})).toBe(true);expect(decode(readFileSync(f.file,'utf8'))).toEqual([]);
 }finally{f.close();}});
