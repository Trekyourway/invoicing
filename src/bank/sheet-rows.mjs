import {BankReaderError} from './errors.mjs';
const s=v=>String(v??'').trim();
export function money(v){
  if(typeof v==='number')return Number.isFinite(v)?v:null;
  const t=s(v).replace(/[₪,\s\u200e\u200f]/g,'');
  return t!==''&&/^-?\d+(\.\d+)?\.?$/.test(t)?Number(t):null;
}
function dateIso(v){
  const m=/^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s(v));
  return m?`${m[3]}-${m[2]}-${m[1]}`:null;
}
// Columns are found by title, never by position, so a moved column cannot shift data.
function columns(header,names){
  const out={};
  for(const [key,title] of Object.entries(names)){
    const hits=(header||[]).map((h,i)=>s(h)===title?i:-1).filter(i=>i>=0);
    if(hits.length!==1)throw new BankReaderError('sheet_columns_changed');
    out[key]=hits[0];
  }
  return out;
}
export function ledgerRows(values){
  const c=columns(values?.[0],{date:'תאריך הכנסה',payer:'גורם',method:'אמצעי',amount:'סכום (₪)',kind:'סוג פעולה',notes:'הערות קבלה',client:'שם הלקוח'});
  return values.slice(1).map(r=>({date:dateIso(r[c.date]),payer:s(r[c.payer]),method:s(r[c.method]),amount:money(r[c.amount]),kind:s(r[c.kind]),notes:s(r[c.notes]),client:s(r[c.client])}))
    .filter(r=>r.date&&r.amount>0&&r.kind==='הכנסה');
}
export function openPayments(values){
  const c=columns(values?.[0],{client:'לקוח',balance:'יתרה לפי אסמכתאות ₪',id:'מזהה התקשרות'});
  return values.slice(1).map(r=>({id:s(r[c.id]),client:s(r[c.client]),balance:money(r[c.balance])}))
    .filter(r=>r.id&&r.client&&r.balance>0);
}
