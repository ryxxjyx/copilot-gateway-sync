import {Capabilities,Model} from '../core/models';
export interface Provider {
 id:string;name:string;baseUrl:string;source:'models'|'opencode';providerId?:string;
 automatic:boolean;interval:number;httpApproved:boolean;template:Capabilities;templateConfirmed:boolean;
 overrides:Record<string,Capabilities>;models:Model[];selected:string[];owned:string[];
 importDraft?:boolean; importConfirmed?:boolean; keySlot?:string; migration?:string; rotation?:Rotation;
 binding?:{file:string;group:string;reference:string};lastRefresh?:string;error?:string;syncError?:string;
}
export interface Store {providers:Provider[];activeId?:string;}

export interface Rotation {slot:string; group:string; file?:string; phase:"prepare"|"bound"|"cleanup"; candidate:Provider;}
