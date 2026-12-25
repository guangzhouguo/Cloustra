import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {sealBrainMessage,openBrainMessage,createBrainKey} from '../src/shared/brain-message-crypto';

it('encrypts for one brain and authenticates the message, recipient and ciphertext',async()=>{
 const accountId=randomUUID(),brainId=randomUUID(),keys=await createBrainKey(accountId,brainId);
 const message={id:randomUUID(),authorId:randomUUID(),threadId:randomUUID(),text:'private 正文 🧠'};
 const envelope=await sealBrainMessage(message,keys.publicKey,'roster-1');
 expect(JSON.stringify(envelope)).not.toContain(message.text);
 expect(await openBrainMessage(envelope,keys.privateJwk)).toEqual(message);
 for(const bad of [{...envelope,recipientId:randomUUID()},{...envelope,id:randomUUID()},{...envelope,roster:'other'},{...envelope,ciphertext:envelope.ciphertext.slice(0,-4)+'AAAA'}]){
  await expect(openBrainMessage(bad,keys.privateJwk)).rejects.toThrow();
 }
 const other=await createBrainKey(randomUUID(),randomUUID());
 await expect(openBrainMessage(envelope,other.privateJwk)).rejects.toThrow();
});
