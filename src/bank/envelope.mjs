import crypto from 'node:crypto';
import {validateArchivePublicKey} from '../receipt-readback.mjs';
const b64=b=>Buffer.from(b).toString('base64url');
// Bank data leaves the runner only like this: readable solely by the holder of a one-time private key.
export function sealForReader(value,publicKeyPem,{id=crypto.randomUUID()}={}){
  const recipient=validateArchivePublicKey(publicKeyPem);
  const key=crypto.randomBytes(32),iv=crypto.randomBytes(12);
  const c=crypto.createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from('bank-reader:'+id));
  const body=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);
  return {version:1,kind:'bank-reader',id,alg:'RSA-OAEP-256+A256GCM',key:b64(crypto.publicEncrypt({key:recipient,oaepHash:'sha256'},key)),iv:b64(iv),tag:b64(c.getAuthTag()),ciphertext:b64(body)};
}
export function openSealed(e,privateKeyPem){
  if(e?.version!==1||e.kind!=='bank-reader')throw Error('invalid_bank_envelope');
  const key=crypto.privateDecrypt({key:privateKeyPem,oaepHash:'sha256'},Buffer.from(e.key,'base64url'));
  const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(e.iv,'base64url'));
  d.setAAD(Buffer.from('bank-reader:'+e.id));d.setAuthTag(Buffer.from(e.tag,'base64url'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(e.ciphertext,'base64url')),d.final()]).toString('utf8'));
}
