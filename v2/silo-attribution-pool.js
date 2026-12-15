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
      try{out[i]=await work(items[i],i);}
      catch(e){if(!failure)failure=e;return;}
      done++;
      try{onDone?.(done,items.length);}catch{/* a broken progress signal never fails a report */}
    }
  };
  await Promise.all(Array.from({length:Math.max(1,Math.min(limit,items.length))},runner));
  if(failure)throw failure;
  return out;
}

// A cancelled statement is not a fault in the report -- it is the 8s cap meeting a busy
// database.
//
// Blake, 2026-12-15: "Shared credit and journeys aren't available right now: canceling
// statement due to statement timeout". The journeys read splits a 30-day report into 35
// requests; each one is ~0.3s warm and ~1.1s cold against a 2.8 GB table of journey JSON on an
// instance with 512 MB of cache, so a few of them land near the cap whenever something else is
// working -- and at that moment something was: a client paging `inventory_on_hand_current_v`
// through the connector at 10-18s a page, one page every 12 seconds. ONE cancelled request out
// of 35 threw away the other 34, because `inFlight` raises the first failure and the whole
// panel reads "aren't available right now".
//
// So a cancelled request is retried, briefly, before it is allowed to fail the read. Only a
// CANCEL: a syntax error, a refused scope or an unexpected answer still fails at once, because
// retrying those only repeats them. The wait doubles and carries jitter, because six runners
// that time out together would otherwise retry together.
export const isCancelled=e=>e?.code==='57014'||/canceling statement|statement timeout/i.test(e?.message||'');
export const RETRY_ATTEMPTS=3;
export async function retrying(work,{attempts=RETRY_ATTEMPTS,base=300,
  sleep=ms=>new Promise(r=>setTimeout(r,ms)),random=Math.random}={}){
  for(let n=0;;n+=1){
    try{return await work();}
    catch(e){
      if(n+1>=attempts||!isCancelled(e))throw e;
      await sleep(Math.round(base*(2**n)*(0.5+random())));
    }
  }
}
