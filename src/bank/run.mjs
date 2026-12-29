// The safe order of one reading run. Everything external is passed in, so it is testable.
import {BankReaderError} from './errors.mjs';
import {incomingCredits} from './credits.mjs';
import {sealForReader} from './envelope.mjs';

const DAY=86400000;
export function readerConfig(env,now=Date.now()){
  if(env.GITHUB_REPOSITORY!=='Trekyourway/invoicing'||env.GITHUB_REF!=='refs/heads/main')throw new BankReaderError('untrusted_repository_ref');
  // Set only after the bank confirmed a separate sign-in that can view but not act.
  if(env.BANK_READER_ACCESS!=='INFO_ONLY_CONFIRMED')throw new BankReaderError('info_only_access_not_confirmed');
  const mode=env.BANK_READER_MODE||'check';
  if(!['check','preview'].includes(mode))throw new BankReaderError('invalid_mode');
  if(mode==='preview'&&!env.BANK_READER_PUBLIC_KEY_B64)throw new BankReaderError('preview_key_missing');
  const days=Number(env.BANK_READER_DAYS||14);
  if(!Number.isInteger(days)||days<1||days>60)throw new BankReaderError('invalid_days');
  const credentials={id:env.DISCOUNT_INFO_ID,password:env.DISCOUNT_INFO_PASSWORD,code:env.DISCOUNT_INFO_CODE};
  if(Object.values(credentials).some(v=>!v))throw new BankReaderError('credentials_missing');
  return {mode,credentials,fromDate:new Date(now-days*DAY).toISOString().slice(0,10).replaceAll('-',''),
    publicKey:mode==='preview'?Buffer.from(env.BANK_READER_PUBLIC_KEY_B64,'base64').toString('utf8'):null};
}
export async function runReader({config,read,save}){
  const credits=incomingCredits(await read(config));
  if(config.mode==='preview'){
    let sealed;
    try{sealed=sealForReader({credits},config.publicKey);}catch{throw new BankReaderError('preview_key_invalid');}
    await save(sealed);
  }
  // Public log: no amount, date, count or description.
  return {bank_reader:'COMPLETE',mode:config.mode,encrypted_output:config.mode==='preview',receipts_issued:0};
}
