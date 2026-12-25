import {afterEach,expect,it,vi} from "vitest";
import type {Tick,ClockRequest} from "../src/playback";
import {presets} from "../src/profiles";

afterEach(()=>{
 vi.unstubAllGlobals();
 vi.useRealTimers();
});

it("recovers the worker grid on coarse timers and returns to sleeping after recovery",async()=>{
 vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
 const schedule=globalThis.setTimeout;
 let lastMessage=-1;
 // Model 16 ms timer granularity during the first 100 ms. MessageChannel
 // events stay independent of timer granularity in a dedicated worker.
 vi.stubGlobal("setTimeout",(fn:()=>void,ms:number)=>schedule(fn,performance.now()<100?Math.max(ms,16):ms));
 vi.stubGlobal("MessageChannel",class {
   port1={onmessage:()=>{}};
   port2={postMessage:()=>{lastMessage=performance.now();schedule(()=>this.port1.onmessage(),1)}};
 });
 const ticks:number[]=[];
 const worker={
  onmessage:(_event:{data:ClockRequest})=>{},
  postMessage:(tick:Tick|"ready")=>{
   if(tick==="ready")return;
   if(tick.command)ticks.push(performance.now());
   queueMicrotask(()=>{
     if(tick.sampleAt!==undefined)worker.onmessage({data:{type:"sampled"}});
     worker.onmessage({data:{type:"ready"}});
   });
  }
 };
 vi.stubGlobal("self",worker);
 await import("../src/playback.worker");
 worker.onmessage({data:{type:"start",rate:50,depth:2,profile:presets[0]}});
 await vi.advanceTimersByTimeAsync(501);
 expect(ticks.slice(0,3)).toEqual([0,16,32]);
 expect(ticks.slice(3)).toEqual(Array.from({length:47},(_,i)=>40+i*10));
 expect(lastMessage).toBeGreaterThan(100);
 expect(lastMessage).toBeLessThan(350);
});
