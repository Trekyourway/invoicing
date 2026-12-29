// Decides what an incoming credit probably is. It never issues or authorises a receipt.
export const RESULT={
  RECORDED:'ALREADY_RECORDED',   // the ledger already holds this payment
  NOT_CLIENT:'NOT_A_CLIENT_PAYMENT', // Bit/PayBox payout, interest, refund and similar
  CONFIRM:'READY_TO_CONFIRM',    // one open payment, same amount and same name
  ASK:'NEEDS_ANSWER'
};
const TRANSFER='העברה בנקאית';
// Bit/PayBox payouts bundle payments that already have their own receipts.
const INTERNAL=[/(^|[^א-תa-z])[מבלה]?-?(bit|ביט|paybox|פייבוקס|פיי ?בוקס)([^א-תa-z]|$)/i,/ריבית/,/פי?קדון/,/החזר/,/ביטול/,/משכורת/,/ביטוח לאומי/,/מס הכנסה/,/מע["״']?מ/];
const NOISE=new Set(['בעמ','עמ','חברת','חברה','קבוצת','העברה','מאת','זיכוי','של','את','עם','ליווי','בנק','חשבון']);
const DAY=86400000;
const days=(a,b)=>Math.abs(Date.parse(a)-Date.parse(b))/DAY;
const cents=n=>Math.round(n*100);
const words=t=>new Set(String(t||'').toLowerCase().replace(/["״'׳]/g,'').split(/[^א-תa-z0-9]+/).filter(w=>w.length>1&&!NOISE.has(w)&&!/^\d+$/.test(w)));
const hasReference=(notes,ref)=>/^\d{4,}$/.test(ref)&&new RegExp(`(^|\\D)${ref}(\\D|$)`).test(notes);

export function nameMatches(description,names){
  const d=words(description);
  return names.some(name=>{
    const n=[...words(name)];
    if(!n.length)return false;
    const hits=n.filter(w=>d.has(w)).length;
    return hits>=Math.min(2,n.length);
  });
}
export function matchCredits({credits,ledger,open}){
  const usedLedger=new Set();
  const results=credits.map(credit=>({credit}));
  const take=(r,test)=>{
    const i=ledger.findIndex((row,k)=>!usedLedger.has(k)&&row.method===TRANSFER&&cents(row.amount)===cents(r.credit.amount)&&test(row));
    if(i<0)return false;
    usedLedger.add(i);r.result=RESULT.RECORDED;return true;
  };
  // Exact bank reference first, across all credits, so a weaker date match cannot steal its row.
  for(const r of results)take(r,row=>days(row.date,r.credit.date)<=7&&hasReference(row.notes,r.credit.reference));
  for(const r of results){
    if(r.result)continue;
    if(INTERNAL.some(x=>x.test(r.credit.description))){r.result=RESULT.NOT_CLIENT;continue;}
    const near=ledger.some((row,k)=>!usedLedger.has(k)&&row.method===TRANSFER&&cents(row.amount)===cents(r.credit.amount)&&days(row.date,r.credit.date)<=3);
    if(near){r.result=RESULT.ASK;r.reason='possibly_recorded';r.options=[];continue;}
    // Payer and client often differ (a company pays for a person), so learn the payer names used before.
    const named=open.filter(o=>nameMatches(r.credit.description,[o.client,...ledger.filter(l=>l.client&&l.client===o.client).map(l=>l.payer)]));
    const same=open.filter(o=>cents(o.balance)===cents(r.credit.amount));
    const both=same.filter(o=>named.includes(o));
    if(both.length===1){r.result=RESULT.CONFIRM;r.options=both;continue;}
    r.result=RESULT.ASK;
    r.options=both.length?both:named.length?named:same;
    r.reason=both.length>1?'several_open_payments':named.length?'amount_differs':same.length?'name_not_recognised':'unknown_payment';
  }
  // Two credits for one open payment: neither is certain any more.
  for(const r of results.filter(x=>x.result===RESULT.CONFIRM)){
    const rivals=results.filter(x=>x!==r&&x.options?.length===1&&x.options[0].id===r.options[0].id&&(x.result===RESULT.CONFIRM||x.clash));
    if(rivals.length){for(const x of [r,...rivals]){x.clash=true;}}
  }
  for(const r of results)if(r.clash){r.result=RESULT.ASK;r.reason='two_credits_one_payment';delete r.clash;}
  return results;
}
export const summary=results=>Object.fromEntries(Object.values(RESULT).map(k=>[k,results.filter(r=>r.result===k).length]));
