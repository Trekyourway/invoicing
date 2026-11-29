import crypto from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';

const MAX=20*1024*1024;
const uuidOrEmpty=id=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(id||''))?String(id).toLowerCase():'';
export function validateArchivePublicKey(pem){
  if(typeof pem!=='string'||pem.length>2000||!pem.startsWith('-----BEGIN PUBLIC KEY-----'))throw Error('invalid_archive_public_key');
  const k=crypto.createPublicKey(pem);
  if(k.asymmetricKeyType!=='rsa'||k.asymmetricKeyDetails.modulusLength<2048||k.asymmetricKeyDetails.modulusLength>4096)throw Error('invalid_archive_public_key');
  return k.export({type:'spki',format:'pem'}).toString().trim();
}

export async function downloadProviderPdf(pdfUrl,fetchFn=fetch) {
  let url=new URL(pdfUrl),response;
  for(let i=0;i<5;i++){
    const provider=/(^|\.)(ezcount\.co\.il|hyp\.co\.il)$/.test(url.hostname);
    // Only follow an HTTPS redirect originating from the recognized provider;
    // cloud storage redirects are sent no credentials, cookies or referring URL.
    const storage=i>0&&(/(^|\.)s3[.-][a-z0-9-]+\.amazonaws\.com$|(^|\.)s3\.amazonaws\.com$|\.cloudfront\.net$|\.blob\.core\.windows\.net$/.test(url.hostname));
    if(url.protocol!=='https:'||url.username||url.password||url.port||!(provider||storage))throw Error('unsafe_pdf_host');
    response=await fetchFn(url,{redirect:'manual',signal:AbortSignal.timeout(20000)});
    if(response.status>=300&&response.status<400){
      const location=response.headers.get('location');if(!location)throw Error('pdf_redirect_missing');
      url=new URL(location,url);continue;
    }
    break;
  }
  if(!response?.ok||Number(response.headers.get('content-length'))>MAX)throw Error('pdf_download_failed');
  const chunks=[];let total=0;
  for await(const chunk of response.body){total+=chunk.length;if(total>MAX)throw Error('pdf_too_large');chunks.push(Buffer.from(chunk));}
  const pdf=Buffer.concat(chunks);
  if(pdf.subarray(0,5).toString()!=='%PDF-'||!pdf.subarray(-2048).includes(Buffer.from('%%EOF')))throw Error('not_pdf');
  return pdf;
}

export async function writeReceiptReadback({requestId,publicKey,documentNumber,documentId,pdfUrl,outputDir='receipt-readbacks',fetchFn=fetch}){
  if(!/^[0-9a-f-]{36}$/.test(requestId))throw Error('invalid_archive_request_id');
  const recipient=validateArchivePublicKey(publicKey);
  const number=String(documentNumber||'');
  if(!/^[\w-]{1,60}$/.test(number))throw Error('missing_document_number');
  let pdf=Buffer.alloc(0), pdfIssue='';
  try{pdf=await downloadProviderPdf(pdfUrl,fetchFn);}catch(e){pdfIssue=['unsafe_pdf_host','pdf_download_failed','pdf_too_large','not_pdf','pdf_redirect_missing'].includes(e?.message)?e.message:'pdf_fetch_error';}
  const key=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(requestId));
  const plain=JSON.stringify({request_id:requestId,document_number:number,document_uuid:uuidOrEmpty(documentId),pdf_url:String(pdfUrl||''),pdf_issue:pdfIssue,sha256:crypto.createHash('sha256').update(pdf).digest('hex'),pdf_base64:pdf.toString('base64')});
  const ciphertext=Buffer.concat([cipher.update(plain,'utf8'),cipher.final()]);
  await mkdir(outputDir,{recursive:true,mode:0o700});
  await writeFile(outputDir+'/'+requestId+'.enc.json',JSON.stringify({version:1,id:requestId,key:crypto.publicEncrypt({key:recipient,oaepHash:'sha256'},key).toString('base64'),iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')}),{mode:0o600});
  return {pdf_available:pdf.length>0,pdf_issue:pdfIssue};
}

export function decryptReadback(envelope,privateKey,expectedRequestId){
  if(envelope?.version!==1||envelope.id!==expectedRequestId||!/^[0-9a-f-]{36}$/.test(expectedRequestId))throw Error('wrong_archive_request');
  if(typeof envelope.ciphertext!=='string'||envelope.ciphertext.length>40*1024*1024)throw Error('invalid_archive_ciphertext');
  const key=crypto.privateDecrypt({key:privateKey,oaepHash:'sha256'},Buffer.from(envelope.key,'base64'));
  const dec=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(envelope.iv,'base64'));dec.setAAD(Buffer.from(envelope.id));dec.setAuthTag(Buffer.from(envelope.tag,'base64'));
  const out=JSON.parse(Buffer.concat([dec.update(Buffer.from(envelope.ciphertext,'base64')),dec.final()]));
  if(out.request_id!==expectedRequestId||!/^[\w-]{1,60}$/.test(out.document_number))throw Error('wrong_archive_payload');
  const pdf=Buffer.from(out.pdf_base64,'base64');
  if(crypto.createHash('sha256').update(pdf).digest('hex')!==out.sha256)throw Error('archive_checksum_mismatch');
  if(pdf.length&&(pdf.subarray(0,5).toString()!=='%PDF-'||!pdf.subarray(-2048).includes(Buffer.from('%%EOF'))))throw Error('invalid_archive_pdf');
  return {documentNumber:out.document_number,documentId:uuidOrEmpty(out.document_uuid),pdf,pdfIssue:out.pdf_issue,sha256:out.sha256};
}
