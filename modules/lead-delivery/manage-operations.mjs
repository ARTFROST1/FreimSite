/** Stop all workers before resolving. Never prints payloads or contact details. */
import { readFileSync } from 'node:fs';
import { createOperations } from './operations.mjs';
const args=process.argv.slice(2),value=name=>args[args.indexOf(name)+1];
if (!args.includes('--directory')) throw new Error('--directory required');
const queue=createOperations({directory:()=>value('--directory')});
if (!args.includes('--key')) console.log(JSON.stringify(queue.records().map(r=>({key:r.key,state:r.state,attempts:r.attempts,firstAt:r.firstAt,error:r.error})),null,2));
else {
 const receipt=args.includes('--receipt-file')?JSON.parse(readFileSync(value('--receipt-file'),'utf8')):undefined;
 if (receipt && (!receipt.message_id || !receipt.chat_id)) throw new Error('Verified chat_id/message_id required');
 const r=queue.resolve(value('--key'),{receipt,confirmedAbsent:args.includes('--retry-confirmed-absent')});
 console.log(JSON.stringify({key:r.key,state:r.state}));
}
