import {BankReaderError} from './errors.mjs';
const text=v=>String(v??'').replace(/[\u200e\u200f\u202a-\u202e]/g,'').replace(/\s+/g,' ').trim();
function iso(d){
  const m=/^(\d{4})(\d{2})(\d{2})$/.exec(String(d??''));
  if(!m)return null;
  const s=`${m[1]}-${m[2]}-${m[3]}`;
  const t=new Date(s+'T00:00:00Z');
  return Number.isFinite(t.getTime())&&t.toISOString().slice(0,10)===s?s:null;
}
// Keep only money that came in, and only the four fields needed to recognise it.
// Balance, full account number and outgoing payments are dropped here.
export function incomingCredits(accounts){
  const credits=[];
  for(const {accountTail,operations} of accounts){
    for(const op of operations){
      const amount=op?.OperationAmount;
      if(typeof amount!=='number'||!Number.isFinite(amount))throw new BankReaderError('transactions_format_changed');
      if(amount<=0)continue;
      const date=iso(op.OperationDate);
      if(!date)throw new BankReaderError('transactions_format_changed');
      credits.push({date,amount:Math.round(amount*100)/100,reference:text(op.OperationNumber).slice(0,60),description:text(op.OperationDescriptionToDisplay).slice(0,200),accountTail});
    }
  }
  return credits.sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0);
}
