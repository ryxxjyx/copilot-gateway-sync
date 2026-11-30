import * as vscode from 'vscode';
import {legacyRecords} from './core/migration';
export function activate(context:vscode.ExtensionContext){return {async exportPortable(){
 if(await vscode.window.showWarningMessage('允许一次性读取旧网关地址、名称、模板、选择和刷新设置？不会读取密钥或迁移 Copilot 绑定。',{modal:true},'允许')!=='允许')return;
 return {schema:1,providers:legacyRecords(context.globalState.get('store.v2'),context.globalState.get('config'))};
}};}
