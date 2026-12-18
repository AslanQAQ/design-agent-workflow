export async function invokeAndWait(page,widget,target){
 // Observe a real main-frame navigation before firing the business event. A URL
 // predicate alone is already true for a self-link and can read the blank reload.
 const navigation=page.waitForEvent('framenavigated',{predicate:frame=>frame===page.mainFrame(),timeout:10000});
 const raised=page.evaluate(({id,label})=>{
  const el=document.getElementById(id);if(el?.dataset.label!==label)throw Error('Widget identity changed');
  window.$axure.internal($ax=>{const obj=$ax.getObjectFromElementId(id);if(!obj?.interactionMap?.onClick)throw Error('Missing original event');$ax.event.raiseSyntheticEvent(id,'onClick',true);});
  return {id,label};
 },widget);
 const [invoked]=await Promise.all([raised,navigation]);
 await page.waitForLoadState('networkidle');
 await page.waitForFunction(({file,title})=>decodeURIComponent(location.pathname)==='/'+file&&document.title===title&&typeof window.$axure?.internal==='function',
  {file:target.expectedHtml,title:target.page},{timeout:10000});
 return invoked;
}
