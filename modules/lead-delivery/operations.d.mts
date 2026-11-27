export const VERSION: string;
export class DeliveryFailure extends Error { kind: 'retry'|'failed'|'uncertain'; constructor(kind:'retry'|'failed'|'uncertain', code?:string); }
export function durableWrite(file:string,value:string):void;
export function fingerprint(value:unknown):string;
export interface Operation { key:string; payload:any; fingerprint:string; state:'queued'|'sending'|'sent'|'failed'|'uncertain'; firstAt:number; nextAt:number; attempts:number; receipt?:any; error?:string; }
export interface OperationStats { version:string; ok:boolean; states:Record<string,number>; pending:number; uncertain:number; failed:number; last_tick_age_seconds?:number|null; blocked_claims:number; oldest_pending_seconds:number; storage_error?:boolean; }
export function createOperations(options:{directory:()=>string;now?:()=>number}): {
 heartbeat():void;
 enqueue(key:string,payload:unknown):Operation; run(key:string,send:(payload:any)=>Promise<object>):Promise<Operation|null>;
 read(key:string):Operation|null; records():Operation[]; stats():OperationStats;
 resolve(key:string,options:{receipt?:object;confirmedAbsent?:boolean}):Operation;
};
