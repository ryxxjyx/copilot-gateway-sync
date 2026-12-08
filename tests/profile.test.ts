import {test,expect} from 'bun:test';
import {profileKey,snapshotFromUri,sameProfile,scopedProviders,profileEntry,applyProfileEntry} from '../src/core/profile';

test('profile keys normalize local paths but preserve remote authority',()=>{
 expect(profileKey({scheme:'file',fsPath:'C:\\Users\\A\\chatLanguageModels.json'})).toBe(profileKey({scheme:'file',fsPath:'c:/users/a/chatLanguageModels.json'}));
 expect(profileKey({scheme:'vscode-userdata',authority:'ssh-remote+x',fsPath:'/a/chatLanguageModels.json'})).not.toBe(profileKey({scheme:'vscode-userdata',authority:'ssh-remote+y',fsPath:'/a/chatLanguageModels.json'}));
});
test('remote snapshots are never local filesystem targets',()=>{
 const s=snapshotFromUri({scheme:'vscode-remote',authority:'ssh-remote+x',fsPath:'/remote/chatLanguageModels.json'});
 expect(s.isLocal).toBe(false);expect(s.file).toBeUndefined();
});
test('legacy binding matches only exact local target and can be scoped',()=>{
 const s=snapshotFromUri({scheme:'file',fsPath:'C:/A/chatLanguageModels.json'});
 const binding={file:'c:\\a\\chatLanguageModels.json',group:'g',reference:'r'};
 expect(sameProfile(binding,s)).toBe(true);expect(sameProfile({...binding,file:'c:/other.json'},s)).toBe(false);
 const p:any={id:'p',binding,selected:['a'],owned:['a']};const q:any={id:'q',binding:{...binding,file:'c:/other.json'},selected:['b'],owned:['b']};
 expect(scopedProviders([p,q],s).map(x=>x.id)).toEqual(['p']);
});
test('profile entry round trips selected owned and binding independently',()=>{
 const p:any={binding:{file:'x',group:'g',reference:'r'},selected:['a'],owned:['a']};const entry=profileEntry(p);const restored=applyProfileEntry({...p,binding:undefined,selected:[],owned:[]},entry);
 expect(restored.binding).toEqual(p.binding);expect(restored.selected).toEqual(['a']);expect(restored.owned).toEqual(['a']);
});
