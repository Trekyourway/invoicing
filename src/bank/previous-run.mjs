import {BankReaderError} from './errors.mjs';
// A scheduled run may sign in only if the previous run ended well. One wrong password must
// not turn into a daily attempt that locks the account. A person can still start a run by hand.
export async function assertMayRunUnattended({event,repo,token,fetchFn=fetch}){
  if(event==='workflow_dispatch')return;
  let runs;
  try{
    const r=await fetchFn(`https://api.github.com/repos/${repo}/actions/workflows/bank-reader.yml/runs?branch=main&status=completed&per_page=1`,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw 0;
    runs=(await r.json()).workflow_runs;
    if(!Array.isArray(runs))throw 0;
  }catch{throw new BankReaderError('previous_run_unknown');}
  if(runs.length&&runs[0].conclusion!=='success')throw new BankReaderError('stopped_after_previous_failure');
}
