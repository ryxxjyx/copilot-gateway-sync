import type {Provider,Binding} from '../vscode/storage';

export interface ProfileUri { scheme:string; authority?:string; path:string; }
export interface ProfileSnapshot { key:string; uri:ProfileUri; file?:string; isLocal:boolean; }
export interface ProfileBinding { binding?:Binding; selected:string[]; owned:string[]; }

function normalizePath(path:string, scheme:string){
 const p=path.replace(/\\/g,'/');
 return scheme==='file'||scheme==='vscode-userdata'?p.toLowerCase():p;
}
export function profileKey(uri:{scheme:string;authority?:string;fsPath?:string;path?:string}):string {
 const scheme=String(uri.scheme||'');
 const authority=uri.authority?String(uri.authority):'';
 const path=normalizePath(String(uri.fsPath??uri.path??''),scheme);
 return `${scheme}://${authority}${path}`;
}
export function snapshotFromUri(uri:{scheme:string;authority?:string;fsPath?:string;path?:string}):ProfileSnapshot {
 const scheme=String(uri.scheme||'');
 const path=String(uri.fsPath??uri.path??'');
 const authority=uri.authority?String(uri.authority):undefined;
 const isLocal=(scheme==='file'||scheme==='vscode-userdata')&&!authority;
 return {key:profileKey(uri),uri:{scheme,authority,path},file:isLocal?path:undefined,isLocal};
}
export function bindingProfileKey(binding?:Binding):string|undefined{return binding?.profileKey;}
export function sameProfile(binding:Binding|undefined,snapshot:ProfileSnapshot):boolean {
 if(!binding)return false;
 if(binding.profileKey)return binding.profileKey===snapshot.key;
 return !!snapshot.file&&normalizePath(binding.file,'file')===normalizePath(snapshot.file,'file');
}
export function scopedProviders(providers:Provider[],snapshot:ProfileSnapshot):Provider[] {
 return providers.filter(p=>!p.binding||sameProfile(p.binding,snapshot));
}
export function snapshotForProvider(p:Provider,profiles:Record<string,ProfileBinding>|undefined):ProfileBinding|undefined {
 const key=p.binding?.profileKey; return key&&profiles?profiles[key]:undefined;
}
export function rememberProfile(p:Provider,snapshot:ProfileSnapshot):Provider {
 const binding=p.binding&&sameProfile(p.binding,snapshot)?{...p.binding,profileKey:p.binding.profileKey??snapshot.key}:p.binding;
 return {...p,binding};
}
export function profileEntry(p:Provider):ProfileBinding {
 return {binding:p.binding,selected:[...p.selected],owned:[...p.owned]};
}
export function applyProfileEntry(p:Provider,entry:ProfileBinding|undefined):Provider {
 if(!entry)return {...p,binding:undefined,selected:[],owned:[]};
 return {...p,binding:entry.binding,selected:[...entry.selected],owned:[...entry.owned]};
}
