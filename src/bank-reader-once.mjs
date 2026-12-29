import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {launch} from 'puppeteer-core';
import {hasCredentials,readerConfig,runReader} from './bank/run.mjs';
import {readDiscountOperations} from './bank/discount-client.mjs';
import {publicCode} from './bank/errors.mjs';
import {assertMayRunUnattended} from './bank/previous-run.mjs';

if(!hasCredentials(process.env)){
  console.log(JSON.stringify({bank_reader:'NOT_CONFIGURED',receipts_issued:0}));
  process.exit(0);
}

let browser;
try{
  const publicKey=await readFile(new URL('../keys/bank_reader_preview_public.pem',import.meta.url),'utf8');
  const config=readerConfig(process.env,{publicKey});
  await assertMayRunUnattended({event:process.env.GITHUB_EVENT_NAME,repo:process.env.GITHUB_REPOSITORY,token:process.env.GITHUB_TOKEN});
  // Chrome must not inherit the secrets through its environment.
  for(const k of Object.keys(process.env))if(k.startsWith('DISCOUNT_'))delete process.env[k];
  browser=await launch({channel:'chrome',headless:true,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
  const result=await runReader({config,
    read:c=>readDiscountOperations({browser,credentials:c.credentials,fromDate:c.fromDate}),
    save:async sealed=>{await mkdir('bank-readbacks',{recursive:true});await writeFile(`bank-readbacks/${sealed.id}.enc.json`,JSON.stringify(sealed));}});
  console.log(JSON.stringify(result));
}catch(error){
  console.log(JSON.stringify({bank_reader:'STOPPED',reason:publicCode(error),receipts_issued:0}));
  process.exitCode=1;
}finally{await browser?.close().catch(()=>{});}
