import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp, mkdir, writeFile, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {encryptReceipt,opaquePaymentKey,decryptReceipt} from '../src/receipt-crypto.mjs';
import {encryptPrivateResult} from '../src/private-result.mjs';

test('read-only reconciliation audits exact API output presence without exposing private metadata or issuing',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'yourway-ledger-audit-'));
  try {
    await mkdir(join(dir,'src'));await mkdir(join(dir,'requests'));
    for(const name of ['ledger-reconcile-once.mjs','receipt-crypto.mjs','private-result.mjs','ledger-sync.mjs','receipt-readback.mjs'])await copyFile(new URL('../src/'+name,import.meta.url),join(dir,'src',name));
    const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
    const p={customer_name:'SYNTHETIC_CLIENT',customer_email:'synthetic@example.test',description:'Synthetic',payment_method:'bit',payment_date:'2026-11-29',amount_ils:100,owner_confirmed_received:true,owner_authorizes_issue:true};
    const request=encryptReceipt(p,publicKey),key=opaquePaymentKey(decryptReceipt(request,privateKey),privateKey);
    const state={status:'ISSUED',email_acknowledged:true,private_result:encryptPrivateResult({document_id:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',document_number:'987654321',pdf_url:'https://files.ezcount.co.il/private-test'},privateKey)};
    await writeFile(join(dir,'requests',request.id+'.enc.json'),JSON.stringify(request));
    await writeFile(join(dir,'state.json'),JSON.stringify(state));
    await writeFile(join(dir,'mock.mjs'),`import {readFileSync} from 'node:fs';globalThis.fetch=async(url,options)=>{if(url!=='https://api.github.com/repos/Trekyourway/invoicing/contents/receipts/state/${key}.json'||options?.method&&options.method!=='GET')throw Error('unexpected network action');return {ok:true,status:200,json:async()=>({content:readFileSync(new URL('./state.json',import.meta.url)).toString('base64')})};};`);
    const env={PATH:process.env.PATH,GITHUB_REPOSITORY:'Trekyourway/invoicing',GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'push',GITHUB_TOKEN:'FAKE_TOKEN',RECEIPT_PRIVATE_KEY_B64:Buffer.from(privateKey).toString('base64')};
    const result=spawnSync(process.execPath,['--import',join(dir,'mock.mjs'),join(dir,'src','ledger-reconcile-once.mjs')],{env,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);const logs=result.stdout.trim().split('\n').map(JSON.parse);
    assert.deepEqual(logs[0],{request_id:request.id,receipt_status:'ISSUED',document_number_available:true,document_uuid_available:true,pdf_available:true,email_acknowledged:true});
    assert.equal(logs[1].ledger_sync,'NOT_CONFIGURED');assert.equal(logs[1].documents_issued,0);
    for(const secret of ['SYNTHETIC_CLIENT','synthetic@example.test','987654321','aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee','private-test','FAKE_TOKEN','PRIVATE KEY'])assert.ok(!result.stdout.includes(secret));
    const scheduled=spawnSync(process.execPath,['--import',join(dir,'mock.mjs'),join(dir,'src','ledger-reconcile-once.mjs')],{env:{...env,GITHUB_EVENT_NAME:'schedule'},encoding:'utf8'});
    assert.deepEqual(JSON.parse(scheduled.stdout),{ledger_sync:'NOT_CONFIGURED',documents_issued:0});
  } finally {await rm(dir,{recursive:true,force:true});}
});
