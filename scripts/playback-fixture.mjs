import { BasicSoundBank, BasicPreset, BasicInstrument, BasicSample } from 'spessasynth_core';
const bank=new BasicSoundBank(), preset=new BasicPreset(bank), inst=new BasicInstrument();
const sample=new BasicSample('tone',44100,60,0,1,0,4409);
sample.setAudioData(Float32Array.from({length:4410},(_,i)=>.6*Math.sin(2*Math.PI*440*i/44100)),44100);
inst.createZone(sample);
preset.createZone(inst);
bank.addCompletePresets([preset]);
const sf=Buffer.from(bank.writeSF2());
export const processor=`
class Probe extends AudioWorkletProcessor {
  constructor(){super();globalThis.qaNote=t=>this.port.postMessage({note:t})}
  last=-100000;
  process(inputs){
    const input=inputs[0];
    if(input?.length){
      let loud=false;
      for(const channel of input)for(const value of channel)if(Math.abs(value)>.018){loud=true;break}
      if(loud){
        if(currentFrame-this.last>sampleRate*.038)this.port.postMessage(currentFrame/sampleRate);
        this.last=currentFrame;
      }
    }
    return true;
  }
}
registerProcessor('test-level',Probe);`;

export function workload(){
  return `
    const css=document.createElement('style');css.textContent=sheet;document.head.append(css);
    const faults=[];
    window.addEventListener('error',e=>faults.push(e.message));
    window.addEventListener('unhandledrejection',e=>faults.push(String(e.reason)));
    const notes=[],pulses=[],messages=[],frames=[],longTasks=[],rows=new Set();
    const clock=()=>performance.now();
    const obs=new PerformanceObserver(list=>longTasks.push(...list.getEntries()));
    obs.observe({type:'longtask'});
    let ctx,loading=0,bitmap;
    window.capture=async(context,gain)=>{
      ctx=context;
      await ctx.audioWorklet.addModule('/probe.js');
      const probe=new AudioWorkletNode(ctx,'test-level');
      probe.port.onmessage=e=>{if(e.data.note!=null){notes.push(e.data.note);return}pulses.push(e.data);messages.push(clock())};
      gain.connect(probe);probe.connect(ctx.destination);
    };
    window.countBank=()=>loading++;
    const until=async(fn,label)=>{
      const start=clock();while(!fn()){if(clock()-start>5500)throw Error(label);await wait(20)}
    };
    createRoot(q('#app')).render(createElement(App));
    await until(()=>q('.search input'),'boot');
    for(let i=0;i<2;i++){
      const input=q('.search input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,names[i]);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      await until(()=>q('.search-hit .rec-hit')?.textContent.includes(names[i]),'results');
      q('.search-hit .rec-hit').click();
      await wait(330);
    }
    await until(()=>q('.k-text'),'lyric load');
    const cold=clock();
    q('.play').click();
    await until(()=>pulses.length,'no pulse');
    const start=clock();
    let running=true,prev=start;
    const frame=()=>{
      if(!running)return;
      const now=clock();
      frames.push(now-prev);prev=now;
      const active=q('.sb-line.active .sb-seek');
      if(active)rows.add(active.ariaLabel);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    await wait(500);
    document.querySelectorAll('.nav-item')[1].click();await wait(480);
    document.querySelectorAll('.nav-item')[0].click();await wait(500);
    q('.stage-actions button').click();
    await wait(14550);
    running=false;
    const now=clock();
    const count=pulses.length;
    const intervals=pulses.slice(1,count).map((t,i)=>1000*(t-pulses[i]));
    const scheduler=notes.slice(1).map((t,i)=>1000*(t-notes[i]));
    const late=intervals.filter(ms=>Math.abs(ms-250)>10);
    const tasks=longTasks.filter(t=>t.startTime>=start&&t.startTime<now);
    const underrun=ctx.playbackStats?.underrunDuration ?? 'unavailable';
    check(rows.size>=2,'no line transitions');
    q('.sb-controls > button:last-child').click();
    await wait(150);
    const switching=clock();
    q('[aria-label=เพลงถัดไป]').click();
    await until(()=>q('.k-text') && q('b[title="'+names[1]+'"]'),'next track');
    const warm=clock(),n=pulses.length;
    q('.play').click();
    while(pulses.length===n && clock()-warm<1800)await wait(25);
    const stats={
      old,coldMs:Math.round(messages[0]-cold),observedMs:Math.round(now-start),
      count,notes:scheduler.length+1,scheduleMin:Math.min(...scheduler).toFixed(2),
      scheduleMax:Math.max(...scheduler).toFixed(2),lateNotes:scheduler.filter(ms=>Math.abs(ms-250)>10).length,
      late:late.length,minMs:Math.min(...intervals).toFixed(2),maxMs:Math.max(...intervals).toFixed(2),
      rowTransitions:rows.size-1,frames:frames.length,maxFrameMs:Math.round(Math.max(...frames)),
      p95FrameMs:Math.round(frames.sort((a,b)=>a-b)[Math.floor(frames.length*.95)]),
      longTasks:tasks.length,maxTaskMs:Math.max(0,...tasks.map(t=>t.duration)),underrun,
      switchMs:Math.round(warm-switching),warmMs:Math.round(messages[n]-warm),bankLoads:loading,faults,
      status:q('.play').ariaLabel,toast:q('.toast span')?.textContent,ctx:ctx.state
    };
    check(count>=60 && scheduler.length>=59 && stats.lateNotes===0 && messages[n] && !faults.length,'incomplete playback '+JSON.stringify(stats));
    if(!old)check(loading===1,'reloaded sound bank');
    return 'PASS audio '+JSON.stringify(stats);`;
}

export function instrument(boot) {
  return "import sheet from '/src/styles.css?inline';\n"+boot
    .replace('if(old){','if(true){')
    .replace("new ArrayBuffer(8)", "Uint8Array.from(atob('"+sf.toString('base64')+"'),c=>c.charCodeAt(0)).buffer")
    .replace("return 'PASS old seed';",workload());
}
