/* Preview Studio: put files in Premiere in ONE Claude Apply job (place_more.py). JSX_LIB is prepended; __SPEC__ is the spec.
   For each item, in order: remove clips of the same file inside its time, then place it on the lowest free track that is
   above minTrack and above every item this job already placed at that time (so list items bottom → top). */
(function(){
var S=[], step='start', SP=__SPEC__;
function getProp(c,comp,prop){for(var i=0;i<c.components.numItems;i++){var o=c.components[i];if(String(o.displayName)===comp){for(var j=0;j<o.properties.numItems;j++){if(String(o.properties[j].displayName)===prop)return o.properties[j];}}}return null;}
function lastComp(c){return c.components[c.components.numItems-1];}
function findClipAt(tr,s){for(var c=0;c<tr.clips.numItems;c++){if(Math.abs(tr.clips[c].start.seconds-s)<0.02)return tr.clips[c];}return null;}
function overlaps(tr,a,b){for(var c=0;c<tr.clips.numItems;c++){var x=tr.clips[c];if(x.start.seconds<b-0.005&&x.end.seconds>a+0.005)return true;}return false;}
function getItem(path,bin){var f=new File(path);if(!f.exists)throw new Error('missing '+path);var it=findByPath(app.project.rootItem,f.fsName);if(it){try{it.refreshMedia();}catch(e){}}else{app.project.importFiles([f.fsName],true,bin,false);it=findByPath(app.project.rootItem,f.fsName);}if(!it)throw new Error('import failed '+path);return it;}
function setP(prop,k0,v,keys,idx,two){if(!prop)return 'none';
  if(keys&&keys.length>1){prop.setTimeVarying(true);for(var q=0;q<keys.length;q++){var kt=k0+keys[q][0];prop.addKey(kt);prop.setValueAtKey(kt,two?[keys[q][idx],keys[q][idx+1]]:keys[q][idx],q===keys.length-1);try{prop.setInterpolationTypeAtKey(kt,0,false);}catch(e){}}return keys.length+' keys';}
  prop.setTimeVarying(false);prop.setValue(v,1);return 'set';}
try{
 step='find seq';
 var seq=findSeq(SP.seq);if(!seq)throw new Error('no sequence '+SP.seq);
 TB=Number(seq.timebase);
 app.project.openSequence(seq.sequenceID);app.enableQE();var qs=qe.project.getActiveSequence();
 var bin=findBin(app.project.rootItem,SP.bin||'AI render');if(!bin)bin=app.project.rootItem.createBin(SP.bin||'AI render');
 var sbin=findBin(app.project.rootItem,'Stock');if(!sbin)sbin=app.project.rootItem.createBin('Stock');
 function addTrack(){var n0=seq.videoTracks.numTracks;try{qs.addTracks(1,n0,0);}catch(e){}
  if(seq.videoTracks.numTracks<=n0){try{qs.addTracks(1,n0,0,1,seq.audioTracks.numTracks,0,0,0);}catch(e2){}}
  if(seq.videoTracks.numTracks<=n0)throw new Error('could not add a video track');}
 function qeItem(t,a){var qt=qs.getVideoTrackAt(t);for(var i=0;i<qt.numItems;i++){var x=qt.getItemAt(i);if(x&&String(x.type)==='Clip'){var s=-1;try{s=Number(x.start.secs);}catch(e){}if(Math.abs(s-a)<0.02)return x;}}return null;}
 function addFx(t,a,fx){var x=qeItem(t,a);if(!x)throw new Error('qe item not found V'+(t+1)+' at '+a);var ef=qe.project.getVideoEffectByName(fx);if(!ef)throw new Error('no effect '+fx);x.addVideoEffect(ef);return lastComp(findClipAt(seq.videoTracks[t],a));}
 var placed=[];
 for(var n=0;n<SP.items.length;n++){var K=SP.items[n];step='item '+(n+1)+' '+K.file;
  var a=+K.a,b=+K.b,src=(K['in']===undefined?0:+K['in']);
  var isStill=/\.(png|jpe?g|tif+|psd)$/i.test(K.file);
  var it=getItem(K.file,/[\\\/]downloads[\\\/]/i.test(K.file)?sbin:bin);
  if(K.videoOnly!==false&&!isStill&&!/[\\\/]ai render[\\\/]/i.test(K.file)){var sub=findByName(app.project.rootItem,'Video only · '+it.name);
   if(!sub){var t0=new Time();t0.seconds=0;var t1=new Time();t1.seconds=3600;try{sub=it.createSubClip('Video only · '+it.name,t0,t1,0,1,0);}catch(e){sub=null;}}if(sub)it=sub;}
  var want=norm(new File(K.file).fsName),rm=0;
  for(var t=1;t<seq.videoTracks.numTracks;t++){var cc=seq.videoTracks[t].clips;for(var m=cc.numItems-1;m>=0;m--){var x=cc[m];var mp='';try{mp=norm(x.projectItem.getMediaPath());}catch(e){}
   if(mp===want&&x.start.seconds>=(K.clearA!==undefined?+K.clearA:a)-0.01&&x.end.seconds<=(K.clearB!==undefined?+K.clearB:b)+0.01){x.remove(false,false);rm++;}}}
  var lo=Math.max(1,(K.minTrack||2)-1);for(var p=0;p<placed.length;p++){if(placed[p][1]<b-0.005&&placed[p][2]>a+0.005&&placed[p][0]+1>lo)lo=placed[p][0]+1;}
  var t=lo;if(K.samePrev&&placed.length&&!overlaps(seq.videoTracks[placed[placed.length-1][0]],a,b))t=placed[placed.length-1][0];
  else{while(true){while(t>=seq.videoTracks.numTracks)addTrack();if(!overlaps(seq.videoTracks[t],a,b))break;t++;}}
  var tr=seq.videoTracks[t];
  /* the piece goes in at its own length: a still is 5 s by default and wiped what was already on the track after it (24 Dec 2026) */
  var pad=overlaps(tr,b,b+0.2)?0:0.2,oi=0,oo=0;
  if(!isStill){it.setInPoint(src,4);it.setOutPoint(src+(b-a)+pad,4);}else{oi=it.getInPoint().seconds;oo=it.getOutPoint().seconds;it.setInPoint(0,4);it.setOutPoint(Math.max(0.05,b-a),4);}
  tr.overwriteClip(it,tfr(a));if(!isStill){try{it.clearInPoint();it.clearOutPoint();}catch(e){}}else{it.setInPoint(oi,4);it.setOutPoint(oo,4);}
  var c=findClipAt(tr,a);if(!c)throw new Error('not placed');
  if(!isStill&&Math.abs(c.inPoint.seconds-src)>0.02){c.inPoint=tm(src);c=findClipAt(tr,a);}
  c=fixEnd(tr,a,b);if(offBy(c.end,b)!==0)throw new Error('does not end on its frame: '+b);
  placed.push([t,a,b]);
  var k0=c.inPoint.seconds,r='V'+(t+1)+' '+a.toFixed(3)+'-'+b.toFixed(3)+' in '+c.inPoint.seconds.toFixed(3)+(rm?' (replaced '+rm+')':'')+' '+c.name;
  if(K.scale!==undefined||K.keys)r+=' scale '+setP(getProp(c,'Motion','Scale'),k0,+K.scale,K.keys,1,false);
  if(K.pos||K.keys)r+=' pos '+setP(getProp(c,'Motion','Position'),k0,K.pos,K.keys,2,true);
  if(K.crop){var nm=['Crop Left','Crop Top','Crop Right','Crop Bottom'];for(var z=0;z<4;z++){var pp=getProp(c,'Motion',nm[z]);if(pp)pp.setValue(+K.crop[z],1);}r+=' crop '+K.crop.join('/');}
  if(K.opacity!==undefined||(K.keys&&K.keys[0].length>4))r+=' opacity '+setP(getProp(c,'Opacity','Opacity'),k0,+K.opacity,K.keys&&K.keys[0].length>4?K.keys:null,4,false);
  if(K.blend){var bm=getProp(c,'Opacity','Blend Mode');var BM={screen:22,add:14,'linear dodge':14,lighten:11,normal:0};if(bm&&BM[K.blend]!==undefined){bm.setValue(BM[K.blend],1);r+=' blend '+K.blend;}}
  if(K.effects){for(var e=0;e<K.effects.length;e++){var E=K.effects[e],nmE=typeof E==='string'?E:E.name;var comp=addFx(t,a,nmE);r+=' +'+nmE;
   if(E.set){for(var pn in E.set){for(var j=0;j<comp.properties.numItems;j++){if(String(comp.properties[j].displayName)===pn){comp.properties[j].setValue(E.set[pn],1);r+=' '+pn+'='+E.set[pn];}}}}}}
  S.push(r);
 }
 step='edge check';var sn=snapEnds(seq);if(sn[0].length)S.push('snapped to the frame: '+sn[0].length);for(var i=0;i<sn[1].length;i++)S.push('EDGE clip is off the frame grid: '+sn[1][i]);
 step='audio check';
 var aud=0;for(var k=0;k<seq.audioTracks.numTracks;k++){var ca=seq.audioTracks[k].clips;for(var m=ca.numItems-1;m>=0;m--){var x=ca[m];var mp='';try{mp=norm(x.projectItem.getMediaPath());}catch(e){}if(mp.indexOf('/downloads/')>=0||mp.indexOf('/ai render/')>=0){for(var n2=0;n2<SP.items.length;n2++){if(norm(new File(SP.items[n2].file).fsName)===mp&&x.start.seconds>=+SP.items[n2].a-0.01&&x.end.seconds<=+SP.items[n2].b+0.01){x.remove(false,false);aud++;break;}}}}}
 if(aud)S.push('WARN removed '+aud+' audio clips of placed files');
 S.push('OK');
}catch(e){S.push('ERROR at '+step+': '+String(e)+' line '+e.line);}
out(S);return {type:'ping'};})()
