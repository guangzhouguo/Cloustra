import {z} from 'zod';
import {contract} from './contracts.js';
import {browserVerificationInputSchema} from './browser.js';
const requestId=z.string().uuid(),windowId=z.string().uuid();
export const chatGptOpenSchema=z.object({requestId}).strict();
export const chatGptFrameSchema=z.object({windowId,previousFrameId:z.string().uuid().optional()}).strict();
export const chatGptInputSchema=z.object({requestId,windowId,generation:z.string().uuid(),frameId:z.string().uuid(),action:browserVerificationInputSchema.shape.action}).strict();
export const chatGptCloseSchema=z.object({requestId,windowId}).strict();
export const chatGptVerifyStartSchema=z.object({requestId,appSessionId:z.string().uuid()}).strict();
export const chatGptVerifyContinueSchema=z.object({requestId,appSessionId:z.string().uuid(),probeId:z.string().uuid()}).strict();
export const CHATGPT_BROWSER_CONTRACTS=[
 contract('chatgptBrowser.status','GET','/api/browser/chatgpt'),
 contract('chatgptBrowser.open','POST','/api/browser/chatgpt/window/open',{body:chatGptOpenSchema,receiptOwner:'domain'}),
 contract('chatgptBrowser.frame','POST','/api/browser/chatgpt/window/frame',{body:chatGptFrameSchema,mutation:'read',receiptOwner:'none'}),
 contract('chatgptBrowser.input','POST','/api/browser/chatgpt/window/input',{body:chatGptInputSchema,mutation:'non-replayable',receiptOwner:'domain'}),
 contract('chatgptBrowser.close','POST','/api/browser/chatgpt/window/close',{body:chatGptCloseSchema,receiptOwner:'domain'}),
 contract('chatgptBrowser.verifyStart','POST','/api/browser/chatgpt/verify/start',{body:chatGptVerifyStartSchema,receiptOwner:'domain'}),
 contract('chatgptBrowser.verifyContinue','POST','/api/browser/chatgpt/verify/continue',{body:chatGptVerifyContinueSchema,receiptOwner:'domain'}),
];
