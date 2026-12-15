// A bounded sliding window over a list of requests.
//
// Both of Attribution's big reads used to go in LOCK-STEP waves: `for(i+=4) await
// Promise.all(slice)`. A wave cannot start until its own SLOWEST member returns, so with four in
// flight and one day three times slower than its neighbours, three connections sit idle waiting
// for it, every wave. This keeps exactly `limit` requests in flight at all times instead, which
// is the same ceiling on the database -- the ceiling is the point, a wide burst of concurrent
// report RPCs is what made the WoW report cancel its own queries -- with none of the idling.
//
// Results come back in the order of `items`, whatever order they finish in, because both callers
// concatenate them into one report. `onDone(done,total)` fires as each one lands.
// `work` is called with a third argument, `stopped()`, which answers true once the window has
// recorded a failure. A caller that waits inside `work` -- retrying() below sleeps between
// attempts -- must ask it before trying again: no new item is dequeued after a failure, but a
// runner already in a backoff would otherwise wake up and fire a fresh statement at a database
// that has already failed the report. (#1741 review cycle 1.)
// The FIRST failure stops the window: `Promise.all` would reject on it while the other runners
// carried on dequeueing, so a timed-out day on a 31-day report would go on firing the remaining
// days at a database that had just given up -- and then overlap the person's retry. The wave loop
// this replaced stopped scheduling after a failed wave, and that part was worth keeping. Requests
// already in flight are allowed to settle before the error is raised, so nothing is left running
// behind a report that has already failed.
export async function inFlight(items,limit,work,onDone){
  const out=new Array(items.length);
  let next=0,done=0,failure=null;
  const runner=async()=>{
    for(;;){
      if(failure)return;
      const i=next++;
      if(i>=items.length)return;
      try{out[i]=await work(items[i],i,()=>failure!==null);}
      catch(e){if(!failure)failure=e;return;}
      done++;
      try{onDone?.(done,items.length);}catch{/* a broken progress signal never fails a report */}
    }
  };
  await Promise.all(Array.from({length:Math.max(1,Math.min(limit,items.length))},runner));
  if(failure)throw failure;
  return out;
}

// A cancelled statement is not a fault in the report -- it is a statement timeout meeting a busy
// database.
//
// Blake, 2026-12-15: "Shared credit and journeys aren't available right now: canceling
// statement due to statement timeout". The edge log shows what that was: THREE
// `rpc/chat_run_readonly_query` POSTs from his browser returning 500 inside 20ms of each other
// at 19:55:24, then more at 19:55:59 and 19:57:18 -- the journeys pool, cancelled mid-read. The
// database was busy at the time with a client paging `inventory_on_hand_current_v` through the
// connector at 10-18s a page, one page every 12 seconds, for ten minutes.
//
// ONE cancelled request out of 35 threw away the other 34, because `inFlight` raises the first
// failure, and the whole panel reads "aren't available right now".
//
// So a cancelled request is retried, briefly, before it is allowed to fail the read. Only a
// CANCEL: a syntax error, a refused scope or an unexpected answer still fails at once, because
// retrying those only repeats them. The wait doubles and carries jitter, because six runners
// that time out together would otherwise retry together.
export const isCancelled=e=>e?.code==='57014'||/canceling statement|statement timeout/i.test(e?.message||'');
export const RETRY_ATTEMPTS=3;
// The attempts are per request; the BUDGET is per read, and the read is what the person is
// waiting for. A 31-day report where every day cancels has no "first failure" to stop the window
// until a day has spent all three of its attempts, so three attempts each would turn one failed
// report into 93 cancelled statements and move the error the person sees from one deadline to
// three. One budget, shared by every request of one read, bounds that: the straggler the retry
// exists for still gets its second go, and a database that is refusing everything is asked a
// bounded number of extra times, not a multiple of the period. (#1741 review cycle 2.)
export const RETRY_BUDGET=6;
export const retryBudget=(left=RETRY_BUDGET)=>({take(){ if(left<=0)return false; left-=1; return true; }});
export async function retrying(work,{attempts=RETRY_ATTEMPTS,base=300,stop=null,budget=null,
  sleep=ms=>new Promise(r=>setTimeout(r,ms)),random=Math.random}={}){
  for(let n=0;;n+=1){
    try{return await work();}
    catch(e){
      if(n+1>=attempts||!isCancelled(e))throw e;
      if(budget&&!budget.take())throw e;
      await sleep(Math.round(base*(2**n)*(0.5+random())));
      // The read this belongs to may have failed on another request while this one waited.
      if(stop?.())throw e;
    }
  }
}
