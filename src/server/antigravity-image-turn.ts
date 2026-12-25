import {createHash} from 'node:crypto';

// Only a confirmed user step is recorded in the existing delivery journal.
// The step ID includes the original Antigravity conversation ID.
export function antigravityImageTurn(item:{id:string;text:string}){
  return 'ag-image-'+createHash('sha256').update(JSON.stringify([item.id,item.text])).digest('hex');
}
