import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {assertMayRunUnattended} from '../src/bank/previous-run.mjs';
import {launch} from 'puppeteer-core';
import {startFakeBank,op} from './fixtures/fake-discount.mjs';
import {readDiscountOperations,waitForLogin,loginState,DISCOUNT_ORIGIN} from '../src/bank/discount-client.mjs';
import {isAllowedRequest,phaseAfterNavigation,PHASES} from '../src/bank/request-guard.mjs';
import {incomingCredits} from '../src/bank/credits.mjs';
import {openSealed,sealForReader} from '../src/bank/envelope.mjs';
import {readerConfig,runReader} from '../src/bank/run.mjs';
import {publicCode} from '../src/bank/errors.mjs';

const credentials={id:'000000000',password:'fake-pass',code:'fake1'};
const OPS=[op('20261217',500,4001,'העברה מאת חברת הדגמה'),op('20261218',-90.5,4002,'תשלום יוצא')];
async function withBank(options,fn){
  const bank=await startFakeBank(options);
  const browser=await launch({channel:'chrome',headless:true,args:process.getuid?.()===0?['--no-sandbox']:[]});
  try{return await fn(bank,browser);}finally{await browser.close();await bank.stop();}
}
test('real browser: signs in once, reads, and every action after sign-in is blocked',async()=>{
  await withBank({operations:OPS,future:[op('20270101',9999,1,'עתידי')]},async(bank,browser)=>{
    const raw=await readDiscountOperations({browser,credentials,fromDate:'20261201',origin:bank.origin,timeoutMs:15000});
    assert.deepEqual(incomingCredits(raw),[{date:'2026-12-17',amount:500,reference:'4001',description:'העברה מאת חברת הדגמה',accountTail:'766'}]);
    assert.equal(bank.hits.filter(h=>h.path==='/signin').length,1);
    const firstRead=bank.hits.findIndex(h=>h.path.startsWith('/Titan/'));
    assert.ok(firstRead>0);
    assert.ok(bank.hits.slice(firstRead).every(h=>h.method==='GET'&&h.path.startsWith('/Titan/gatewayAPI/')),'only the two read addresses: '+bank.hits.map(h=>h.method+' '+h.path).join(', '));
    assert.ok(!bank.hits.some(h=>h.path==='/transfer'),'no action from the first moment after sign-in');
    assert.match(bank.hits.at(-1).query,/FromDate=20261201/);
  });
});
for(const [outcome,code] of [['renew','password_change_required'],['rejected','login_rejected'],['otp','extra_verification_or_timeout']]){
  test(`stops after one attempt: ${outcome}`,async()=>{
    await withBank({outcome},async(bank,browser)=>{
      await assert.rejects(readDiscountOperations({browser,credentials,fromDate:'20261201',origin:bank.origin,timeoutMs:3000}),e=>e.code===code);
      assert.equal(bank.hits.filter(h=>h.path==='/signin').length,1);
      assert.ok(!bank.hits.some(h=>h.path.startsWith('/Titan/')||h.path==='/transfer'));
    });
  });
}
test('request guard',()=>{
  const g=(url,method,phase)=>isAllowedRequest({url,method,phase,origin:DISCOUNT_ORIGIN});
  const read=DISCOUNT_ORIGIN+'/Titan/gatewayAPI/userAccountsData';
  assert.equal(g(read,'GET',PHASES.READ),true);
  assert.equal(g(read,'POST',PHASES.READ),false);
  assert.equal(g(DISCOUNT_ORIGIN+'/Titan/gatewayAPI/transfer','GET',PHASES.READ),false);
  assert.equal(g(DISCOUNT_ORIGIN+'/Titan/gatewayAPI/lastTransactions/a/../../transfer/Date','GET',PHASES.READ),false);
  assert.equal(g('https://evil.example/x','POST',PHASES.LOGIN),false);
  assert.equal(g('https://start.telebank.co.il.evil.example/','GET',PHASES.LOGIN),false);
  assert.equal(g('http://start.telebank.co.il/','GET',PHASES.LOGIN),false);
  assert.equal(g(read,'GET','other'),false);
});
test('a sign-in that finished before polling started is recognised',async()=>{
  const page={url:()=>DISCOUNT_ORIGIN+'/apollo/retail2/#/MY_ACCOUNT_HOMEPAGE',$eval:async()=>false};
  assert.equal(await waitForLogin(page,DISCOUNT_ORIGIN,1000,DISCOUNT_ORIGIN+'/login/#/LOGIN_PAGE'),'signed_in');
});
test('the guard only ever becomes stricter',()=>{
  const n=(p,path)=>phaseAfterNavigation(p,DISCOUNT_ORIGIN+path,DISCOUNT_ORIGIN);
  assert.equal(n(PHASES.LOGIN,'/apollo/retail2/'),PHASES.READ);
  assert.equal(n(PHASES.LOGIN,'/apollo/core/x.html'),PHASES.LANDING);
  assert.equal(n(PHASES.LANDING,'/login/'),PHASES.LANDING);
  assert.equal(n(PHASES.READ,'/login/'),PHASES.READ);
  assert.equal(isAllowedRequest({url:DISCOUNT_ORIGIN+'/x',method:'POST',phase:PHASES.LANDING,origin:DISCOUNT_ORIGIN}),false);
});
test('sign-in result is never guessed',()=>{
  const o=DISCOUNT_ORIGIN;
  assert.equal(loginState(o+'/apollo/retail3/#/MY_ACCOUNT_HOMEPAGE',o),'signed_in');
  assert.equal(loginState(o+'/apollo/unknown',o),'waiting');
  assert.equal(loginState('https://elsewhere.example/apollo/retail/',o),'elsewhere');
});
test('changed bank format stops instead of dropping money silently',()=>{
  const x=o=>()=>incomingCredits([{accountTail:'1',operations:[o]}]);
  assert.throws(x(op('20261301',5,1,'x')),/transactions_format_changed/);
  assert.throws(x({...op('20261201',5,1,'x'),OperationAmount:'5'}),/transactions_format_changed/);
});
const env={GITHUB_REPOSITORY:'Trekyourway/invoicing',GITHUB_REF:'refs/heads/main',DISCOUNT_ID:'1',DISCOUNT_PASSWORD:'2',DISCOUNT_CODE:'3'};
test('gates: trusted branch and credentials are all required',()=>{
  assert.equal(readerConfig(env,{now:Date.parse('2026-12-29T00:00:00Z')}).fromDate,'20261215');
  for(const [k,v,code] of [['GITHUB_REF','refs/heads/x','untrusted_repository_ref'],['DISCOUNT_CODE','','credentials_missing'],['BANK_READER_MODE','issue','invalid_mode'],['BANK_READER_MODE','preview','preview_key_missing'],['BANK_READER_DAYS','999','invalid_days']])
    assert.throws(()=>readerConfig({...env,[k]:v}),e=>e.code===code);
});
test('public output holds no bank data; the preview opens only with its private key',async()=>{
  const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  let saved;
  const out=await runReader({config:{mode:'preview',publicKey},read:async()=>[{accountTail:'766',operations:OPS}],save:async x=>{saved=x;}});
  assert.deepEqual(out,{bank_reader:'COMPLETE',mode:'preview',encrypted_output:true,receipts_issued:0});
  assert.doesNotMatch(JSON.stringify(saved),/הדגמה|4001/);
  assert.equal(openSealed(saved,privateKey).credits[0].amount,500);
  const other=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).privateKey;
  assert.throws(()=>openSealed(saved,other));
  assert.throws(()=>sealForReader({},'nope'));
  assert.equal(publicCode(new Error('password=secret')),'unexpected_failure');
});
test('after a failure the schedule stays stopped until a person runs it',async()=>{
  const run=(event,reply)=>assertMayRunUnattended({event,repo:'o/r',token:'t',fetchFn:async()=>reply});
  const last=c=>({ok:true,json:async()=>({workflow_runs:c?[{conclusion:c}]:[]})});
  await run('schedule',last('success'));await run('schedule',last(null));await run('workflow_dispatch',last('failure'));
  for(const c of ['failure','timed_out','cancelled'])await assert.rejects(run('schedule',last(c)),/stopped_after_previous_failure/);
  await assert.rejects(run('schedule',{ok:false}),/previous_run_unknown/);
});
test('without stored credentials the run does nothing',()=>{
  const r=spawnSync(process.execPath,['src/bank-reader-once.mjs'],{cwd:new URL('..',import.meta.url),env:{PATH:process.env.PATH,DISCOUNT_ID:'1'},encoding:'utf8'});
  assert.equal(r.status,0);assert.match(r.stdout,/NOT_CONFIGURED/);
});
test('the reader cannot issue receipts',async()=>{
  const at=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
  for(const f of ['src/bank-reader-once.mjs','src/bank/run.mjs','src/bank/matching.mjs','src/bank/discount-client.mjs'])
    assert.doesNotMatch(await at(f),/hyp\.mjs|createDoc|receipt-issue|receipt-executor/);
  const wf=await at('.github/workflows/bank-reader.yml');
  assert.doesNotMatch(wf,/HYP_|: write/);
});
