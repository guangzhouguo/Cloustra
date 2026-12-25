import {contract} from './contracts.js';
import {nativeExchangeSchema} from '../human-browser.js';
export const HUMAN_BROWSER_CONTRACTS=[
 contract('humanBrowser.list','GET','/api/browser/human'),
 contract('humanBrowser.client','POST','/api/browser/human/client',{body:nativeExchangeSchema,receiptOwner:'domain',bodyLimit:262144}),
];
