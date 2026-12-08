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
