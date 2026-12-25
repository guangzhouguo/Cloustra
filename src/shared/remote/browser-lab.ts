import {contract,noFields} from './contracts.js';
export const BROWSER_LAB_CONTRACTS=[
 contract('browserLab.status','GET','/api/browser-lab/status'),
 ...(['open','stop'] as const).map(action=>contract(`browserLab.${action}`,'POST',`/api/browser-lab/${action}`,{body:noFields,bodyLimit:1024,mutation:'non-replayable',receiptOwner:'none'})),
];
