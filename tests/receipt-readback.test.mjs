import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {downloadProviderPdf,writeReceiptReadback,decryptReadback} from '../src/receipt-readback.mjs';
import {encryptReceipt,decryptReceipt} from '../src/receipt-crypto.mjs';
const keyPair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
const uuid='11111111-2222-4333-8444-555555555555';
const pdf=Buffer.from('%PDF-1.4\nfixture only\n%%EOF\n');
const url='https://files.ezcount.co.il/test';
test('read-only provider redirect downloads PDF without forwarding credentials',async()=>{
 let n=0;const result=await downloadProviderPdf(url,async(u,init)=>{
   n++;assert.equal(init.redirect,'manual');assert.equal(init.headers,undefined);
   if(n===1)return new Response(null,{status:302,headers:{location:'https://example.s3.eu-central-1.amazonaws.com/fake'}});
   assert.equal(u.hostname,'example.s3.eu-central-1.amazonaws.com');return new Response(pdf);
 });
 assert.equal(n,2);assert.deepEqual(result,pdf);
});
test('rejects arbitrary redirects, HTML, and direct untrusted storage host',async()=>{
 await assert.rejects(downloadProviderPdf(url,async()=>new Response(null,{status:302,headers:{location:'https://example.org/secret'}})),/unsafe_pdf_host/);
 await assert.rejects(downloadProviderPdf(url,async()=>new Response('<html>not pdf</html>')),/not_pdf/);
 await assert.rejects(downloadProviderPdf('https://example.s3.amazonaws.com/file',async()=>{throw Error('must not fetch')}),/unsafe_pdf_host/);
});
test('archive key is bound to encrypted owner request; readback is encrypted with checksum',async()=>{
 const raw={customer_name:'Example company',client_name:'Example person',customer_email:'test@example.test',description:'fixture',payment_method:'bit',amount_ils:1,payment_date:'2026-11-01',owner_confirmed_received:true,owner_authorizes_issue:true,archive_public_key:keyPair.publicKey};
 const encrypted=encryptReceipt(raw,keyPair.publicKey,{uuid});const payment=decryptReceipt(encrypted,keyPair.privateKey);assert.equal(payment.customer_name,raw.customer_name);assert.equal(payment.client_name,raw.client_name);
 const dir=await mkdtemp(join(tmpdir(),'receipt-readback-'));
 try{
  const status=await writeReceiptReadback({requestId:uuid,publicKey:payment.archive_public_key,documentNumber:'TEST123',documentId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',pdfUrl:url,outputDir:dir,fetchFn:async()=>new Response(pdf)});
  assert.equal(status.pdf_available,true);
  const envelope=JSON.parse(await readFile(join(dir,uuid+'.enc.json'),'utf8'));
  const stringified=JSON.stringify(envelope); assert.ok(!stringified.includes('TEST123')&&!stringified.includes('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')&&!stringified.includes(url)&&!stringified.includes(pdf.toString('base64')));
  const verified=decryptReadback(envelope,keyPair.privateKey,uuid);
  assert.equal(verified.documentNumber,'TEST123');assert.equal(verified.documentId,'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');assert.deepEqual(verified.pdf,pdf);assert.throws(()=>decryptReadback(envelope,keyPair.privateKey,crypto.randomUUID()),/wrong_archive_request/);
  const partial=await writeReceiptReadback({requestId:uuid,publicKey:payment.archive_public_key,documentNumber:'TEST123',pdfUrl:url,outputDir:dir,fetchFn:async()=>new Response('',{status:404})});
  assert.equal(partial.pdf_available,false);
  const legacy=decryptReadback(JSON.parse(await readFile(join(dir,uuid+'.enc.json'),'utf8')),keyPair.privateKey,uuid);assert.equal(legacy.pdf.length,0);assert.equal(legacy.documentId,'');
 }finally{await rm(dir,{recursive:true,force:true});}
});
