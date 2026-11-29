import crypto from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {decryptReceipt,opaquePaymentKey} from './receipt-crypto.mjs';
import {decryptPrivateResult} from './private-result.mjs';

const REQUEST_ID='45dc9334-4b4c-4c3f-ae78-8881e1dc7109';
const SESSION_PUBLIC_KEY="-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAxW6fvFAqFmNuvQsGpHQO\nIztfs2WDuD+VVNVkey6xPg349gkJl+q2f0n2h5rRPg8/NCAQH3KVFASUk+x9+x/R\nI2bWlYmRNv8mtG9iiNZX99vVs9tPqdIAfgT5SbOwltcMHf819RxeEeoq7HvwFdGQ\nGJVf7zJleI/vQyDbNIhYfpgtT7z5I8D8nYE+PNXsvkAJVYvN7Q452cp7afKEuxk7\n1IIP04LbBBJbJOAjKU/lTQRAbgAwEtD6xXt3urxwknlF+QZ19QHnFobUjStVjBuT\nU1y5aBPP8uV3GH2uJ0bG248t0i/HDXo3uK9Xp+fpZmN/DhS2+aoQ9ifuZORrLwZC\ngAxaYykoZy8BPzhhmrkKkpUh05FOCiRM/rVJf6+9kFCoM4U//pAjpKOi7zuYuxTt\nlxI7Qu91Xw+Cl35IxLs1pgEQb5DbgpkUSyycX/YJcKPn76UohHqg8OzEH4rcASdD\n6KsM0MYveL6wVHYjG6JmyHqXPNSziROaRI+4negAZDIBAgMBAAE=\n-----END PUBLIC KEY-----";
const MAX=20*1024*1024;
const env=process.env;
// One-time, owner-requested readback. No createDoc, no mail, no payment changes.
if(env.GITHUB_REPOSITORY!=='Trekyourway/invoicing'||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_EVENT_NAME!=='push')throw Error('untrusted_run');
let stage='load_request';
try {
  const key=Buffer.from(env.RECEIPT_PRIVATE_KEY_B64||'','base64').toString('utf8');
  const request=JSON.parse(await readFile(new URL('../requests/'+REQUEST_ID+'.enc.json',import.meta.url),'utf8'));
  if(request.id!==REQUEST_ID)throw Error('wrong_request');
  stage='decrypt_request';
  const payment=decryptReceipt(request,key);
  const stateKey=opaquePaymentKey(payment,key);
  stage='load_state';
  const state=JSON.parse(await readFile(new URL('../receipts/state/'+stateKey+'.json',import.meta.url),'utf8'));
  if(!['ISSUED','ISSUED_CHECK_DELIVERY'].includes(state.status))throw Error('not_issued');
  stage='decrypt_metadata';
  const doc=decryptPrivateResult(state.private_result,key);
  if(!doc.documentNumber||!doc.pdfUrl)throw Error('missing_document_metadata');
  stage='download_pdf';
  let pdf=Buffer.alloc(0), pdfIssue='', redirectHost='';
  try{
  let url=new URL(doc.pdfUrl), response;
  for(let i=0;i<4;i++){
    const provider=/(^|\.)(ezcount\.co\.il|hyp\.co\.il)$/.test(url.hostname);
    const signedStorage=i>0&&(/(^|\.)s3[.-][a-z0-9-]+\.amazonaws\.com$|(^|\.)s3\.amazonaws\.com$|\.cloudfront\.net$|\.blob\.core\.windows\.net$/.test(url.hostname));
    if(url.protocol!=='https:'||url.username||url.password||url.port||!(provider||signedStorage)){
      redirectHost=url.hostname;throw Error('unsafe_pdf_host');
    }
    response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(20000)});
    if(response.status>=300&&response.status<400){url=new URL(response.headers.get('location'),url);continue;}
    break;
  }
  if(!response?.ok||Number(response.headers.get('content-length'))>MAX)throw Error('pdf_http_or_size_'+(response?.status||0));
  const chunks=[];let total=0;
  for await(const chunk of response.body){total+=chunk.length;if(total>MAX)throw Error('pdf_too_large');chunks.push(Buffer.from(chunk));}
  pdf=Buffer.concat(chunks);
  if(pdf.subarray(0,5).toString()!=='%PDF-'||!pdf.subarray(-2048).includes(Buffer.from('%%EOF')))throw Error('not_pdf');
  }catch(e){ pdf=Buffer.alloc(0); pdfIssue=/^(unsafe_pdf_host|pdf_http_or_size_[0-9]{1,3}|pdf_too_large|not_pdf)$/.test(e?.message||'')?e.message:'pdf_fetch_error'; }
  stage='encrypt_export';
  // All document metadata and bytes are encrypted locally BEFORE artifact upload.
  // The matching private key remains in the private, temporary requesting workspace.
  const k=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',k,iv);
  cipher.setAAD(Buffer.from(REQUEST_ID));
  const payload=JSON.stringify({request_id:REQUEST_ID,document_number:doc.documentNumber,pdf_url:doc.pdfUrl,pdf_issue:pdfIssue,redirect_host:redirectHost,sha256:crypto.createHash('sha256').update(pdf).digest('hex'),pdf_base64:pdf.toString('base64')});
  const ciphertext=Buffer.concat([cipher.update(payload,'utf8'),cipher.final()]);
  await writeFile('receipt-export.enc.json',JSON.stringify({version:1,id:REQUEST_ID,key:crypto.publicEncrypt({key:SESSION_PUBLIC_KEY,oaepHash:'sha256'},k).toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')}),{mode:0o600});
  console.log(JSON.stringify({readback:'encrypted',pdf_available:pdf.length>0,pdf_issue:pdfIssue,documents_issued:0}));
} catch {
  // Never allow URL, document metadata or private data into the public logs.
  console.error('readback_failed_without_issuance: '+stage);
  process.exitCode=1;
}
