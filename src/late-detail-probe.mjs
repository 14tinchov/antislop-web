// Bounded local-only late control replay. Does not click, type into controls or navigate.
// Revisit positions AFTER the ordered traversal, so interaction probing never alters its samples.
const keys=['color','backgroundColor','opacity','transform','textDecorationLine','outlineColor','outlineWidth','borderTopColor','boxShadow'];
function findControls(panels = []){
  const state=window.__antislopOrderedScroll;
  if(!state?.root)return [];
  const rows=[];
  for(const el of document.querySelectorAll('button,a[href],[role="button"],[role="link"]')){
    if(rows.length>=20)break;
    if(panels.some(panel => panel.contains(el)))continue;
    if(el.closest('form,[inert],[aria-disabled="true"],[contenteditable]')||el.matches(':disabled'))continue;
    const b=el.getBoundingClientRect();
    if(b.width<24||b.height<20||b.left<1||b.top<1||b.right>innerWidth-1||b.bottom>innerHeight-1||
      !el.checkVisibility({opacityProperty:true,visibilityProperty:true}))continue;
    const point=[Math.round(b.left+b.width/2),Math.round(b.top+b.height/2)];
    if(!el.contains(document.elementFromPoint(...point)))continue;
    if(!state.ids.has(el))state.ids.set(el,++state.next);
    rows.push({id:state.ids.get(el),role:el.localName==='a'||el.getAttribute('role')==='link'?'link':'button',point});
  }
  return rows;
}
function sampleControl(payload){
  const state=window.__antislopOrderedScroll;
  const el=[...document.querySelectorAll('button,a[href],[role="button"],[role="link"]')].find(e=>state?.ids.get(e)===payload.id);
  if(!el||!el.isConnected)return null;
  const css=getComputedStyle(el),box=el.getBoundingClientRect();
  const styles=Object.fromEntries(payload.keys.map(k=>[k,String(css[k]??'').replace(/url\([^)]*\)/gi,'[resource]').slice(0,160)]));
  return {y:state.root.scrollTop,viewport:[innerWidth,innerHeight],box:[box.x,box.y,box.width,box.height],
    hovered:el.matches(':hover'),focused:el.matches(':focus'),focusVisible:el.matches(':focus-visible'),styles};
}
function actControl({id,action}){
  const state=window.__antislopOrderedScroll;
  const el=[...document.querySelectorAll('button,a[href],[role="button"],[role="link"]')].find(e=>state?.ids.get(e)===id);
  if(!el)return false;
  if(action==='focus')el.focus({preventScroll:true});else el.blur();
  return true;
}
const changed=(a,b)=>keys.filter(k=>a?.styles[k]!==b?.styles[k]);
const comparable=(a,b)=>a&&b&&Math.abs(a.y-b.y)<=3&&a.viewport.every((n,i)=>Math.abs(n-b.viewport[i])<=1);
async function settleAt(page,y){
  await page.evaluate(y=>window.__antislopOrderedScroll.root.scrollTo({top:y,behavior:'instant'}),y);
  let last=null,stable=0;
  for(let i=0;i<12;i++){
    const actual=await page.evaluate(()=>window.__antislopOrderedScroll.root.scrollTop);
    stable=last!==null&&Math.abs(actual-last)<=1?stable+1:0;last=actual;
    if(stable>=3)return Math.abs(actual-y)<=3;
    await page.waitForTimeout(90);
  }
  return false;
}
export async function probeLateControls(page,frames,profile,{maxControls=6,maxPositions=12,panels}={}){
  const originalUrl=page.url(),seen=new Set();
  const unique=new Map();
  for(const f of frames.filter(f=>f.y>=f.viewport[1]*.7&&f.phase!=='reverse').sort((a,b)=>b.y-a.y)){
    const key=Math.round(f.y/8);if(!unique.has(key))unique.set(key,f);
  }
  const positions=[...unique.values()];
  const eligible=positions.length<=maxPositions?positions:Array.from({length:maxPositions},(_,i)=>positions[Math.round(i*(positions.length-1)/Math.max(1,maxPositions-1))]);
  let attempted=0,positionAttempts=0;
  const check=()=>page.url()===originalUrl;
  for(const frame of eligible){
    if(attempted>=maxControls||!check())break;
    positionAttempts++;
    if(!await settleAt(page,frame.y))continue;
    if(!check())break;
    const candidates=await page.evaluate(findControls,panels);
    for(const control of candidates){
      if(attempted>=maxControls||!check())break;
      if(seen.has(control.id))continue;
      seen.add(control.id);attempted++;
      const records=frame.interactions??=[];
      for(const method of profile==='mobile'?['programmatic-focus-keyboard-modality']:['hover','programmatic-focus-keyboard-modality']){
        const sample=()=>page.evaluate(sampleControl,{id:control.id,keys});
        let before,after,restored,hold;
        try{
          // A neutral corner, never click or type text. Keyboard modality is not Tab navigation.
          await page.mouse.move(0,0);
          await page.evaluate(actControl,{id:control.id,action:'blur'});
          await page.waitForTimeout(200);
          before=await sample();await page.waitForTimeout(120);hold=await sample();
          if(!comparable(before,hold)||changed(before,hold).length||before.hovered||before.focused||Math.abs(before.y-frame.y)>3)throw Error('unstable or incomparable baseline');
          if(method==='hover')await page.mouse.move(...control.point);
          else {await page.keyboard.press('Shift');await page.evaluate(actControl,{id:control.id,action:'focus'});}
          await page.waitForTimeout(280);after=await sample();
          if(!check()||!comparable(before,after)||(method==='hover'?!after.hovered:!after.focused))throw Error('gesture not established or scroll changed');
          await page.mouse.move(0,0);await page.evaluate(actControl,{id:control.id,action:'blur'});await page.waitForTimeout(280);restored=await sample();
          if(!check()||!comparable(before,restored))throw Error('return not comparable');
          records.push({status:'sampled',method,role:control.role,atFrame:frame.id,scroll:before.y,changedStyles:changed(before,after),restored:changed(before,restored).length===0,
            before:{styles:before.styles,focusVisible:before.focusVisible},after:{styles:after.styles,focusVisible:after.focusVisible},return:{styles:restored.styles}});
        }catch(error){
          records.push({status:'unverified',method,role:control.role,atFrame:frame.id,reason:String(error.message).slice(0,120)});
          if(check())await page.evaluate(actControl,{id:control.id,action:'blur'}).catch(()=>{});
        }
      }
    }
  }
  return {attempted,controlLimit:maxControls,positionAttempts,positionLimit:maxPositions,scope:'local post-traversal replay; not continuous gesture coverage'};
}
