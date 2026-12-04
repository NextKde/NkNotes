import {Plugin, PluginKey, TextSelection, NodeSelection} from '@milkdown/kit/prose/state';
import {Decoration, DecorationSet} from '@milkdown/kit/prose/view';
import {DOMSerializer} from '@milkdown/kit/prose/model';
import {closeHistory} from '@milkdown/kit/prose/history';
import {editorViewCtx, parserCtx, schemaCtx, serializerCtx} from '@milkdown/kit/core';
import * as cm from '@milkdown/kit/preset/commonmark';
import * as gfm from '@milkdown/kit/preset/gfm';
const slashEntries=[
 ['paragraph','正文','text paragraph 正文 段落'],['heading1','标题 1','h1 heading 标题'],['heading2','标题 2','h2 heading 标题'],['heading3','标题 3','h3 heading 标题'],
 ['bullet','项目列表','list bullet 项目 列表'],['ordered','编号列表','ordered number 编号'],['task','任务清单','task todo 任务 待办'],['quote','引用','quote 引用'],
 ['codeblock','代码块','code 代码'],['mermaid','Mermaid 图表','mermaid diagram 图表 流程图'],['table','表格','table 表格'],['rule','分隔线','divider line 分隔线'],
 ['math','数学公式','math latex 数学 公式'],['footnote','脚注','footnote 脚注'],['attachment','图片或附件','image file 图片 附件'],['toc','插入目录','toc contents 目录'],
];
export function makeTools(env){
 let view,hover=0,blockHandleVisible=false,collapsed=new Set(),query='',caseSensitive=false,searchIndex=-1,slashIndex=0,lastSlash='',uiTimer,lastUI='',layoutToken=0;
 let cachedDoc,cachedText='',cachedStats={},cachedOutline=[],cachedMatchesDoc,cachedMatchesQuery,cachedMatchesCase,cachedMatches=[];
 let suppressedSlash=null,blockSelection=false,newParagraphPos=null,dragPreview=null,dragGhost=null,dragSource=null,contextRequest=null;let pending=0,request=0,clipboardBlock=null;const imports=new Map(),bookmarks=new Map();
 // Presentation is a read-only viewer over the live document. It keeps its own
 // scroll target so smooth scrolling never races the keyboard.
 let presenting=false,presentSections=[],presentIndex=0,presentTarget=0,presentSaved=null;
 let presentSettleTimer=0,presentCursorTimer=0,presentResizeTimer=0,presentScrollFrame=0;
 // DingTalk-style laser pointer: a glowing dot with a short fading tail in
 // viewport coordinates, plus the two presentation flow modes.
 let presentLaser=true,presentMode='page',presentWheelAt=0,presentActivityTick=0;
 let presentIdle=false,presentEdgePrev=false,presentEdgeNext=false;
 let presentLaserDot=null,presentTrail=null,presentTrailCtx=null,presentTrailFrame=0;
 let presentTrailRatio=1,presentTrailDirty=null;
 let presentPointer=null,presentPulse=null,presentTrailPoints=[];
 // pointermove plus getCoalescedEvents() delivers every hardware sample in one
 // handler call per frame. pointerrawupdate fired the handler once per sample
 // instead, so a 1000 Hz mouse spent 1000 calls a second on bookkeeping that
 // the frame loop does anyway.
 const presentMoveEvent='pointermove';
 const key=new PluginKey('nextnotesTools');
 const editable=()=>env.canEdit()&&!env.busy()&&!presenting;
 const notify=text=>env.bridge()?.notice(text);
 function topBlock(pos){
  if(!view)return null;const doc=view.state.doc;pos=Math.max(0,Math.min(doc.content.size,pos));
  const $pos=doc.resolve(pos);if($pos.depth){const at=$pos.before(1);return {pos:at,node:doc.nodeAt(at)};}
  const result=doc.childAfter(pos);if(result.node)return {pos:result.offset,node:result.node};
  const last=doc.lastChild;return last?{pos:doc.content.size-last.nodeSize,node:last}:null;
 }
 function targetBlock(args={}){return topBlock(Number.isInteger(args.pos)?args.pos:hover);}
 function trackNewParagraph(state,focused){
  const {$from}=state.selection;
  if(!focused||!(state.selection instanceof TextSelection)||$from.parent.type.name!=='paragraph'){newParagraphPos=null;return;}
  const pos=$from.before();
  if(newParagraphPos!==pos)newParagraphPos=null;
  if(!$from.parent.content.size)newParagraphPos=pos;
 }
 function rootBlocks(){const out=[];view.state.doc.forEach((node,pos)=>out.push({node,pos}));return out;}
 function presentPadding(){return Math.min(140,Math.max(24,window.innerHeight*0.12));}
 function presentTop(pos){
  if(!pos)return 0;
  const dom=view.nodeDOM(pos);
  if(!dom||typeof dom.getBoundingClientRect!=='function')return null;
  return Math.max(0,dom.getBoundingClientRect().top+window.scrollY);
 }
 function presentBuild(split){
  const sections=[];
  view.state.doc.forEach((node,pos)=>{
   if(node.type.name==='heading'&&node.attrs.level<=split)sections.push({pos,title:node.textContent||'无标题',level:node.attrs.level});
  });
  // Text before the first heading is its own opening section.
  if(!sections.length||sections[0].pos>0){
   const lead=view.state.doc.textBetween(0,sections.length?sections[0].pos:view.state.doc.content.size,' ').trim();
   if(lead||!sections.length)sections.unshift({pos:0,title:'',level:0});
  }
  return sections;
 }
 function presentIndexAt(target){
  if(presentSections.length&&target>=Math.max(0,document.documentElement.scrollHeight-window.innerHeight)-2)return presentSections.length-1;
  const pad=presentPadding();let index=0;
  presentSections.forEach((section,at)=>{const top=presentTop(section.pos);if(top!==null&&top-pad<=target+8)index=at;});
  return index;
 }
 function presentIndexForPos(pos){
  let index=0;
  presentSections.forEach((section,at)=>{if(section.pos<=pos)index=at;});
  return index;
 }
 function presentScrollTo(top){
  if(!presenting)return;
  const max=Math.max(0,document.documentElement.scrollHeight-window.innerHeight);
  presentTarget=Math.max(0,Math.min(top,max));
  window.scrollTo({top:presentTarget,behavior:'smooth'});
  presentIndex=presentIndexAt(presentTarget);
  clearTimeout(presentSettleTimer);
  presentSettleTimer=setTimeout(()=>{
   presentSettleTimer=0;
   if(!presenting)return;
   presentIndex=presentIndexAt(window.scrollY);presentTarget=window.scrollY;schedule();
  },420);
  schedule();
 }
 function presentGo(index){
  if(index<0||index>=presentSections.length)return false;
  const top=presentTop(presentSections[index].pos);
  presentIndex=index;
  presentScrollTo(index===0?0:Math.max(0,(top??0)-presentPadding()));
  return true;
 }
 function presentNext(){
  if(!presenting)return false;
  const vh=window.innerHeight,docHeight=document.documentElement.scrollHeight;
  const max=Math.max(0,docHeight-vh);
  if(presentTarget>=max-6)return false;
  // 分页：每个标题节点就是一页，直接落到下一节。
  if(presentMode==='page'){
   if(presentIndex<presentSections.length-1)return presentGo(presentIndex+1);
   presentScrollTo(max);
   return true;
  }
  // 连续：按屏平滑滚动，不吸附标题。
  presentScrollTo(Math.min(presentTarget+vh*0.86,max));
  return true;
 }
 function presentPrev(){
  if(!presenting)return false;
  if(presentTarget<=6)return false;
  if(presentMode==='page'){
   const index=presentIndexAt(presentTarget);
   if(index>0)return presentGo(index-1);
   presentScrollTo(0);
   return true;
  }
  presentScrollTo(Math.max(0,presentTarget-window.innerHeight*0.86));
  return true;
 }
 function presentApply(){
  document.body.classList.toggle('presenting',presenting);
  document.body.classList.toggle('present-laser',presenting&&presentLaser);
 }
 // The tail is a fine, continuous light streak rather than a chain of stamps:
 // one path stroked three times (halo, beam, hot core) with a gradient that
 // fades toward the oldest point.
 // The backing store matches the device pixel ratio exactly. Capping it lower
 // made the compositor upscale the canvas, which turned every stroke edge into
 // a staircase; that was the visible "sawtooth" on the tail.
 const TRAIL_SIZE=440,TRAIL_MS=480,TRAIL_REACH=180;
 function presentSizeLaser(){
  if(!presentTrail)return;
  const ratio=Math.max(1,window.devicePixelRatio||1);
  presentTrailRatio=ratio;
  presentTrail.style.width=TRAIL_SIZE+'px';presentTrail.style.height=TRAIL_SIZE+'px';
  presentTrail.width=Math.round(TRAIL_SIZE*ratio);presentTrail.height=Math.round(TRAIL_SIZE*ratio);
  presentTrailCtx.setTransform(ratio,0,0,ratio,0,0);
  presentClearTrail();
 }
 function presentEnsureLaser(){
  if(presentLaserDot)return;
  const trail=document.createElement('canvas');
  trail.className='present-trail';trail.setAttribute('aria-hidden','true');
  const dot=document.createElement('div');
  dot.className='present-laser-dot';dot.setAttribute('aria-hidden','true');
  const core=document.createElement('div');
  core.className='present-laser-core';
  dot.appendChild(core);
  document.body.append(trail,dot);
  presentTrail=trail;presentTrailCtx=trail.getContext('2d');presentLaserDot=dot;
  presentSizeLaser();
 }
 function presentRemoveLaser(){
  presentClearTrail();
  if(presentTrail)presentTrail.remove();
  if(presentLaserDot)presentLaserDot.remove();
  presentTrail=presentTrailCtx=presentLaserDot=null;
 }
 function presentClearTrail(){
  presentTrailPoints=[];presentPointer=null;presentPulse=null;presentTrailDirty=null;
  if(presentTrailFrame){cancelAnimationFrame(presentTrailFrame);presentTrailFrame=0;}
  if(presentTrailCtx&&presentTrail)presentTrailCtx.clearRect(0,0,TRAIL_SIZE,TRAIL_SIZE);
 }
 function presentLaserFade(fromX,fromY,toX,toY,peak,color='255,59,48'){
  const fade=presentTrailCtx.createLinearGradient(fromX,fromY,toX,toY);
  fade.addColorStop(0,'rgba('+color+',0)');
  fade.addColorStop(.28,'rgba('+color+','+(peak*.4)+')');
  fade.addColorStop(1,'rgba('+color+','+peak+')');
  return fade;
 }
 function presentPaintTrail(){
  presentTrailFrame=0;
  if(!presenting||!presentLaser||!presentTrailCtx||!presentPointer)return;
  const now=performance.now(),ctx=presentTrailCtx,pointer=presentPointer,ratio=presentTrailRatio;
  // Drop expired points in place. filter() allocated a new array every frame,
  // which at 60 fps meant 60 short-lived arrays per second for the collector.
  let kept=0;
  for(const point of presentTrailPoints)if(now-point.t<TRAIL_MS)presentTrailPoints[kept++]=point;
  presentTrailPoints.length=kept;

  const points=presentTrailPoints;
  // Snap the canvas origin to whole device pixels. A fractional origin makes
  // the compositor resample the bitmap every frame, and because the phase
  // changes as the pointer moves, the stroke edges shimmer and stair-step.
  const originX=Math.round((pointer.x-TRAIL_SIZE/2)*ratio)/ratio;
  const originY=Math.round((pointer.y-TRAIL_SIZE/2)*ratio)/ratio;
  // The dot follows the pointer inside the frame, so both layers move together
  // and neither is a frame behind the other.
  presentLaserDot.style.opacity=1;
  presentLaserDot.style.transform='translate3d('+pointer.x+'px,'+pointer.y+'px,0)';
  presentTrail.style.transform='translate3d('+originX+'px,'+originY+'px,0)';
  // Clear only what the last frame touched. The backing store is now the full
  // device resolution, so wiping all of it every frame was the expensive part.
  if(presentTrailDirty){
   ctx.clearRect(presentTrailDirty.x,presentTrailDirty.y,presentTrailDirty.w,presentTrailDirty.h);
   presentTrailDirty=null;
  }
  let stale=0,first=0,last=0;
  if(points.length>1){
   const head=points[points.length-1];
   while(first<points.length-2&&Math.hypot(points[first+1].x-pointer.x,points[first+1].y-pointer.y)>TRAIL_REACH)first++;
   const tail=points[first];
   // Once the pointer stops, let the whole streak melt away instead of just
   // retracting point by point.
   stale=Math.max(0,Math.min(1,(TRAIL_MS-(now-head.t))/420));
   ctx.lineCap='round';ctx.lineJoin='round';
   // Straight segments between sparse samples read as corners at speed, which
   // is the other half of the "sawtooth" look. Curve through the midpoints so
   // the streak bends smoothly no matter how far apart the samples landed.
   last=points.length-1;
   ctx.beginPath();
   ctx.moveTo(tail.x-originX,tail.y-originY);
   for(let at=first+1;at<last;at++){
    const point=points[at],next=points[at+1];
    ctx.quadraticCurveTo(point.x-originX,point.y-originY,(point.x+next.x)/2-originX,(point.y+next.y)/2-originY);
   }
   ctx.lineTo(head.x-originX,head.y-originY);
   // Halo, beam, then a crisp hot core; each uses a gradient along the tail so
   // the streak fades out toward the oldest point instead of being cut off.
   ctx.globalAlpha=stale;
   ctx.strokeStyle=presentLaserFade(tail.x-originX,tail.y-originY,head.x-originX,head.y-originY,.18);ctx.lineWidth=18;ctx.stroke();
   ctx.strokeStyle=presentLaserFade(tail.x-originX,tail.y-originY,head.x-originX,head.y-originY,.65);ctx.lineWidth=6.5;ctx.stroke();
   ctx.strokeStyle=presentLaserFade(tail.x-originX,tail.y-originY,head.x-originX,head.y-originY,1,'255,96,80');ctx.lineWidth=2;ctx.stroke();
   ctx.globalAlpha=1;
  }
  // Remember what this frame touched so the next one clears only that. The
  // backing store is now the full device resolution, so wiping all of it every
  // frame was the expensive part of the paint.
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  const grow=(x,y,pad)=>{
   if(x-pad<minX)minX=x-pad;if(x+pad>maxX)maxX=x+pad;
   if(y-pad<minY)minY=y-pad;if(y+pad>maxY)maxY=y+pad;
  };
  if(points.length>1)for(let at=first;at<=last;at++)grow(points[at].x,points[at].y,12);
  // A quick ripple on click confirms that the press landed before the page turns.
  if(presentPulse){
   const progress=(now-presentPulse.t)/340;
   if(progress<1){
    const radius=6+26*progress;
    ctx.beginPath();
    ctx.arc(presentPulse.x-originX,presentPulse.y-originY,radius,0,Math.PI*2);
    ctx.strokeStyle='rgba(255,96,84,'+(.55*(1-progress)).toFixed(3)+')';
    ctx.lineWidth=2.6*(1-progress)+.6;
    ctx.stroke();
    grow(presentPulse.x,presentPulse.y,radius+4);
   }else presentPulse=null;
  }
  if(minX<=maxX){
   const x0=Math.max(0,minX-originX),y0=Math.max(0,minY-originY);
   presentTrailDirty={
    x:x0,y:y0,
    w:Math.min(TRAIL_SIZE,maxX-originX)-x0,
    h:Math.min(TRAIL_SIZE,maxY-originY)-y0
   };
  }
  if((points.length&&stale>0)||presentPulse)presentTrailFrame=requestAnimationFrame(presentPaintTrail);
 }
 function presentMoveLaser(x,y){
  if(!presentLaser||!presentLaserDot)return;
  const now=performance.now();
  presentPointer={x,y};
  // Sample on distance, not on time: a distance threshold keeps the curve
  // geometry stable regardless of how fast the device reports.
  const last=presentTrailPoints[presentTrailPoints.length-1];
  if(!last||Math.hypot(x-last.x,y-last.y)>=2){
   presentTrailPoints.push({x,y,t:now});
   if(presentTrailPoints.length>200)presentTrailPoints.splice(0,presentTrailPoints.length-200);
  }
  // No style writes here. The frame below applies the latest position once.
  if(!presentTrailFrame)presentTrailFrame=requestAnimationFrame(presentPaintTrail);
 }
 function presentLaserPulse(event){
  if(!presenting||!presentLaser||!presentLaserDot||event.button!==0)return;
  presentPointer={x:event.clientX,y:event.clientY};
  presentPulse={x:event.clientX,y:event.clientY,t:performance.now()};
  if(!presentTrailFrame)presentTrailFrame=requestAnimationFrame(presentPaintTrail);
 }
 function presentSetLaser(enabled){
  presentLaser=!!enabled;
  document.body.classList.toggle('present-laser',presenting&&presentLaser);
  if(!presentLaser){presentClearTrail();if(presentLaserDot)presentLaserDot.style.opacity=0;}
  schedule();
  return true;
 }
 function presentSetMode(mode){
  presentMode=mode==='continuous'?'continuous':'page';
  if(presenting)presentGo(presentIndex);
  schedule();
  return true;
 }
 // In paged mode the wheel turns pages instead of free-scrolling; in
 // continuous mode it keeps the native smooth scroll.
 function presentWheel(event){
  if(!presenting||presentMode!=='page')return;
  const delta=Math.abs(event.deltaY)>=Math.abs(event.deltaX)?event.deltaY:event.deltaX;
  if(!delta)return;
  event.preventDefault();
  const now=Date.now();
  if(now-presentWheelAt<520)return;
  presentWheelAt=now;
  if(delta>0)presentNext();else presentPrev();
 }
 function presentClick(event){
  if(!presenting)return;
  if(event.button!==0||event.ctrlKey||event.metaKey||event.altKey)return;
  if(event.target.closest?.('button,input,textarea,select,.link-hint'))return;
  event.preventDefault();event.stopPropagation();
  if(event.clientX<=window.innerWidth*.22)presentPrev();else presentNext();
 }
 // Body classes drive universal selectors (`body.present-idle * {cursor:none}`),
 // so writing them recalculates style for every node in the document — on a long
 // note that is milliseconds per write, and the old code wrote three classes on
 // every throttled move. Track the state in JS and only touch the DOM when the
 // value actually flips.
 function presentSetBodyState(name,flag,current){
  if(current===flag)return current;
  document.body.classList.toggle(name,flag);
  return flag;
 }
 function presentOnMousemove(event){
  if(!presenting)return;
  const x=event&&typeof event.clientX==='number'?event.clientX:-1;
  if(x<0)return;
  const now=performance.now();
  // Every hardware sample arrives in one call, so fast flicks keep their full
  // path instead of being reduced to whatever the frame rate could carry.
  const samples=typeof event.getCoalescedEvents==='function'?event.getCoalescedEvents():null;
  if(samples&&samples.length){
   for(const sample of samples)presentMoveLaser(sample.clientX,sample.clientY);
  }else presentMoveLaser(x,event.clientY);
  // The remaining bookkeeping only needs to run a few times a second.
  if(now-presentActivityTick<120)return;
  presentActivityTick=now;
  presentEdgePrev=presentSetBodyState('present-edge-prev',x<window.innerWidth*.1,presentEdgePrev);
  presentEdgeNext=presentSetBodyState('present-edge-next',x>window.innerWidth*.9,presentEdgeNext);
  if(presentIdle){
   presentIdle=false;
   document.body.classList.remove('present-idle');
  }
  clearTimeout(presentCursorTimer);
  presentCursorTimer=setTimeout(()=>{
   if(!presenting)return;
   presentIdle=true;
   document.body.classList.add('present-idle');
  },1800);
 }
 function presentOnMouseleave(){if(presentLaserDot)presentLaserDot.style.opacity=0;}
 function presentOnScroll(){
  if(!presenting||presentSettleTimer||presentScrollFrame)return;
  presentScrollFrame=requestAnimationFrame(()=>{
   presentScrollFrame=0;
   if(!presenting||presentSettleTimer)return;
   presentIndex=presentIndexAt(window.scrollY);presentTarget=window.scrollY;schedule();
  });
 }
 function presentOnResize(){
  if(!presenting||!presentSections.length)return;
  clearTimeout(presentResizeTimer);
  presentResizeTimer=setTimeout(()=>{
   if(!presenting||!presentSections.length)return;
   const top=presentTop(presentSections[presentIndex].pos);
   const target=presentIndex===0?0:Math.max(0,(top??0)-presentPadding());
   const max=Math.max(0,document.documentElement.scrollHeight-window.innerHeight);
   presentTarget=Math.min(target,max);
   window.scrollTo({top:presentTarget,behavior:'auto'});
   presentIndex=presentIndexAt(presentTarget);presentSizeLaser();schedule();
  },120);
 }
 function presentKey(event){
  if(!presenting||event.isComposing)return false;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();env.bridge()?.exitPresentation?.();return true;}
  if(event.altKey||event.ctrlKey||event.metaKey)return false;
  let handled=true;
  if(event.key==='ArrowRight'||event.key==='ArrowDown'||event.key==='PageDown')presentNext();
  else if(event.key===' ')(event.shiftKey?presentPrev:presentNext)();
  else if(event.key==='ArrowLeft'||event.key==='ArrowUp'||event.key==='PageUp')presentPrev();
  else if(event.key==='Home')presentGo(0);
  else if(event.key==='End')presentGo(presentSections.length-1);
  else if(event.key==='l'||event.key==='L')presentSetLaser(!presentLaser);
  else if(event.key==='m'||event.key==='M')presentSetMode(presentMode==='page'?'continuous':'page');
  else handled=false;
  if(handled){event.preventDefault();event.stopPropagation();}
  return handled;
 }
 function presentCleanup(){
  presenting=false;presentSections=[];presentIndex=0;presentTarget=0;
  document.removeEventListener('keydown',presentKey,true);
  document.removeEventListener('click',presentClick,true);
  document.removeEventListener(presentMoveEvent,presentOnMousemove,true);
  document.removeEventListener('pointerdown',presentLaserPulse,true);
  document.removeEventListener('mouseleave',presentOnMouseleave,true);
  window.removeEventListener('scroll',presentOnScroll);
  window.removeEventListener('resize',presentOnResize);
  window.removeEventListener('wheel',presentWheel);
  clearTimeout(presentCursorTimer);clearTimeout(presentSettleTimer);clearTimeout(presentResizeTimer);
  presentCursorTimer=presentSettleTimer=presentResizeTimer=0;
  if(presentScrollFrame)cancelAnimationFrame(presentScrollFrame);
  presentScrollFrame=0;
  presentRemoveLaser();
  presentIdle=presentEdgePrev=presentEdgeNext=false;
  if(document.body)document.body.classList.remove('presenting','present-laser','present-idle','present-edge-prev','present-edge-next');
  document.documentElement.classList.remove('presenting');
 }
 function presentStart(args={}){
  if(presenting||!view||env.busy()||env.sourceMode?.())return false;
  presenting=true;
  presentLaser=args.laser!==false;
  presentMode=args.mode==='continuous'?'continuous':'page';
  presentSaved={scrollY:window.scrollY,selection:view.state.selection.toJSON(),collapsed:new Set(collapsed)};
  collapsed.clear();refresh();
  env.setPresenting?.(true);
  document.documentElement.classList.add('presenting');
  presentApply();
  presentEnsureLaser();
  presentWheelAt=0;presentActivityTick=0;
  presentIdle=presentEdgePrev=presentEdgeNext=false;
  presentSections=presentBuild(Math.max(1,Math.min(6,Number(args.split)||2)));
  presentIndex=0;presentTarget=window.scrollY;
  document.addEventListener('keydown',presentKey,true);
  document.addEventListener('click',presentClick,true);
  document.addEventListener(presentMoveEvent,presentOnMousemove,{capture:true,passive:true});
  document.addEventListener('pointerdown',presentLaserPulse,true);
  document.addEventListener('mouseleave',presentOnMouseleave,true);
  window.addEventListener('scroll',presentOnScroll,{passive:true});
  window.addEventListener('resize',presentOnResize);
  window.addEventListener('wheel',presentWheel,{passive:false});
  presentGo(args.fromCursor?presentIndexForPos(view.state.selection.from):0);
  schedule();
  return true;
 }
 function presentExit(){
  if(!presenting)return false;
  const saved=presentSaved;presentSaved=null;
  presentCleanup();
  if(view){
   env.setPresenting?.(false);
   if(saved)try{view.dispatch(view.state.tr.setSelection(TextSelection.fromJSON(view.state.doc,saved.selection)).setMeta('addToHistory',false));}catch{}
  }
  if(saved){window.scrollTo(0,saved.scrollY);collapsed=new Set(saved.collapsed);}
  refresh();schedule();
  return true;
 }
 // F5 may be claimed by the web view before QML shortcuts see it, so ask the
 // shell through the bridge instead of relying on the window shortcut alone.
 function presentShortcut(event){
  if(presenting||event.key!=='F5'||event.isComposing||event.ctrlKey||event.metaKey||event.altKey)return;
  event.preventDefault();event.stopPropagation();
  env.bridge()?.requestPresentation?.({fromCursor:!!event.shiftKey});
 }
 document.addEventListener('keydown',presentShortcut,true);
 function matches(doc=view.state.doc){
  if(!query)return [];
  if(doc===cachedMatchesDoc&&query===cachedMatchesQuery&&caseSensitive===cachedMatchesCase)return cachedMatches;
  const found=[],expression=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),caseSensitive?'gu':'giu');
  doc.descendants((node,pos)=>{
   if(!node.isTextblock)return;
   const text=[],segments=[];let length=0;
   node.descendants((child,offset)=>{
    const value=child.isText?child.text:child.type.name==='hardbreak'?'\n':child.isLeaf?'\uFFFC':'';
    if(value){segments.push({offset:length,pos:pos+1+offset});text.push(value);length+=value.length;}
   });
   const position=index=>{if(index===length)return pos+1+node.content.size;let low=0,high=segments.length;while(low+1<high){const mid=(low+high)>>1;if(segments[mid].offset<=index)low=mid;else high=mid;}return segments[low].pos+index-segments[low].offset;};
   const raw=text.join('');
   for(const match of raw.matchAll(expression))found.push({from:position(match.index),to:position(match.index+match[0].length)});
   return false;
  });cachedMatchesDoc=doc;cachedMatchesQuery=query;cachedMatchesCase=caseSensitive;cachedMatches=found;return found;
 }
 function decorations(state){
  const items=[];let hiddenUntil=-1;
  const ids=new Map();
  const blocks=[];state.doc.forEach((node,pos)=>blocks.push({node,pos}));
  for(let i=0;i<blocks.length;i++){
   const {node,pos}=blocks[i];
   if(node.type.name==='heading'){
    const base=node.attrs.id||node.textContent.trim().toLowerCase().replace(/\s+/g,'-').replace(/[^\p{L}\p{N}_-]/gu,'')||'heading';
    const count=ids.get(base)||0;ids.set(base,count+1);items.push(Decoration.node(pos,pos+node.nodeSize,{id:count?base+'-'+count:base}));
   }
   if(pos<hiddenUntil){items.push(Decoration.node(pos,pos+node.nodeSize,{class:'folded-content'}));continue;}
   if(node.type.name==='heading'&&collapsed.has(pos)){
    items.push(Decoration.node(pos,pos+node.nodeSize,{class:'folded-heading'}));
    hiddenUntil=state.doc.content.size;
    for(let j=i+1;j<blocks.length;j++)if(blocks[j].node.type.name==='heading'&&blocks[j].node.attrs.level<=node.attrs.level){hiddenUntil=blocks[j].pos;break;}
   }
  }
  // During IME, keep existing decorations mapped; composition owns its DOM.
  if(query&&!env.busy())for(const m of matches(state.doc))items.push(Decoration.inline(m.from,m.to,{class:'editor-search-match'},{sourceSearch:true}));
  return DecorationSet.create(state.doc,items);
 }
 function slashParagraph($from){
  if($from.parent.type.name!=='paragraph')return false;
  for(let depth=$from.depth-1;depth>0;depth--)if($from.node(depth).type.name==='list_item')return false;
  return true;
 }
 function slash(){
  if(!view||!editable()||!view.state.selection.empty)return null;
  const {$from}=view.state.selection;
  const text=$from.parent.textBetween(0,$from.parentOffset,'\n','\uFFFC');
  if(suppressedSlash&&($from.pos!==suppressedSlash.pos||text!==suppressedSlash.text))suppressedSlash=null;
  if(!slashParagraph($from)||suppressedSlash)return null;
  const match=/^\/([^/\n]{0,40})$/.exec(text);if(!match)return null;
  const term=match[1].trim().toLocaleLowerCase();
  const items=slashEntries.filter(entry=>entry[2].includes(term)||entry[1].includes(term)).map(([command,label])=>({command,label}));
  if(text!==lastSlash){lastSlash=text;slashIndex=0;}
  slashIndex=Math.max(0,Math.min(slashIndex,items.length-1));
  const r=view.coordsAtPos($from.pos);
  return {query:term,items,index:slashIndex,from:$from.start(),to:$from.pos,x:r.left,y:r.bottom};
 }
 function geometry(block){
  if(!block||block.node.type.name==='raw_source')return null;const dom=view.nodeDOM(block.pos);if(!(dom instanceof Element))return null;
  const r=dom.getBoundingClientRect();if(r.height<=0)return null;
  const selectedRange=range({pos:block.pos,selection:true});
  return {x:r.left,pos:block.pos,end:block.pos+block.node.nodeSize,type:block.node.type.name,title:block.node.textContent.slice(0,40),y:r.top,height:r.height,
   canMoveUp:selectedRange.from>0,canMoveDown:selectedRange.to<view.state.doc.content.size,canConvert:block.node.isTextblock,
   ...(block.node.type.name==='code_block'?{source:block.node.textContent,language:block.node.attrs.language||''}:{})};
 }
 function ui(){
  uiTimer=null;if(!view||!env.bridge())return;
  const blocks=rootBlocks();
  if(cachedDoc!==view.state.doc){
   cachedDoc=view.state.doc;cachedOutline=blocks.filter(b=>b.node.type.name==='heading').map(b=>({pos:b.pos,level:b.node.attrs.level,title:b.node.textContent||'无标题'}));
   cachedText=view.state.doc.textBetween(0,view.state.doc.content.size,'\n','\uFFFC');
   const characters=Array.from(cachedText.replace(/\s/g,'')).length;
   const approximate=cachedText.length>200000;let words=0;
   if(!approximate&&typeof Intl.Segmenter==='function')for(const segment of new Intl.Segmenter('zh',{granularity:'word'}).segment(cachedText)){if(segment.isWordLike)++words;}
   else for(const match of cachedText.matchAll(/[\p{L}\p{N}_]+/gu))++words;
   cachedStats={characters,words,approximate,minutes:Math.max(1,Math.ceil(characters/500))};
  }
  const outline=cachedOutline.map(b=>({...b,folded:collapsed.has(b.pos)}));
  const selected=view.state.selection.empty?'':view.state.doc.textBetween(view.state.selection.from,view.state.selection.to,'\n');
  // A fresh paragraph stays unobstructed for its first editing session.
  // Existing content remains draggable even while its text has focus.
  trackNewParagraph(view.state,view.hasFocus());
  const editingBlock=newParagraphPos===null?null:topBlock(newParagraphPos+1);
  const state={epoch:env.epoch(),outline,stats:{...cachedStats,selected:Array.from(selected.replace(/\s/g,'')).length},
   block:geometry(topBlock(hover)),blockHandleVisible:blockHandleVisible&&editable()&&editingBlock?.pos!==hover,slash:slash(),search:{total:matches().length,current:searchIndex+1},pending,
   canPasteBlock:!!clipboardBlock,dropTarget:dragPreview&&editable()?dropTarget(dragPreview):null,
   context:contextRequest?{request:contextRequest.request,block:geometry(topBlock(contextRequest.pos))}:null};
  const block=topBlock(view.state.selection.from);
  if(block?.node.type.name==='code_block')state.code={pos:block.pos,source:block.node.textContent,language:block.node.attrs.language||''};
  state.tableWidths=blocks.filter(b=>b.node.type.name==='table').map(b=>Array.from({length:b.node.firstChild.childCount},(_,i)=>b.node.firstChild.child(i).attrs.colwidth));
  const {$from}=view.state.selection;
  for(let d=$from.depth;d>0;d--)if($from.node(d).type.name==='table'){
   const table=$from.node(d);state.table={row:$from.index(d),column:$from.index(d+1),rows:table.childCount,columns:table.firstChild.childCount};break;
  }
  const node=view.state.selection.node;
  if(node?.type.name==='image')state.image={pos:view.state.selection.from,...node.attrs};
  if(node&&['math_inline','math_block'].includes(node.type.name))state.math={pos:view.state.selection.from,source:node.textContent,display:node.type.name==='math_block'};
  if(presenting)state.present={active:true,index:presentIndex+1,total:presentSections.length,title:presentSections[presentIndex]?.title||'',progress:presentSections.length?Math.min(1,(presentIndex+1)/presentSections.length):0,mode:presentMode,laser:presentLaser};
  const encoded=JSON.stringify(state);if(encoded!==lastUI){lastUI=encoded;env.bridge().ui(encoded);}
 }
 function schedule(){if(!uiTimer)uiTimer=setTimeout(ui,35);}
 function hideBlockHandle(){if(blockHandleVisible){blockHandleVisible=false;schedule();}return false;}
 function refresh(){if(view&&!env.busy())view.dispatch(view.state.tr.setMeta(key,'refresh'));schedule();}
 function boundary(tr){return closeHistory(tr);}
 function commit(tr){view.dispatch(boundary(tr));view.dispatch(closeHistory(view.state.tr));env.report();schedule();}
 function range(args={}){
  const block=targetBlock(args);if(!block)return null;
  if(args.selection&&!view.state.selection.empty){const first=topBlock(view.state.selection.from),last=topBlock(Math.max(view.state.selection.from,view.state.selection.to-1));if(block.pos>=first.pos&&block.pos<=last.pos)return {from:first.pos,to:last.pos+last.node.nodeSize};}
  return {from:block.pos,to:block.pos+block.node.nodeSize};
 }
 function clearDragGhost(){
  dragGhost?.remove();dragGhost=null;
  dragSource?.classList.remove('editor-drag-source');dragSource=null;
 }
 function updateDragGhost(args){
  // Legacy callers can preview a boundary without supplying a pointer position.
  if(!Number.isFinite(args.x))return;
  const block=targetBlock(args),dom=block&&view.nodeDOM(block.pos);
  if(!(dom instanceof Element))return;
  if(dragSource!==dom){
   clearDragGhost();
   const rect=dom.getBoundingClientRect(),clone=dom.cloneNode(true);
   clone.classList.remove('editor-selected-block','ProseMirror-selectednode','editor-empty-line');
   for(const el of [clone,...clone.querySelectorAll('*')]){
    el.removeAttribute('id');el.removeAttribute('contenteditable');el.removeAttribute('data-placeholder');
    el.classList.remove('editor-selected-block','ProseMirror-selectednode');
   }
   dragGhost=document.createElement('div');dragGhost.className='editor-drag-ghost';
   dragGhost.setAttribute('aria-hidden','true');dragGhost.inert=true;
   dragGhost.style.width=rect.width+'px';
   const content=document.createElement('div');content.className='editor-drag-content ProseMirror';content.append(clone);dragGhost.append(content);
   document.body.append(dragGhost);dragSource=dom;dragSource.classList.add('editor-drag-source');
  }
  const rect=dom.getBoundingClientRect(),offset=Math.max(0,Math.min(args.offsetY||0,rect.height));
  dragGhost.style.transform=`translate3d(${args.x+18}px,${args.y-offset+8}px,0)`;
 }
 // Preview and release share one calculation: the line marks a real block boundary.
 // Ignore folded nodes, and use the gap between visible blocks rather than pointer y.
 function dropTarget(args){
  const r=range(args);if(!r||!Number.isFinite(args.y))return null;
  const blocks=rootBlocks().map(block=>({block,rect:view.nodeDOM(block.pos)?.getBoundingClientRect()})).filter(item=>item.rect?.height>0);
  if(!blocks.length)return null;
  const before=blocks.findIndex(item=>args.y<item.rect.top+item.rect.height/2);
  const next=before>=0?blocks[before]:null,previous=before>0?blocks[before-1]:before<0?blocks.at(-1):null;
  const pos=next?next.block.pos:view.state.doc.content.size;
  if(pos>=r.from&&pos<=r.to)return null;
  const rect=next?.rect||previous.rect;
  return {pos,x:rect.left,y:next?(previous?(previous.rect.bottom+rect.top)/2:rect.top):rect.bottom,width:rect.width};
 }
 function moveBlock(args){
  const r=range(args);if(!r)return false;
  let target;
  const blocks=rootBlocks(),idx=blocks.findIndex(b=>b.pos===r.from);
  if(args.direction==='up')target=blocks[idx-1]?.pos;
  else if(args.direction==='down'){const after=blocks.find(b=>b.pos>=r.to);target=after?after.pos+after.node.nodeSize:undefined;}
  else if(typeof args.y==='number')target=dropTarget(args)?.pos;
  if(target===undefined||target>=r.from&&target<=r.to)return false;
  clearDragGhost();dragPreview=null;
  const content=view.state.doc.slice(r.from,r.to).content;let tr=view.state.tr.delete(r.from,r.to);
  const at=tr.mapping.map(target,-1);tr=tr.insert(at,content);
  tr.setMeta('nextnotesMovedBlock',{from:r.from,to:r.to,at});
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size,at+1))));commit(tr.scrollIntoView());return true;
 }
 function navigateSearch(direction=1){
  const all=matches();if(!all.length){searchIndex=-1;schedule();return false;}
  const from=view.state.selection.from;
  let index=all.findIndex(m=>m.from===from&&m.to===view.state.selection.to);
  if(index<0)index=direction>0?all.findIndex(m=>m.from>=from):all.findLastIndex(m=>m.to<=view.state.selection.to);
  else index=(index+direction+all.length)%all.length;
  if(index<0)index=direction>0?0:all.length-1;
  searchIndex=index;const match=all[index];
  // Reveal a match hidden by a collapsed section without altering Markdown.
  collapsed.clear();view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,match.from,match.to)).setMeta(key,'refresh').scrollIntoView());schedule();return true;
 }
 function footnote(text){
  let index=1;const used=new Set();view.state.doc.descendants(node=>{if(node.type.name.startsWith('footnote'))used.add(node.attrs.label||node.attrs.identifier);});while(used.has('note'+index))index++;
  const id='note'+index,parsed=env.editor().action(ctx=>ctx.get(parserCtx)(`x[^${id}]\n\n[^${id}]: ${text||'脚注内容'}\n`));
  let reference,definition;parsed.descendants(node=>{if(node.type.name==='footnote_reference')reference=node;if(node.type.name==='footnote_definition')definition=node;});
  if(!reference||!definition)return false;
  let tr=view.state.tr.replaceSelectionWith(reference);const end=tr.doc.content.size;tr=tr.insert(end,definition);commit(tr);return true;
 }
 function setMath(args){
  const type=view.state.schema.nodes[args.display?'math_block':'math_inline'];
  const node=type.create(null,args.source?view.state.schema.text(args.source):null);
  let tr=view.state.tr;
  const at=Number.isInteger(args.pos)?args.pos:-1,old=at>=0?tr.doc.nodeAt(at):null;
  if(old&&old.type.name.startsWith('math_'))tr=tr.replaceWith(at,at+old.nodeSize,node);
  else tr=tr.replaceSelectionWith(node);
  commit(tr);return true;
 }
 function jump(pos){collapsed.clear();view.dispatch(view.state.tr.setMeta(key,'refresh').setSelection(TextSelection.near(view.state.doc.resolve(Math.min(view.state.doc.content.size,pos+1)))).scrollIntoView());view.focus();schedule();}
 function applySlash(index=slashIndex){
  const state=slash(),entry=state?.items[index];if(!entry)return false;
  view.dispatch(closeHistory(view.state.tr.delete(state.from,state.to)));lastSlash='';
  if(entry.command==='attachment'){chooseAttachment();return true;}
  if(entry.command==='math'){env.nativeTool(entry.command);return true;}
  if(entry.command==='footnote')return footnote('脚注内容');
  if(entry.command==='toc')return run('insertToc');
  if(entry.command==='mermaid'){env.command('codeblock','',{join:true});const b=topBlock(view.state.selection.from);commit(view.state.tr.setNodeMarkup(b.pos,undefined,{...b.node.attrs,language:'mermaid'}));return true;}
  return env.command(entry.command,'',{join:true});
 }
 function run(name,args={}){
  if(!view)return false;
  if(typeof args==='string')args={value:args};
  if(name==='dismissSlash'){const p=view.state.selection.$from;suppressedSlash={pos:p.pos,text:p.parent.textBetween(0,p.parentOffset,'\n','\uFFFC')};schedule();return true;}
  if(name==='contextBlock'){
   const hit=view.posAtCoords({left:args.x,top:args.y});
   contextRequest={request:args.request,pos:hit?.pos??view.state.selection.from};ui();return true;
  }
  if(name==='cancelBlockMove'){const active=!!dragPreview;dragPreview=null;clearDragGhost();if(active)refresh();else schedule();return true;}
  if(name==='search'){query=args.query||'';caseSensitive=!!args.caseSensitive;searchIndex=-1;refresh();return true;}
  if(name==='findNext')return navigateSearch(args.direction||1);
  if(name==='dragScroll'){window.scrollBy(0,args.delta||0);schedule();return true;}
  if(name==='jump'){jump(args.pos||0);return true;}
  if(name==='toggleFold'){const b=targetBlock(args);if(b?.node.type.name!=='heading')return false;if(collapsed.has(b.pos))collapsed.delete(b.pos);else collapsed.add(b.pos);refresh();return true;}
  if(name==='unfoldAll'){collapsed.clear();refresh();return true;}
  if(name==='foldAll'){collapsed=new Set(cachedOutline.map(b=>b.pos));refresh();return true;}
  if(name==='presentStart')return presentStart(args);
  if(name==='presentExit')return presentExit();
  if(name==='presentNext')return presentNext();
  if(name==='presentPrev')return presentPrev();
  if(name==='presentGo')return presentGo(Number(args.index)||0);
  if(name==='presentEnd')return presentGo(presentSections.length-1);
  if(name==='presentLaser')return presentSetLaser(args.enabled!==false);
  if(name==='presentMode')return presentSetMode(args.mode);
  if(name==='copyCode'){const b=targetBlock(args);if(b?.node.type.name!=='code_block')return false;env.bridge()?.copyText(b.node.textContent);notify('代码已复制');return true;}
  if(name==='replace'||name==='replaceAll'){
   if(!editable())return false;const all=matches();if(!all.length)return false;
   const chosen=name==='replaceAll'?all:all.filter(m=>m.from===view.state.selection.from&&m.to===view.state.selection.to);
   if(!chosen.length)return navigateSearch(1);
   let tr=view.state.tr;for(const m of [...chosen].reverse())tr=tr.insertText(args.replacement||'',m.from,m.to);commit(tr);notify(`已替换 ${chosen.length} 处`);return true;
  }
  if(!editable())return false;
  if(name==='previewBlockMove'){const first=!dragPreview;dragPreview=args;updateDragGhost(args);if(first)refresh();else schedule();return true;}
  if(name==='slashChoose')return applySlash(args.index);
  if(name==='selectBlock'){
   const b=targetBlock(args);if(!b)return false;
   const selection=args.extend?TextSelection.between(view.state.doc.resolve(Math.min(view.state.selection.from,b.pos)),view.state.doc.resolve(Math.max(view.state.selection.to,b.pos+b.node.nodeSize))):args.focus===false&&b.node.isTextblock?TextSelection.create(view.state.doc,b.pos+1,b.pos+b.node.nodeSize-1):NodeSelection.create(view.state.doc,b.pos);
   view.dispatch(view.state.tr.setSelection(selection).setMeta(key,'block-selection'));if(args.focus!==false)view.focus();return true;
  }
  if(name==='moveBlock')return moveBlock(args);
  if(name==='duplicateBlock'||name==='deleteBlock'||name==='copyBlock'){
   const r=range(args);if(!r)return false;const slice=view.state.doc.slice(r.from,r.to);
   if(name==='copyBlock'){clipboardBlock=slice;env.bridge()?.copyText(env.editor().action(ctx=>ctx.get(serializerCtx)(view.state.schema.topNodeType.create(null,slice.content))));notify('块已复制');return true;}
   commit(name==='deleteBlock'?view.state.tr.deleteRange(r.from,r.to):view.state.tr.insert(r.to,slice.content));return true;
  }
  if(name==='pasteBlock'&&clipboardBlock){const r=range(args);if(r){commit(view.state.tr.insert(r.to,clipboardBlock.content));return true;}}
  if(name==='blockType'){
   const b=targetBlock(args);if(!b?.node.isTextblock)return false;
   view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,b.pos+1,b.pos+b.node.nodeSize-1)));
   return env.command(args.command,'');
  }
  if(name==='codeLanguage'){
   const b=targetBlock(args);if(b?.node.type.name!=='code_block')return false;commit(view.state.tr.setNodeMarkup(b.pos,undefined,{...b.node.attrs,language:args.language||''}));return true;
  }
  if(name==='setMath')return setMath(args);
  if(name==='footnote')return footnote(args.text);
  if(name==='imageAlt'){
   const node=view.state.doc.nodeAt(args.pos);if(node?.type.name!=='image')return false;commit(view.state.tr.setNodeMarkup(args.pos,undefined,{...node.attrs,alt:args.alt||''}));return true;
  }
  if(name==='insertToc'){
   const type=view.state.schema.nodes.toc;if(!type)return false;commit(view.state.tr.replaceSelectionWith(type.create()));return true;
  }
  if(name==='chooseAttachment'){chooseAttachment();return true;}
  return false;
 }
 function makeImport(name,source,data){
  const id='upload-'+env.epoch()+'-'+(++request),currentEpoch=env.epoch();pending++;env.report();schedule();
  return new Promise(resolve=>{imports.set(id,{resolve,epoch:currentEpoch});env.bridge().importFile(id,currentEpoch,source||'',name,data||'');});
 }
 async function uploader(files,schema){
  const nodes=[];pending++;env.report();schedule();
  try{
   for(const file of Array.from(files)){
    if(file.size>32*1024*1024){notify('单个附件最大 32 MiB');continue;}
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file);});
    const result=await makeImport(file.name,'',data);if(!result.ok)continue;
    nodes.push(result.image?schema.nodes.image.create({src:result.url,alt:file.name}):schema.text(file.name,[schema.marks.link.create({href:result.url})]));
   }
   if(files.length&&!nodes.length)notify('附件导入未完成，请检查文件是否可读');
   while(env.busy())await new Promise(resolve=>setTimeout(resolve,30));
   return nodes;
  }catch{notify('附件读取失败，请重新选择文件');return nodes;}
  finally{setTimeout(()=>{pending=Math.max(0,pending-1);env.report();schedule();},0);}
 }
 function chooseAttachment(){
  const id='upload-'+env.epoch()+'-'+(++request);bookmarks.set(id,{epoch:env.epoch(),bookmark:view.state.selection.getBookmark()});pending++;env.report();schedule();env.bridge().chooseFile(id,env.epoch());
 }
 // Import file:// drops that arrive without File objects by letting the native
 // side read the path (host or document-portal path) and register the asset.
 async function importUrls(uris,pos){
  const nodes=[];
  for(const uri of uris){
   let name='附件';try{name=decodeURIComponent(new URL(uri).pathname.split('/').pop()||name);}catch{}
   const result=await makeImport(name,uri,'');if(!result.ok)continue;
   const schema=view.state.schema;
   nodes.push(result.image?schema.nodes.image.create({src:result.url,alt:name}):schema.text(name,[schema.marks.link.create({href:result.url})]));
  }
  while(env.busy())await new Promise(resolve=>setTimeout(resolve,30));
  if(nodes.length){const at=Math.max(0,Math.min(typeof pos==='number'?pos:view.state.selection.from,view.state.doc.content.size));commit(view.state.tr.insert(at,...nodes).scrollIntoView());}
  else notify('附件导入未完成，请检查文件是否可读');
 }
 async function importResult(id,generation,result){
  const item=imports.get(id);if(item){imports.delete(id);pending=Math.max(0,pending-1);item.resolve(item.epoch===env.epoch()&&generation===env.epoch()?result:{ok:false});}
  const bookmark=bookmarks.get(id);if(bookmark){
   while(env.busy())await new Promise(resolve=>setTimeout(resolve,30));
   bookmarks.delete(id);
   if(result.ok&&bookmark.epoch===env.epoch()&&generation===env.epoch()){
    const schema=view.state.schema,node=result.image?schema.nodes.image.create({src:result.url,alt:result.name||''}):schema.text(result.name||'附件',[schema.marks.link.create({href:result.url})]);
    const selection=bookmark.bookmark.resolve(view.state.doc);commit(view.state.tr.setSelection(selection).replaceSelectionWith(node));
   }
   pending=Math.max(0,pending-1);
  }
  if(!result.ok&&result.error!=='cancelled')notify('附件导入未完成，请重试或检查文件大小与权限');
  env.report();schedule();
 }
 async function exportReady(token){
  if(env.busy()||pending){setTimeout(()=>exportReady(token),40);return;}
  await document.fonts.ready;
  // Wait for diagram rendering and decode images before PDF capture.
  await env.waitForPreview?.();
  await Promise.all(Array.from(view.dom.querySelectorAll('img')).map(image=>image.decode?.().catch(()=>{})));
  const clone=view.dom.cloneNode(true);clone.classList.remove('ProseMirror-focused','editor-block-selection');
  for(const el of clone.querySelectorAll('.editor-selected-block,.ProseMirror-selectednode'))el.classList.remove('editor-selected-block','ProseMirror-selectednode');
  for(const el of clone.querySelectorAll('[contenteditable]'))el.removeAttribute('contenteditable');
  for(const el of clone.querySelectorAll('.folded-content'))el.classList.remove('folded-content');
  for(const el of clone.querySelectorAll('.editor-search-match'))el.classList.remove('editor-search-match');
  for(const el of clone.querySelectorAll('.editor-empty-line')){el.classList.remove('editor-empty-line');el.removeAttribute('data-placeholder');}
  for(const el of clone.querySelectorAll('.ProseMirror-gapcursor,.ProseMirror-separator,.ProseMirror-trailingBreak,.ProseMirror-widget,.column-resize-handle'))el.remove();
  env.bridge().exportReady(token,env.epoch(),clone.outerHTML);
  return clone.outerHTML;
 }
 const plugin=new Plugin({key,
  state:{init:()=>DecorationSet.empty,apply(tr,old,oldState,newState){
   if(tr.selectionSet||tr.docChanged)suppressedSlash=null;
   // Capture an empty paragraph before its first keystroke, even between UI reports.
   trackNewParagraph(oldState,!!view?.hasFocus());
   if(newParagraphPos!==null&&tr.docChanged){
    const mapped=tr.mapping.mapResult(newParagraphPos);
    newParagraphPos=mapped.deleted||tr.getMeta('nextnotesMovedBlock')?null:mapped.pos;
   }
   trackNewParagraph(newState,!!view?.hasFocus());
   if(tr.selectionSet||tr.docChanged)blockSelection=tr.getMeta(key)==='block-selection';
   if(tr.docChanged){
    collapsed=new Set(Array.from(collapsed,p=>tr.mapping.map(p)));
    // A move is delete + insert: ordinary mapping loses the moved block's identity.
    const moved=tr.getMeta('nextnotesMovedBlock');
    hover=moved&&hover>=moved.from&&hover<moved.to?moved.at+hover-moved.from:tr.mapping.map(hover);
    for(const item of bookmarks.values())item.bookmark=item.bookmark.map(tr.mapping);
   }
   return env.busy()?old.map(tr.mapping,tr.doc):(tr.docChanged||tr.getMeta(key)?decorations(tr.doc===view?.state.doc?view.state:{doc:tr.doc}):old);
  }},
  props:{attributes:()=>blockSelection?{class:'editor-block-selection'}:{},
   decorations(state){
    let base=key.getState(state);const {$from,empty}=state.selection;
    if(dragPreview){const b=targetBlock(dragPreview);if(b)base=base.add(state.doc,[Decoration.node(b.pos,b.pos+b.node.nodeSize,{class:'editor-drag-source'})]);}
    if(blockSelection&&!empty){
     const items=[];
     state.doc.nodesBetween(state.selection.from,state.selection.to,(node,pos)=>{
      items.push(Decoration.node(pos,pos+node.nodeSize,{class:'editor-selected-block'}));return false;
     });
     return base.add(state.doc,items);
    }
    // Decorate only the current empty paragraph; no text or document mutation.
    if(!editable()||!empty||!slashParagraph($from)||$from.parent.content.size)return base;
    const pos=$from.before();
    return base.add(state.doc,[Decoration.node(pos,pos+$from.parent.nodeSize,
     {class:'editor-empty-line','data-placeholder':'输入"/"进入选择'})]);
   },
   handleKeyDown(v,event){
    if(env.busy())return false;const state=slash();
    if(state&&(state.items.length||event.key==='Escape')&&['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key)){
     if(event.key==='Escape'){run('dismissSlash');lastSlash='';env.bridge()?.dismissSlash();return true;}
     if(event.key==='Enter')return applySlash();
     slashIndex=(slashIndex+(event.key==='ArrowDown'?1:-1)+Math.max(1,state.items.length))%Math.max(1,state.items.length);schedule();return true;
    }
    if(editable()&&event.altKey&&event.shiftKey&&['ArrowUp','ArrowDown'].includes(event.key))return moveBlock({pos:topBlock(v.state.selection.from)?.pos,direction:event.key==='ArrowUp'?'up':'down',selection:true});
    return false;
   },
   handleDOMEvents:{
    focus(){schedule();return false;},blur(){newParagraphPos=null;schedule();return false;},
    mousemove(v,event){
     if(event.buttons||!editable())return hideBlockHandle();
     const hit=v.posAtCoords({left:event.clientX,top:event.clientY});
     const b=hit?topBlock(hit.pos):null;
     if(!b||b.node.type.name==='raw_source')return hideBlockHandle();
     if(!blockHandleVisible||b.pos!==hover){hover=b.pos;blockHandleVisible=true;schedule();}
     return false;
    }
   }
  },
  view(v){view=v;const observer=new ResizeObserver(schedule);observer.observe(v.dom);schedule();return {update(){if(dragSource?.isConnected)dragSource.classList.add('editor-drag-source');env.refreshToc?.();schedule();},destroy(){clearDragGhost();observer.disconnect();clearTimeout(uiTimer);uiTimer=null;}};}
 });
 return {plugin,run,refresh,state:()=>lastUI?JSON.parse(lastUI):{},ui:schedule,uiNow:ui,uploader,importUrls,importResult,exportReady,hasPending:()=>pending>0,presenting:()=>presenting,
  reset(){if(presenting){presentCleanup();presentSaved=null;}clearDragGhost();clearTimeout(uiTimer);uiTimer=null;collapsed.clear();hover=0;blockHandleVisible=false;blockSelection=false;newParagraphPos=null;dragPreview=null;contextRequest=null;suppressedSlash=null;slashIndex=0;query='';lastUI='';searchIndex=-1;lastSlash='';for(const item of imports.values())item.resolve({ok:false});imports.clear();bookmarks.clear();pending=0;},
  selectedCode:()=>topBlock(view.state.selection.from),
 };
}
