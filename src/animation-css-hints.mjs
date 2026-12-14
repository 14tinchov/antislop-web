// Summaries only: no selectors, actual keyframe values, stylesheet URLs or source text.
export function sampleCSSHints(){
 const keys=new Set(),properties=new Set();
 const counts={stylesheets:document.styleSheets.length,readable:0,unreadable:0,keyframes:0,scrollDrivenDeclarations:0,maskOrClip:0,transforms:0,transitions:0,startingStyles:0,limitReached:false};
 let visited=0;
 const inspect=(style,toKeyframes=false)=>{
   if(!style)return;
   const names=[...style].map(name=>name.startsWith('--')?'custom-property':name);
   for(const name of names){
     if(/^(?:animation|scroll-timeline|view-timeline|timeline-scope|transform|rotate|translate|scale|perspective|mask|clip-path|stroke-dash|transition|opacity|filter|background-position)/.test(name))properties.add(name);
     if(toKeyframes)keys.add(name);
   }
   if(names.some(name=>/^(?:animation-timeline|scroll-timeline|view-timeline|timeline-scope)/.test(name)))counts.scrollDrivenDeclarations++;
   if(names.some(name=>/^(?:mask|clip-path)/.test(name)))counts.maskOrClip++;
   if(names.some(name=>/^(?:transform|rotate|translate|scale|perspective)/.test(name)))counts.transforms++;
   if(names.some(name=>/^transition/.test(name)))counts.transitions++;
 };
 const walk=(rules,inKeyframes=false)=>{
   for(const rule of rules??[]){
     if(++visited>30000){counts.limitReached=true;return;}
     const type=rule.constructor?.name;
     const keyframe=type==='CSSKeyframesRule';
     if(keyframe)counts.keyframes++;
     if(type==='CSSStartingStyleRule')counts.startingStyles++;
     inspect(rule.style,inKeyframes||type==='CSSKeyframeRule');
     if(rule.cssRules)walk(rule.cssRules,inKeyframes||keyframe);
     if(counts.limitReached)return;
   }
 };
 for(const sheet of document.styleSheets){
   try{const rules=sheet.cssRules;counts.readable++;walk(rules);}
   catch{counts.unreadable++;}
   if(counts.limitReached)break;
 }
 return {...counts,rulesVisited:visited,keyframeProperties:[...keys].sort(),animationRelatedPropertyNames:[...properties].sort()};
}
