import {readFile,readdir} from 'node:fs/promises';
import {decryptReceipt,opaquePaymentKey} from './receipt-crypto.mjs';
import {accessToken,syncToLedger} from './ledger-sync.mjs';
import {decryptPrivateResult} from './private-result.mjs';
import {writeReceiptReadback} from './receipt-readback.mjs';

const env=process.env;
if(env.GITHUB_REPOSITORY!=='Trekyourway/invoicing'||env.GITHUB_REF!=='refs/heads/main')throw Error('untrusted_repository_ref');
const configured=Boolean(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON_B64 || (env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&env.GOOGLE_REFRESH_TOKEN));
// On code updates and manual runs, diagnose whether the original API response contains
// usable fields. No plaintext metadata is emitted and no HYP issuance is possible.
const metadataAudit=env.GITHUB_EVENT_NAME==='push'||env.GITHUB_EVENT_NAME==='workflow_dispatch';
if(!configured&&!metadataAudit){console.log(JSON.stringify({ledger_sync:'NOT_CONFIGURED',documents_issued:0}));process.exit(0);}
if(!env.RECEIPT_PRIVATE_KEY_B64||!env.GITHUB_TOKEN)throw Error('missing_sync_configuration');
const privateKey=Buffer.from(env.RECEIPT_PRIVATE_KEY_B64,'base64').toString('utf8');
if(!privateKey.includes('BEGIN PRIVATE KEY'))throw Error('invalid_decryption_configuration');
const token=configured?await accessToken(env):null;
const dir=new URL('../requests/',import.meta.url);
const files=(await readdir(dir)).filter(name=>/^[0-9a-f-]{36}\.enc\.json$/.test(name)).sort();
if(files.length>500)throw Error('receipt_queue_exceeds_safe_limit');
let updated=0,unchanged=0,pending=0,review=0,skippedOtherYear=0,documentNumbersSaved=0,pdfLinksSaved=0,metadataMissing=0;
for(const file of files){
  try{
    const envelope=JSON.parse(await readFile(new URL('../requests/'+file,import.meta.url),'utf8'));
    if(envelope.id+'.enc.json'!==file)throw Error('request_id_mismatch');
    const payment=decryptReceipt(envelope,privateKey);
    if(!payment.payment_date.startsWith('2026-')){skippedOtherYear++;continue;}
    const key=opaquePaymentKey(payment,privateKey);
    const url='https://api.github.com/repos/Trekyourway/invoicing/contents/receipts/state/'+key+'.json';
    const response=await fetch(url,{headers:{Authorization:'Bearer '+env.GITHUB_TOKEN,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(15000)});
    if(response.status===404){pending++;continue;}
    if(!response.ok)throw Error('state_lookup_failed');
    const obj=await response.json();
    const state=JSON.parse(Buffer.from(obj.content,'base64').toString('utf8'));
    if(!['ISSUED','ISSUED_CHECK_DELIVERY'].includes(state.status)){pending++;continue;}
    const privateDoc=decryptPrivateResult(state.private_result,privateKey);
    const numberAvailable=Boolean(privateDoc.documentNumber),pdfAvailable=Boolean(privateDoc.pdfUrl);
    if(numberAvailable)documentNumbersSaved++;
    if(pdfAvailable)pdfLinksSaved++;
    if(!numberAvailable||!pdfAvailable)metadataMissing++;
    // Queue UUID is already public/opaque. Only presence flags, never actual document metadata.
    if(metadataAudit)console.log(JSON.stringify({request_id:envelope.id,receipt_status:state.status,document_number_available:numberAvailable,document_uuid_available:/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(privateDoc.documentId||'')),pdf_available:pdfAvailable,email_acknowledged:state.email_acknowledged===true}));
    if(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.ARCHIVE_REQUEST_ID===envelope.id&&payment.archive_public_key&&numberAvailable){
      try{const result=await writeReceiptReadback({requestId:envelope.id,publicKey:payment.archive_public_key,documentNumber:privateDoc.documentNumber,documentId:privateDoc.documentId,pdfUrl:privateDoc.pdfUrl});console.log(JSON.stringify({request_id:envelope.id,archive_readback:'ENCRYPTED',...result}));}
      catch{console.log(JSON.stringify({request_id:envelope.id,archive_readback:'PENDING'}));}
    }
    if(!configured)continue;
    const result=await syncToLedger({payment,key,provider:{...privateDoc,emailAcknowledged:state.email_acknowledged===true},token});
    if(result.kind==='inserted'||result.kind==='enriched'||result.kind==='reconciled_existing')updated++;else unchanged++;
  }catch{
    review++; // No customer information, exception detail, or credentials in public CI logs.
  }
}
console.log(JSON.stringify({ledger_sync:configured?'COMPLETE':'NOT_CONFIGURED',updated,unchanged,pending,needs_review:review,skipped_other_year:skippedOtherYear,document_numbers_saved:documentNumbersSaved,pdf_links_saved:pdfLinksSaved,metadata_missing:metadataMissing,documents_issued:0}));
if(review)process.exitCode=1;
