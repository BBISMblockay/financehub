import test from 'node:test';
import assert from 'node:assert/strict';
import {inFlight} from '../../v2/silo-attribution-pool.js';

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
