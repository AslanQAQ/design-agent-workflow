function encode(v) {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string') return '"' + v.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\r/g,'\\r').replace(/\n/g,'\\n').replace(/\t/g,'\\t') + '"';
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    var a=[],k;
    if(v instanceof Array){for(k=0;k<v.length;k++)a.push(encode(v[k]));return '['+a.join(',')+']';}
    for(k in v)if(v.hasOwnProperty(k))a.push(encode(k)+':'+encode(v[k]));return '{'+a.join(',')+'}';
}
function pathOf(d) {try{return d.fullName.fsName;}catch(e){return null;}}
function samePath(a,b){return a&&b&&File(a).fsName.toLowerCase()===File(b).fsName.toLowerCase();}
function identity(d){return {id:d.id,name:d.name,path:pathOf(d),saved:d.saved,widthPx:d.width.as('px'),heightPx:d.height.as('px'),resolution:d.resolution,mode:String(d.mode)};}
function pick(selector){
    for(var i=0;i<app.documents.length;i++){
        var d=app.documents[i];
        if((selector.id!==undefined&&d.id===selector.id)||(selector.path&&samePath(pathOf(d),selector.path)))return d;
    }
    throw Error('Target document is not open; specify exact path or this session token');
}
function describe(d){
    var rows=[],texts=0,groups=0,smart=0;
    function visit(ls,depth){for(var i=0;i<ls.length;i++){
        var l=ls[i],o={id:l.id,name:l.name,type:l.typename,visible:l.visible,opacity:l.opacity,depth:depth};
        if(l.typename==='LayerSet'){groups++;visit(l.layers,depth+1);}else{
            o.kind=String(l.kind);if(l.kind===LayerKind.TEXT){texts++;o.text=l.textItem.contents;o.font=l.textItem.font;o.sizePt=l.textItem.size.as('pt');}
            if(l.kind===LayerKind.SMARTOBJECT)smart++;
        }
        rows.push(o);
    }}
    visit(d.layers,0);return {id:d.id,name:d.name,path:pathOf(d),saved:d.saved,widthPx:d.width.as('px'),heightPx:d.height.as('px'),resolution:d.resolution,mode:String(d.mode),textLayers:texts,groups:groups,smartObjects:smart,layers:rows};
}
