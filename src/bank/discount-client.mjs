// Read-only Discount Bank client. Login selectors and data endpoints are adapted from
// israeli-bank-scrapers (MIT, see THIRD_PARTY_NOTICES.md); the rest is ours.
import {BankReaderError} from './errors.mjs';
import {PHASES,isAllowedRequest,phaseAfterNavigation} from './request-guard.mjs';

export const DISCOUNT_ORIGIN='https://start.telebank.co.il';
const SIGNED_IN=/\/apollo\/retail\d*\/(#\/MY_ACCOUNT_HOMEPAGE)?$/;
// Never reaches the bank: answered by us with an empty page, so no site script is alive
// while reading, or while closing, when Chrome drops the request guard before the page.
const INERT='/yourway-reader-blank';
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
  let page;
  let phase=PHASES.LOGIN,sent=false;
  try{
    page=await context.newPage();
    await page.setBypassServiceWorker(true);
    page.setDefaultTimeout(timeoutMs);
    await page.setRequestInterception(true);
    page.on('request',r=>{
      if(r.url()===origin+INERT){
        phase=PHASES.READ;
        r.respond({status:200,contentType:'text/html',body:''}).catch(()=>{});
        return;
      }
      let ok=isAllowedRequest({url:r.url(),method:r.method(),phase,origin});
      if(ok&&sent&&r.isNavigationRequest()&&r.frame()===page.mainFrame()){
        phase=phaseAfterNavigation(phase,r.url(),origin);
        if(phase!==PHASES.LOGIN)ok=r.method()==='GET';
      }
      (ok?r.continue():r.abort('blockedbyclient')).catch(()=>{});
    });
    page.on('dialog',d=>d.dismiss().catch(()=>{}));
    try{
      await page.goto(origin+'/login/#/LOGIN_PAGE',{waitUntil:'domcontentloaded'});
      await page.waitForSelector('#tzId',{visible:true});
    }catch{throw new BankReaderError('login_page_unavailable');}
    // One attempt only, never a retry: repeated failures can lock the owner's account.
    const startUrl=page.url();
    try{
      await page.type('#tzId',id);
      await page.type('#tzPassword',password);
      await page.type('#aidnum',code);
      sent=true;
      await page.click('.sendBtn');
    }catch{throw new BankReaderError('login_form_changed');}
    const state=await waitForLogin(page,origin,timeoutMs,startUrl);
    if(state!=='signed_in')throw new BankReaderError(state);
    await enterInertPage(page,origin);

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
  }finally{
    // If the page cannot be emptied, kill Chrome outright rather than close it politely.
    try{if(page)await enterInertPage(page,origin);await context.close();}
    catch{browser.process()?.kill('SIGKILL');}
  }
}
async function enterInertPage(page,origin){
  if(page.url()===origin+INERT)return;
  try{await page.goto(origin+INERT,{waitUntil:'domcontentloaded',timeout:10000});}
  catch{throw new BankReaderError('safe_page_failed');}
}

// startUrl is taken before the click: the bank may move on before the click returns.
export async function waitForLogin(page,origin,timeoutMs,startUrl){
  const end=Date.now()+timeoutMs;
  while(Date.now()<end){
    let errorVisible=false;
    try{errorVisible=await page.$eval('#general-error',e=>Boolean(e.offsetParent&&e.textContent.trim()));}catch{}
    if(page.url()!==startUrl||errorVisible){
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
