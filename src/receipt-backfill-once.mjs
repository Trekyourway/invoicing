import crypto from 'node:crypto';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {downloadProviderPdf,validateArchivePublicKey} from './receipt-readback.mjs';
import {decryptPrivateResult} from './private-result.mjs';
const env=process.env;
if(env.GITHUB_REPOSITORY!=='Trekyourway/invoicing'||env.GITHUB_REF!=='refs/heads/main')throw Error('untrusted_ref');
const privateKey=Buffer.from(env.RECEIPT_PRIVATE_KEY_B64,'base64').toString('utf8');
const input=JSON.parse(await readFile('ops/receipt-backfill.enc.json','utf8'));
const k=crypto.privateDecrypt({key:privateKey,oaepHash:'sha256'},Buffer.from(input.key,'base64'));
const d=crypto.createDecipheriv('aes-256-gcm',k,Buffer.from(input.iv,'base64'));
d.setAAD(Buffer.from('archive-batch-v1'));d.setAuthTag(Buffer.from(input.tag,'base64'));
const data=JSON.parse(Buffer.concat([d.update(Buffer.from(input.ciphertext,'base64')),d.final()]));
const key=validateArchivePublicKey(data.output_public_key);
if(!Array.isArray(data.links)||data.links.length>25)throw Error('bad_input');
const docs=[];
for(const link of data.links){
 const url=new URL(link.url);
 if(!/^\d+$/.test(String(link.number))||!/^[a-f0-9-]{36}$/.test(link.uuid)||url.pathname!==('/front/documents/get/'+link.uuid+'/copy'))throw Error('invalid_input_document');
 const rec={number:link.number,uuid:link.uuid,source:'HYP owner copy link'};
 try{const pdf=await downloadProviderPdf(link.url);rec.pdf=pdf.toString('base64');rec.sha256=crypto.createHash('sha256').update(pdf).digest('hex');}
 catch(e){rec.error=['unsafe_pdf_host','pdf_download_failed','pdf_too_large','not_pdf','pdf_redirect_missing'].includes(e.message)?e.message:'pdf_fetch_error';}
 docs.push(rec);
}
const state=[];
for(const file of (await readdir('receipts/state')).filter(x=>/^[a-f0-9]+\.json$/.test(x)).slice(0,100)){
 try{
 const st=JSON.parse(await readFile('receipts/state/'+file,'utf8'));
 if(!['ISSUED','ISSUED_CHECK_DELIVERY'].includes(st.status))continue;
 const p=decryptPrivateResult(st.private_result,privateKey);
 if(p.documentNumber||p.documentId||p.pdfUrl)state.push({number:p.documentNumber,uuid:p.documentId||p.pdfUrl?.match(/\/get\/([a-f0-9-]{36})/)?.[1]});
 }catch{}
}
const sym=crypto.randomBytes(32),iv=crypto.randomBytes(12),ci=crypto.createCipheriv('aes-256-gcm',sym,iv);
ci.setAAD(Buffer.from('archive-batch-v1'));
const cipher=Buffer.concat([ci.update(JSON.stringify({docs,state}),'utf8'),ci.final()]);
await mkdir('receipt-backfill',{recursive:true,mode:0o700});
await writeFile('receipt-backfill/batch.enc.json',JSON.stringify({key:crypto.publicEncrypt({key,oaepHash:'sha256'},sym).toString('base64'),iv:iv.toString('base64'),tag:ci.getAuthTag().toString('base64'),ciphertext:cipher.toString('base64')}),{mode:0o600});
console.log(JSON.stringify({downloads:docs.filter(x=>x.pdf).length,unavailable:docs.filter(x=>!x.pdf).length,state_metadata_count:state.length,documents_issued:0}));
