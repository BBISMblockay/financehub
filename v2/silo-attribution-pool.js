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
export async function inFlight(items,limit,work,onDone){
  const out=new Array(items.length);
  let next=0,done=0;
  const runner=async()=>{
    for(;;){
      const i=next++;
      if(i>=items.length)return;
      out[i]=await work(items[i],i);
      done++;
      try{onDone?.(done,items.length);}catch{/* a broken progress signal never fails a report */}
    }
  };
  await Promise.all(Array.from({length:Math.max(1,Math.min(limit,items.length))},runner));
  return out;
}
