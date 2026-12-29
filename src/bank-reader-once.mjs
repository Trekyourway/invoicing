import {mkdir,writeFile} from 'node:fs/promises';
import {launch} from 'puppeteer-core';
import {readerConfig,runReader} from './bank/run.mjs';
import {readDiscountOperations} from './bank/discount-client.mjs';
import {publicCode} from './bank/errors.mjs';

let browser;
try{
  const config=readerConfig(process.env);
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
