// Read-only Discount Bank client. Login selectors and data endpoints are adapted from
// israeli-bank-scrapers (MIT, see THIRD_PARTY_NOTICES.md); the rest is ours.
import {BankReaderError} from './errors.mjs';
import {PHASES,isAllowedRequest} from './request-guard.mjs';

export const DISCOUNT_ORIGIN='https://start.telebank.co.il';
const SIGNED_IN=/\/apollo\/retail\d*\/(#\/MY_ACCOUNT_HOMEPAGE)?$/;
const LOBBY='/apollo/core/templates/lobby/masterPage.html#/';

export function loginState(href,origin,errorVisible=false){
  if(!href.startsWith(origin+'/'))return 'elsewhere';
  const path=href.slice(origin.length);
  if(SIGNED_IN.test(path))return 'signed_in';
  if(path.startsWith(LOBBY+'PWD_RENEW'))return 'password_change_required';
  if(errorVisible||path.startsWith(LOBBY+'LOGIN_PAGE'))return 'login_rejected';
  return 'waiting';
}
const validDate=s=>/^\d{8}$/.test(s);

export async function readDiscountOperations({browser,credentials,fromDate,origin=DISCOUNT_ORIGIN,timeoutMs=45000}){
  const {id,password,code}=credentials||{};
  if(!id||!password||!code)throw new BankReaderError('credentials_missing');
  if(!validDate(fromDate))throw new BankReaderError('invalid_from_date');
  const context=await browser.createBrowserContext();
  let phase=PHASES.LOGIN;
  try{
    const page=await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.setRequestInterception(true);
    page.on('request',r=>{
      const ok=isAllowedRequest({url:r.url(),method:r.method(),phase,origin});
      (ok?r.continue():r.abort('blockedbyclient')).catch(()=>{});
    });
    page.on('dialog',d=>d.dismiss().catch(()=>{}));
    try{
      await page.goto(origin+'/login/#/LOGIN_PAGE',{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#tzId',{visible:true});
    }catch{throw new BankReaderError('login_page_unavailable');}
    // One attempt only, never a retry: repeated failures can lock the owner's account.
    try{
      await page.type('#tzId',id);
      await page.type('#tzPassword',password);
      await page.type('#aidnum',code);
      await page.click('.sendBtn');
    }catch{throw new BankReaderError('login_form_changed');}
    const state=await waitForLogin(page,origin,timeoutMs);
    if(state!=='signed_in')throw new BankReaderError(state);
    phase=PHASES.READ;

    const info=await getJson(page,origin+'/Titan/gatewayAPI/userAccountsData');
    const accounts=info?.UserAccountsData?.UserAccounts?.map(a=>String(a?.NewAccountInfo?.AccountID??''));
    if(!accounts?.length||accounts.some(a=>!/^[\w-]{1,40}$/.test(a)))throw new BankReaderError('accounts_format_changed');
    const result=[];
    for(const account of accounts){
      const data=await getJson(page,`${origin}/Titan/gatewayAPI/lastTransactions/${account}/Date?IsCategoryDescCode=True&IsTransactionDetails=True&IsEventNames=True&IsFutureTransactionFlag=True&FromDate=${fromDate}`);
      if(!data||data.Error||!data.CurrentAccountLastTransactions)throw new BankReaderError('transactions_unavailable');
      const entries=data.CurrentAccountLastTransactions.OperationEntry??[];
      if(!Array.isArray(entries))throw new BankReaderError('transactions_format_changed');
      // FutureTransactionsBlock is ignored on purpose: it is not received money.
      result.push({accountTail:account.slice(-3),operations:entries});
    }
    return result;
  }finally{await context.close().catch(()=>{});}
}

async function waitForLogin(page,origin,timeoutMs){
  const end=Date.now()+timeoutMs;
  let submitted=false;
  const startUrl=page.url();
  while(Date.now()<end){
    let errorVisible=false;
    try{errorVisible=await page.$eval('#general-error',e=>Boolean(e.offsetParent&&e.textContent.trim()));}catch{}
    if(page.url()!==startUrl)submitted=true;
    if(submitted||errorVisible){
      const s=loginState(page.url(),origin,errorVisible);
      if(s!=='waiting')return s==='elsewhere'?'unexpected_redirect':s;
    }
    await new Promise(r=>setTimeout(r,200));
  }
  // Includes a one-time code or a "verify you are human" page. We stop; we never work around it.
  return 'extra_verification_or_timeout';
}
async function getJson(page,url){
  let out;
  try{
    out=await page.evaluate(async u=>{
      const r=await fetch(u,{method:'GET',credentials:'include'});
      return {status:r.status,text:r.status===200?await r.text():''};
    },url);
  }catch{throw new BankReaderError('read_request_failed');}
  if(out.status!==200)throw new BankReaderError('read_request_refused');
  try{return JSON.parse(out.text);}catch{throw new BankReaderError('read_response_invalid');}
}
