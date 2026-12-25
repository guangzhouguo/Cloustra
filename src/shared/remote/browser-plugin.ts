import {contract,noFields} from './contracts.js';
export const BROWSER_PLUGIN_CONTRACTS=[
 contract('browserPlugin.status','GET','/api/browser-plugin/status'),
 contract('browserPlugin.certificate','GET','/api/browser-plugin/certificate',{responseKind:'file'}),
 ...(['open','stop'] as const).map(action=>contract(`browserPlugin.${action}`,'POST',`/api/browser-plugin/${action}`,{body:noFields,bodyLimit:1024,mutation:'non-replayable',receiptOwner:'none'})),
];
