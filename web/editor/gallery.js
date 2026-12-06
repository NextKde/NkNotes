import {Plugin, PluginKey} from '@milkdown/kit/prose/state';
import {Decoration, DecorationSet} from '@milkdown/kit/prose/view';
// Consecutive images collapse into a stack or play as a slideshow. Both are
// view-only: the Markdown document keeps one image per paragraph, and the mode
// lives in native preferences keyed by the group's first image source.
const key=new PluginKey('nextnotesGallery');
const STACK_VISIBLE=3;
// How far each back layer pokes out below the one in front of it.
const STACK_PEEK=14;
// How much narrower each back layer is, per side, in percent of the deck.
const STACK_INSET=4;

export function galleryPlugin(env){
 let view,modes={},local=null,playing=null,timer=0,stage=null;
 const editable=()=>env.canEdit()&&!env.busy();
 const modeOf=id=>local?.[id]??modes[id]??'';
 // A group is a run of adjacent paragraphs that hold nothing but images.
 // Any text, or any other block, ends the run.
 function groups(doc){
  const runs=[];let current=null;
  // Source mode and early load pass documents that are not block containers.
  if(!doc||typeof doc.forEach!=='function')return runs;
  doc.forEach((node,pos)=>{
   const images=[];
   // Text nodes and atom nodes have no forEach; only block containers do.
   if(node.type.name==='paragraph'&&typeof node.forEach==='function')node.forEach(child=>{if(child.type.name==='image')images.push(child.attrs.src);});
   if(images.length&&images.length===node.childCount){
    if(current)current.images.push(...images),current.end=pos+node.nodeSize;
    else current={images,start:pos,end:pos+node.nodeSize};
   }else if(current){runs.push(current);current=null;}
  });
  if(current)runs.push(current);
  // One image alone has nothing to fold, so it never forms a group.
  return runs.filter(run=>run.images.length>1).map(run=>({...run,id:run.images[0]}));
 }
 function resolve(src){
  try{const url=new URL(src,env.documentBase());return url.protocol==='file:'?'nkasset:'+url.pathname:url.href;}catch{return '';}
 }
 // Widget elements are reused across rebuilds. ProseMirror re-renders the
 // decoration set on every document change, and creating fresh elements each
 // time replayed the entrance animation and dropped the slideshow's live
 // nodes; handing back the same element keeps typing flicker-free.
 const domCache=new Map();
 function setMode(id,mode){
  if(!id)return;
  const next={...modeOf(id)?{[id]:modeOf(id)}:{},[id]:mode};
  local=next;modes=next;
  env.bridge()?.setImageGroup(id,mode);
  stopPlaying();
  if(view)view.dispatch(view.state.tr.setMeta(key,'refresh'));
 }
 function stopPlaying(){if(timer){clearInterval(timer);timer=0;}playing=null;}
 // The slideshow elements that are really on screen. A rebuild does not always
 // replace the widget: ProseMirror keeps the existing DOM when a decoration with
 // the same key lands on the same position, so the elements slideshow() just
 // built are thrown away and only the old ones stay visible. Holding on to what
 // this module last built is what made the arrows go dead after a refresh.
 function bindStage(group){
  if(stage&&stage.id===group.id&&stage.root.isConnected)return stage;
  const root=[...(view?.dom.querySelectorAll('.gallery-slides')||[])].find(el=>el.dataset.group===group.id);
  if(!root)return null;
  stage={id:group.id,root,img:root.querySelector('.gallery-slide'),counter:root.querySelector('.gallery-counter'),dots:[...root.querySelectorAll('.gallery-dot')]};
  return stage;
 }
 function paint(group,at){
  const live=bindStage(group);
  if(!live)return;
  live.img.src=resolve(group.images[at]);
  live.counter.textContent=(at+1)+' / '+group.images.length;
  live.dots.forEach((dot,i)=>dot.setAttribute('aria-current',i===at?'true':'false'));
 }
 // Show one slide of a group. The index is kept in `playing`, which survives a
 // decoration rebuild, so paging keeps its place when the view refreshes.
 function go(group,index){
  const total=group.images.length;const at=((index%total)+total)%total;
  playing={id:group.id,index:at};
  paint(group,at);
  return at;
 }
 // Paging must read the current index before anything resets it: stopPlaying()
 // clears `playing`, so reading it afterwards always restarted from the first
 // image and made "next" look stuck while "previous" jumped to the last one.
 function step(group,delta){
  const from=playing?.id===group.id?playing.index:0;
  stopPlaying();go(group,from+delta);
 }
 function button(text,className,onClick){
  const el=document.createElement('button');
  el.type='button';el.className=className;el.textContent=text;
  el.addEventListener('mousedown',event=>event.preventDefault());
  el.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();onClick();});
  return el;
 }
 // Full-size preview for a group. Paging inside the overlay drives the same
 // slideshow, so closing it leaves the deck on the picture that was viewed.
 function openZoom(group,index,source){
  const list=group.images.map(resolve);
  env.lightbox?.()?.open(list,index,{source,onNavigate:at=>{stopPlaying();go(group,at);}});
 }
 // The bar above an expanded group. It stays visible so the fold and slideshow
  // entries are discoverable without hovering.
 function toolbar(group){
  const cacheKey='bar:'+group.id+':'+group.images.length;
  const cachedElement=domCache.get(cacheKey);
  if(cachedElement)return Decoration.widget(group.start,cachedElement,{side:-1,key:'gallery-bar-'+group.id,ignoreSelection:true});
  const bar=document.createElement('div');
  bar.className='gallery-bar';bar.setAttribute('role','toolbar');
  // Inline layout: a stylesheet override must not be able to hide the entries.
  bar.style.cssText='display:flex;align-items:center;gap:4px;margin:3px 0 2px;';
  const count=document.createElement('span');
  count.className='gallery-count';count.textContent=group.images.length+' 张图片';
  bar.append(count);
  bar.append(button('折叠','gallery-chip',()=>setMode(group.id,'stack')));
  bar.append(button('幻灯片','gallery-chip',()=>setMode(group.id,'slideshow')));
  domCache.set(cacheKey,bar);
  return Decoration.widget(group.start,bar,{side:-1,key:'gallery-bar-'+group.id,ignoreSelection:true});
 }
 function stack(group){
  const cacheKey='stack:'+group.id+':'+group.images.length;
  const cachedElement=domCache.get(cacheKey);
  if(cachedElement)return Decoration.widget(group.start,cachedElement,{side:-1,key:'gallery-stack-'+group.id,ignoreSelection:true});
  const wrap=document.createElement('div');
  wrap.className='gallery-stack gallery-enter';
  // The entrance animation belongs to the first appearance. ProseMirror may
  // re-insert a widget when text above it moves; replaying the animation there
  // made the deck look like it was shaking on every keystroke.
  setTimeout(()=>wrap.classList.remove('gallery-enter'),260);
  // Inline layout, because the back layers are absolutely positioned: if this
  // box stops being their containing block they escape and cover the text below.
  wrap.style.cssText='position:relative;display:block;width:100%;max-width:560px;margin:6px 0 8px;';
  // The front image stays in flow and sets the deck height. Back layers are
  // stretched to that same height, so a wider (shorter) picture can no longer
  // hide behind the front one and a taller one can no longer overflow it.
  const deck=document.createElement('div');
  deck.style.cssText='position:relative;';
  const peek=(STACK_VISIBLE-1)*STACK_PEEK;
  // Only the first few images show; later ones hide behind them.
  group.images.slice(0,STACK_VISIBLE).forEach((src,index)=>{
   const img=document.createElement('img');
   img.className='gallery-layer';img.dataset.depth=String(index);
   img.src=resolve(src);img.alt='';img.draggable=false;
   if(!index){
    img.style.cssText='display:block;position:relative;width:100%;border-radius:12px;z-index:'+STACK_VISIBLE+';';
   }else{
    // Fill the front image's box, cropped to it, and drop by one peek so the
    // bottom strip and the narrower edges stay visible as stacked cards.
    img.style.cssText='display:block;position:absolute;left:'+(index*STACK_INSET)+'%;'+
     'width:calc(100% - '+(index*2*STACK_INSET)+'%);top:'+(index*STACK_PEEK)+'px;'+
     'height:calc(100% - '+peek+'px);object-fit:cover;object-position:top center;'+
     'border-radius:12px;z-index:'+(STACK_VISIBLE-index)+';pointer-events:none;';
   }
   deck.append(img);
  });
  // Reserve the strip the back layers peek into, so the button sits below them.
  const gap=document.createElement('div');
  gap.style.cssText='height:'+peek+'px;';
  deck.append(gap);
  wrap.append(deck);
  const more=button('展开 '+group.images.length+' 张图片','gallery-expand',()=>setMode(group.id,''));
  more.style.cssText='display:block;margin:4px auto 0;width:max-content;max-width:100%;';
  wrap.append(more);
  // The deck is a view, so a click on it must not move the text cursor.
  wrap.addEventListener('mousedown',event=>event.preventDefault());
  // A click on the deck opens the full-size preview at the layer that was hit.
  wrap.addEventListener('click',event=>{
   const layer=event.target.closest('.gallery-layer');if(!layer)return;
   event.preventDefault();event.stopPropagation();
   openZoom(group,Number(layer.dataset.depth)||0,layer);
  });
  domCache.set(cacheKey,wrap);
  return Decoration.widget(group.start,wrap,{side:-1,key:'gallery-stack-'+group.id,ignoreSelection:true});
 }
 function slideshow(group){
  const cacheKey='slides:'+group.id+':'+group.images.length;
  const cachedElement=domCache.get(cacheKey);
  if(cachedElement)return Decoration.widget(group.start,cachedElement,{side:-1,key:'gallery-slides-'+group.id,ignoreSelection:true});
  const wrap=document.createElement('div');
  wrap.className='gallery-slides gallery-enter';wrap.setAttribute('role','group');
  setTimeout(()=>wrap.classList.remove('gallery-enter'),260);
  const frame=document.createElement('div');frame.className='gallery-stage';
  const img=document.createElement('img');img.className='gallery-slide';img.alt='';img.draggable=false;
  frame.append(img);
  const counter=document.createElement('span');counter.className='gallery-counter';
  const dots=group.images.map((_,i)=>{const dot=button('','gallery-dot',()=>{stopPlaying();go(group,i);});dot.setAttribute('aria-label','第 '+(i+1)+' 张');return dot;});
  const controls=document.createElement('div');controls.className='gallery-controls';
  // The counter shares the control row, so the picture keeps the full height.
  controls.append(counter);
  controls.append(button('‹','gallery-arrow',()=>step(group,-1)));
  const dotRow=document.createElement('div');dotRow.className='gallery-dots';dots.forEach(dot=>dotRow.append(dot));
  controls.append(dotRow);
  controls.append(button('›','gallery-arrow',()=>step(group,1)));
  const auto=button('自动播放','gallery-chip',()=>{
   if(timer){stopPlaying();auto.setAttribute('aria-pressed','false');return;}
   auto.setAttribute('aria-pressed','true');
   timer=setInterval(()=>go(group,(playing?.id===group.id?playing.index:0)+1),3000);
  });
  auto.setAttribute('aria-pressed','false');
  controls.append(auto);
  controls.append(button('展开','gallery-chip',()=>setMode(group.id,'')));
  wrap.append(frame,controls);
  wrap.dataset.group=group.id;
  // A slideshow is read-only; it must not start editing the document.
  wrap.addEventListener('mousedown',event=>event.preventDefault());
  img.addEventListener('click',event=>{
   event.preventDefault();event.stopPropagation();
   openZoom(group,playing?.id===group.id?playing.index:0,img);
  });
  // Paint the first slide on these new elements. go() looks for the widget that
  // is on screen, and this one is not in the document yet. Only take over
  // `playing` when no other group owns it, so rebuilding one deck does not
  // steal the index another deck is paging from.
  const total=group.images.length;const at=(((playing?.id===group.id?playing.index:0)%total)+total)%total;
  if(!playing||playing.id===group.id)playing={id:group.id,index:at};
  img.src=resolve(group.images[at]);counter.textContent=(at+1)+' / '+total;
  dots.forEach((dot,i)=>dot.setAttribute('aria-current',i===at?'true':'false'));
  domCache.set(cacheKey,wrap);
  return Decoration.widget(group.start,wrap,{side:-1,key:'gallery-slides-'+group.id,ignoreSelection:true});
 }
 function decorations(state){
  const items=[];
  const alive=new Set();
  // `stage` is deliberately not cleared here: a rebuild with an unchanged key
  // and position keeps the old widget DOM, and bindStage() drops a stage whose
  // element has really left the document.
  for(const group of groups(state.doc)){
   const mode=modeOf(group.id);
   for(const kind of ['bar','stack','slides'])alive.add(kind+':'+group.id+':'+group.images.length);
   // Hidden originals keep their positions, so nothing in the document moves.
   for(let pos=group.start;pos<group.end;){
    const node=state.doc.nodeAt(pos);if(!node)break;
    items.push(Decoration.node(pos,pos+node.nodeSize,{class:'gallery-source'+(mode?' gallery-hidden':'')}));
    pos+=node.nodeSize;
   }
   if(mode==='stack')items.push(stack(group));
   else if(mode==='slideshow')items.push(slideshow(group));
   // Switching the view is not an edit, so the entry stays available even when
   // the note is read-only.
   else items.push(toolbar(group));
  }
  // Elements for groups that no longer exist would otherwise be kept forever.
  for(const cacheKey of [...domCache.keys()])if(!alive.has(cacheKey))domCache.delete(cacheKey);
  return DecorationSet.create(state.doc,items);
 }
 const plugin=new Plugin({key,
  state:{init:()=>DecorationSet.empty,apply(tr,old){
   // apply receives a transaction, so read the document from it directly.
   // Rebuilding is cheap: the elements themselves come from domCache.
   if(tr.docChanged||tr.getMeta(key))return decorations({doc:tr.doc});
   return old.map(tr.mapping,tr.doc);
  }},
  // load() replaces the state directly, so compute from the live document
  // instead of the cached set; otherwise a freshly loaded note shows nothing.
  props:{decorations:state=>{
   if(!state.doc)return DecorationSet.empty;
   const cached=key.getState(state);
   // An empty cached set means the state was replaced without a transaction
   // (load()), so rebuild from the live document instead of showing nothing.
   if(cached&&cached.find&&cached.find().length)return cached;
   return decorations(state);
  }},
  view(v){
   view=v;
   return {
    update(){if(!editable())stopPlaying();},
    destroy(){stopPlaying();view=null;}
   };
  }
 });
 return {plugin,setModes(value){modes=value||{};local=null;
  // The host echoes the saved mode back after every change; that refresh must
  // not stop a deck that is still in slideshow mode.
  if(playing&&modeOf(playing.id)!=='slideshow')stopPlaying();
  if(view)view.dispatch(view.state.tr.setMeta(key,'refresh'));},
  reset(){modes={};local=null;stopPlaying();}};
}
