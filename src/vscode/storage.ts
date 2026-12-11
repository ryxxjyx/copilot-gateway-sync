import {Capabilities,Model} from '../core/models';
export interface Binding {file:string;group:string;reference:string;profileKey?:string;}
export interface Provider {
 id:string;name:string;baseUrl:string;source:'models'|'opencode';providerId?:string;
 automatic:boolean;interval:number;httpApproved:boolean;template:Capabilities;templateConfirmed:boolean;
 overrides:Record<string,Capabilities>;models:Model[];selected:string[];owned:string[];
 importDraft?:boolean; importConfirmed?:boolean; keySlot?:string; migration?:string; rotation?:Rotation;
 archivedModels?:Model[];catalogDelta?:{added:string[];removed:string[]};
 binding?:Binding;lastRefresh?:string;error?:string;syncError?:string;
 profileBindings?:Record<string,{binding?:Binding;selected:string[];owned:string[]}>;
}
export interface Store {providers:Provider[];activeId?:string;}

export interface Rotation {slot:string; group:string; file?:string; phase:"prepare"|"bound"|"cleanup"; candidate:Provider;}

export interface ApprovedGroup {providerId:string;profileKey:string;source:string;selected:string[];overrides:Provider['overrides'];}
export interface PendingGroup {approved?:ApprovedGroup;file:string;group:string;baseline:string;reference?:string;planned?:{digest:string;owned:string[]};}
