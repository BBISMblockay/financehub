import test from 'node:test';
import assert from 'node:assert/strict';
import {inFlight,retrying,isCancelled,retryBudget,RETRY_ATTEMPTS,RETRY_BUDGET} from '../../v2/silo-attribution-pool.js';

// Hand-controlled requests: each one reports when it starts and finishes only when released.
function controlled(n){
  const started=[],release=[];
  const work=(item,i)=>{started.push(i);return new Promise(resolve=>{release[i]=()=>resolve('r'+item);});};
  return {work,started,release,n};
}
const settle=()=>new Promise(r=>setTimeout(r,0));

test('it refills the window as soon as ONE request finishes, not once the wave does', async()=>{
  const c=controlled(6);
  const items=[0,1,2,3,4,5];
  const run=inFlight(items,3,c.work);
  await settle();
  assert.deepEqual(c.started,[0,1,2],'exactly the limit starts');
  c.release[1]();
  await settle();
  // This is the whole point of the file. In the lock-step version this was
  // `for(i+=3) await Promise.all(slice)`, so nothing beyond index 2 could start until 0, 1 AND 2
  // had all returned -- two of the three connections idle for as long as the slowest one takes.
  assert.deepEqual(c.started,[0,1,2,3],'the freed slot is taken while 0 and 2 are still in flight');
  c.release[0]();c.release[2]();
  await settle();
  assert.deepEqual(c.started,[0,1,2,3,4,5]);
  for(const r of c.release)r();
  assert.deepEqual(await run,['r0','r1','r2','r3','r4','r5'],'results keep the order of the items, not of their finishing');
});

test('it never exceeds the limit, whatever the order they finish in', async()=>{
  let open=0,peak=0;
  const order=[5,1,9,0,3,2,8,4,7,6,11,10];
  const out=await inFlight(order,4,async(ms,i)=>{
    open++;peak=Math.max(peak,open);
    await new Promise(r=>setTimeout(r,ms));
    open--;return i;
  });
  assert.equal(peak,4,'four in flight is the ceiling the database is protected by');
  assert.deepEqual(out,order.map((_,i)=>i));
});

test('progress counts completions once each, in order, and a thrown handler never fails the read', async()=>{
  const seen=[];
  await inFlight([3,1,2],2,ms=>new Promise(r=>setTimeout(()=>r(ms),ms)),(done,total)=>{seen.push([done,total]);throw Error('a broken progress bar is not a failed report');});
  assert.deepEqual(seen,[[1,3],[2,3],[3,3]]);
});

test('a limit above the list, or a limit of zero, still runs every item exactly once', async()=>{
  for(const limit of [0,1,99]){
    const calls=[];
    const out=await inFlight(['a','b','c'],limit,item=>{calls.push(item);return Promise.resolve(item.toUpperCase());});
    assert.deepEqual(out,['A','B','C'],'limit '+limit);
    assert.deepEqual(calls,['a','b','c'],'limit '+limit+' called each item once');
  }
  assert.deepEqual(await inFlight([],4,()=>{throw Error('never');}),[]);
});

test('one failed request fails the read', async()=>{
  await assert.rejects(inFlight([1,2,3,4],2,async(n)=>{if(n===3)throw Error('canceling statement due to statement timeout');return n;}),
    /statement timeout/);
});

test('the first failure stops the window: no queued request is dispatched after it', async()=>{
  const c=controlled(5);
  const items=[0,1,2,3,4];
  let reject;
  const work=(item,i)=>i===0?new Promise((_,no)=>{reject=()=>no(Error('canceling statement due to statement timeout'));}):c.work(item,i);
  const run=inFlight(items,2,work);
  const settled=run.then(()=>'resolved',e=>e.message);
  await settle();
  assert.deepEqual(c.started,[1],'item 0 is the one that will fail; item 1 is the other worker');
  reject();
  await settle();await settle();
  // Item 1 is still in flight. Nothing beyond it may be taken: the old wave loop stopped
  // scheduling after a failed wave, and firing the rest of a 31-day report at a database that has
  // just timed out only overlaps the person's retry with reads nobody is waiting for.
  assert.deepEqual(c.started,[1],'no later item starts while the failure stands');
  // And the request that WAS in flight settles before the error is raised.
  c.release[1]();
  assert.equal(await settled,'canceling statement due to statement timeout');
  assert.deepEqual(c.started,[1],'and none start after it either');
});

// --- retrying(): a cancelled statement is the 8s cap meeting a busy database, not a fault ---
//
// Blake, 2026-12-15: "Shared credit and journeys aren't available right now: canceling statement
// due to statement timeout". One cancelled request out of 35 threw away the other 34.

// No real waiting in any of these: `sleep` is recorded instead of slept, and `random` is fixed,
// so the backoff is an assertion rather than a delay.
const spyWait=()=>{const waits=[];return {waits,opts:{sleep:async ms=>{waits.push(ms);},random:()=>0.5}};};

test('a cancelled statement is retried and its answer is the read’s answer', async()=>{
  const w=spyWait();
  let calls=0;
  const got=await retrying(async()=>{
    calls+=1;
    if(calls<3)throw {code:'57014',message:'canceling statement due to statement timeout'};
    return 'rows';
  },w.opts);
  assert.equal(got,'rows');
  assert.equal(calls,3,'two cancels, then the answer');
  assert.deepEqual(w.waits,[300,600],'the wait doubles');
});

test('a CANCEL is recognised by code and by message, and nothing else is', ()=>{
  assert.ok(isCancelled({code:'57014',message:'whatever the gateway says'}));
  assert.ok(isCancelled({message:'canceling statement due to statement timeout'}));
  assert.ok(isCancelled({message:'ERROR: statement timeout'}));
  for(const e of [{code:'42601',message:'syntax error at or near "slect"'},
                  {message:'Journey scope mismatch'},
                  {message:'permission denied for table shopify_attribution_orders'},
                  null,undefined])assert.equal(isCancelled(e),false,JSON.stringify(e));
});

test('anything that is not a CANCEL fails at once: repeating it only repeats it', async()=>{
  const w=spyWait();
  let calls=0;
  await assert.rejects(retrying(async()=>{calls+=1;throw Error('Journey scope mismatch');},w.opts),
    /Journey scope mismatch/);
  assert.equal(calls,1,'no second attempt');
  assert.deepEqual(w.waits,[]);
});

test('the retries are bounded, and the last CANCEL is what the read reports', async()=>{
  const w=spyWait();
  let calls=0;
  await assert.rejects(retrying(async()=>{
    calls+=1;throw {code:'57014',message:'canceling statement due to statement timeout'};
  },w.opts),e=>e.code==='57014'&&/canceling statement/.test(e.message));
  assert.equal(calls,RETRY_ATTEMPTS,'three attempts, not forever');
  assert.equal(w.waits.length,RETRY_ATTEMPTS-1,'and it does not wait after the last one');
});

test('the wait carries jitter, because six runners that time out together would retry together', async()=>{
  const low=[],high=[];
  const once=async(random,into)=>{
    let calls=0;
    await retrying(async()=>{calls+=1;if(calls<2)throw {code:'57014'};return 1;},
      {sleep:async ms=>{into.push(ms);},random});
  };
  await once(()=>0,low);
  await once(()=>1,high);
  assert.deepEqual(low,[150],'half the base at the bottom of the jitter');
  assert.deepEqual(high,[450],'and one and a half times it at the top');
});

test('a runner waiting in a backoff gives up once the window has failed elsewhere', async()=>{
  const waits=[];
  let calls=0,failed=false;
  await assert.rejects(retrying(async()=>{
    calls+=1;throw {code:'57014',message:'canceling statement due to statement timeout'};
  },{sleep:async ms=>{waits.push(ms);failed=true;},random:()=>0.5,stop:()=>failed}),
    e=>e.code==='57014');
  // Without the stop hook this would have made all three attempts, firing two more statements at
  // a database that has already failed the report. (#1741 review cycle 1.)
  assert.equal(calls,1,'one attempt, then the window says stop');
  assert.equal(waits.length,1);
});

test('inFlight tells each request whether the window has already failed', async()=>{
  const seen=[];
  const work=async(item,i,stopped)=>{
    seen.push([i,stopped()]);
    if(i===0)throw Error('refused');
    await new Promise(r=>setTimeout(r,5));
    return item;
  };
  await assert.rejects(inFlight([0,1,2,3],2,work),/refused/);
  assert.deepEqual(seen[0],[0,false],'nothing has failed when the first one starts');
  // Item 1 was already in flight; whatever it asks after item 0 fails must be answered true.
  const stoppedAfter=[];
  const work2=async(item,i,stopped)=>{
    if(i===0)throw Error('refused');
    await new Promise(r=>setTimeout(r,10));
    stoppedAfter.push(stopped());
    return item;
  };
  await assert.rejects(inFlight([0,1],2,work2),/refused/);
  assert.deepEqual(stoppedAfter,[true]);
});

test('the retry budget is spent by the READ, not by each request in it',async()=>{
  const budget=retryBudget(2);
  const asks=[];
  const once=async(tag)=>{
    try{
      await retrying(async()=>{asks.push(tag);throw {code:'57014'};},
        {budget,sleep:async()=>{},random:()=>0.5});
    }catch{/* every attempt cancels, which is the point */}
  };
  await once('a');await once('b');await once('c');
  // Two retries exist for the whole read. 'a' takes both, 'b' and 'c' get one attempt each and
  // no retry -- rather than three attempts apiece against a database refusing everything.
  assert.deepEqual(asks,['a','a','a','b','c']);
  assert.equal(RETRY_BUDGET,6,'six, one per request the journeys window holds in flight');
});

test('a budget still lets a single straggler have its second go',async()=>{
  const budget=retryBudget();
  let calls=0;
  const got=await retrying(async()=>{calls+=1;if(calls===1)throw {code:'57014'};return 'rows';},
    {budget,sleep:async()=>{},random:()=>0.5});
  assert.equal(got,'rows');
  assert.equal(calls,2);
});
