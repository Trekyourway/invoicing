import test from 'node:test';
import assert from 'node:assert/strict';
import {matchCredits,nameMatches,summary,RESULT} from '../src/bank/matching.mjs';
import {ledgerRows,openPayments,money} from '../src/bank/sheet-rows.mjs';
const credit=(date,amount,description,reference='')=>({date,amount,description,reference,accountTail:'766'});
const row=(date,amount,payer,client,notes='',method='העברה בנקאית')=>({date,amount,payer,client,notes,method,kind:'הכנסה'});
const open=(id,client,balance)=>({id,client,balance});
const one=(c,ledger=[],o=[])=>matchCredits({credits:[c],ledger,open:o})[0];
test('a recorded payment never matches a remaining balance of the same amount',()=>{
  const ledger=[row('2026-12-17',2200,'עמותת הדגמה','דנה לוי')],o=[open('S-1','דנה לוי / עמותת הדגמה',2200)];
  assert.equal(one(credit('2026-12-17',2200,'העברה מאת עמותת הדגמה'),ledger,o).result,RESULT.ASK);
  assert.equal(one(credit('2026-12-17',2200,'העברה מאת עמותת הדגמה'),ledger,o).reason,'possibly_recorded');
  assert.equal(one(credit('2026-12-17',2200,'x','3999'),[{...ledger[0],notes:'אסמכתת בנק 3999/1'}],o).result,RESULT.RECORDED);
});
test('bank reference must match as a whole number',()=>{
  assert.equal(one(credit('2026-12-17',100,'x','600')
,[row('2026-12-17',100,'a','b','אסמכתא 6001')]).result,RESULT.ASK);
  assert.equal(one(credit('2026-12-17',100,'x','6001'),[row('2026-12-17',100,'a','b','אסמכתא 16001')]).result,RESULT.ASK);
});
test('one ledger row covers one credit only',()=>{
  const ledger=[row('2026-12-17',400,'א','ב','אסמכתא 5001')];
  const r=matchCredits({credits:[credit('2026-12-17',400,'x','5002'),credit('2026-12-17',400,'x','5001')],ledger,open:[]});
  assert.deepEqual(r.map(x=>x.result),[RESULT.ASK,RESULT.RECORDED]);
});
test('Bit payout, interest and refunds never become a client payment',()=>{
  for(const d of ['משיכה מ-bit','העברה מביט','זיכוי ביט לחשבון','PayBox','ריבית פיקדון','החזר חיוב'])
    assert.equal(one(credit('2026-12-20',1000,d),[],[open('S','דנה לוי',1000)]).result,RESULT.NOT_CLIENT,d);
  assert.notEqual(one(credit('2026-12-20',1000,'ביטון דנה'),[],[]).result,RESULT.NOT_CLIENT);
});
test('name and amount together are required for a ready suggestion',()=>{
  const o=[open('S-1','דנה לוי',1000),open('S-2','יוסי כהן',1000)];
  const r=one(credit('2026-12-25',1000,'העברה מאת לוי דנה'),[],o);
  assert.equal(r.result,RESULT.CONFIRM);assert.equal(r.options[0].id,'S-1');
  assert.equal(one(credit('2026-12-25',1000,'העברה'),[],o).reason,'name_not_recognised');
  assert.equal(one(credit('2026-12-25',700,'דנה לוי'),[],o).reason,'amount_differs');
  assert.equal(one(credit('2026-12-25',5,'משהו'),[],o).reason,'unknown_payment');
  assert.equal(one(credit('2026-12-25',1000,'רון לוי'),[],o).result,RESULT.ASK);
});
test('a company that paid for this client before is recognised',()=>{
  const ledger=[row('2026-11-01',300,'אור הדגמה בע״מ (ח.פ. 500000000)','דנה לוי')];
  assert.equal(one(credit('2026-12-25',1000,'אור הדגמה בעמ'),ledger,[open('S-1','דנה לוי',1000)]).result,RESULT.CONFIRM);
});
test('two credits for one open payment both need an answer',()=>{
  const r=matchCredits({credits:[credit('2026-12-25',1000,'דנה לוי','1111'),credit('2026-12-26',1000,'דנה לוי','2222')],ledger:[],open:[open('S-1','דנה לוי',1000)]});
  assert.ok(r.every(x=>x.result===RESULT.ASK&&x.reason==='two_credits_one_payment'));
  assert.equal(summary(r).NEEDS_ANSWER,2);
});
test('sheets are read by column title and fail closed when it changes',()=>{
  const h=['הערות קבלה','תאריך הכנסה','גורם','אמצעי','סכום (₪)','סוג פעולה','שם הלקוח'];
  assert.deepEqual(ledgerRows([h,['n','17/12/2026','p','Bit','₪1,200.00','הכנסה','c'],['','','','סה״כ','₪9.00']]),[{date:'2026-12-17',payer:'p',method:'Bit',amount:1200,kind:'הכנסה',notes:'n',client:'c'}]);
  assert.throws(()=>ledgerRows([h.slice(1)]),/sheet_columns_changed/);
  assert.deepEqual(openPayments([['לקוח','יתרה לפי אסמכתאות ₪','מזהה התקשרות'],['a','0 ₪','S-1'],['b','1,000 ₪','S-2'],['c','','S-3']]),[{id:'S-2',client:'b',balance:1000}]);
  assert.equal(money('0.'),0);assert.equal(money('כ-5'),null);assert.equal(nameMatches('',['דנה']),false);
});
