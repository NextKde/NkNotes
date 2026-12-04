// A full-window preview for pictures. It only reads the DOM and never touches
// the document, so it works in read-only notes and in presentation mode too.
// The overlay lives on <body>, outside the editor, so it is never part of the
// note, an export or a print.
export function makeLightbox(){
 let root=null,items=[],at=0,source=null,openedAt=0,onNavigate=null;
 function close(){
  if(!root)return;
  root.remove();root=null;items=[];source=null;onNavigate=null;
  document.removeEventListener('keydown',onKey,true);
 }
 function show(next){
  if(!root||!items.length)return;
  at=((next%items.length)+items.length)%items.length;
  root.querySelector('.lightbox-image').src=items[at];
  root.querySelector('.lightbox-counter').textContent=items.length>1?(at+1)+' / '+items.length:'';
  const single=items.length<2;
  root.querySelector('.lightbox-arrow.prev').hidden=single;
  root.querySelector('.lightbox-arrow.next').hidden=single;
  onNavigate?.(at);
 }
 function onKey(event){
  if(!root)return;
  if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();return;}
  if(items.length<2)return;
  if(event.key==='ArrowLeft'){event.preventDefault();event.stopPropagation();show(at-1);}
  else if(event.key==='ArrowRight'){event.preventDefault();event.stopPropagation();show(at+1);}
 }
 function button(text,className,onClick){
  const el=document.createElement('button');
  el.type='button';el.className=className;el.textContent=text;
  el.addEventListener('mousedown',event=>event.preventDefault());
  el.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();onClick();});
  return el;
 }
 function open(list,index,options={}){
  const sources=(list||[]).filter(Boolean);
  if(!sources.length)return;
  close();
  items=sources;source=options.source||null;onNavigate=options.onNavigate||null;openedAt=Date.now();
  root=document.createElement('div');
  root.className='lightbox';root.setAttribute('role','dialog');root.setAttribute('aria-modal','true');
  root.setAttribute('aria-label','图片预览');
  const img=document.createElement('img');img.className='lightbox-image';img.alt='';img.draggable=false;
  const counter=document.createElement('div');counter.className='lightbox-counter';
  root.append(img,
   button('‹','lightbox-arrow prev',()=>show(at-1)),
   button('›','lightbox-arrow next',()=>show(at+1)),
   counter,
   button('×','lightbox-close',close));
  root.addEventListener('mousedown',event=>event.preventDefault());
  root.addEventListener('click',event=>{
   if(event.target.closest('.lightbox-arrow,.lightbox-close'))return;
   // The overlay covers the picture, so a double click no longer reaches the
   // image's own handler. Replay it, otherwise that shortcut silently dies.
   if(source&&event.detail>=2&&Date.now()-openedAt<500){
    const target=source;close();
    target.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true,view:window}));
    return;
   }
   close();
  });
  document.body.append(root);
  document.addEventListener('keydown',onKey,true);
  show(index||0);
 }
 return {open,close,isOpen:()=>!!root};
}
