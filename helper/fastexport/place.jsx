/* Preview Studio fast export: place one part in Premiere. JSX_LIB (export_fast.py) is prepended; __PLAN__ is the plan JSON.
   Camera = an adjustment layer right above the A-roll with a Transform effect (Scale / Position keys from the Studio camera).
   Stock = the Approve Stock originals, video only, Motion Scale / Position / Opacity keys from the Studio, Blend Screen, Black & White.
   Tint = a colour PNG above its stock with the same box. Layers (Background, Graphics) = full part, split at the A-roll cuts. */
(function(){
var S=[], step='start', PL=__PLAN__;
var FPS=PL.fps, A0=PL.at, A1=PL.at+PL.dur;
function fr2s(f){return f/FPS;}
function getProp(c,comp,prop){for(var i=0;i<c.components.numItems;i++){var o=c.components[i];if(String(o.displayName)===comp){for(var j=0;j<o.properties.numItems;j++){if(String(o.properties[j].displayName)===prop)return o.properties[j];}}}return null;}
function lastComp(c){return c.components[c.components.numItems-1];}
function compProp(o,names){for(var n=0;n<names.length;n++){for(var j=0;j<o.properties.numItems;j++){if(String(o.properties[j].displayName)===names[n])return o.properties[j];}}return null;}
function findClipAt(tr,s){for(var c=0;c<tr.clips.numItems;c++){if(Math.abs(tr.clips[c].start.seconds-s)<0.02)return tr.clips[c];}return null;}
function overlaps(tr,a,b){for(var c=0;c<tr.clips.numItems;c++){var x=tr.clips[c];if(x.start.seconds<b-0.005&&x.end.seconds>a+0.005)return true;}return false;}
function getItem(path,bin){var f=new File(path);if(!f.exists)throw new Error('missing '+path);var it=findByPath(app.project.rootItem,f.fsName);if(it){try{it.refreshMedia();}catch(e){}}else{app.project.importFiles([f.fsName],true,bin,false);it=findByPath(app.project.rootItem,f.fsName);}if(!it)throw new Error('import failed '+path);return it;}
function keyAll(prop,k0,keys,idx,conv){
  if(!prop)return 0; prop.setTimeVarying(true);
  for(var q=0;q<keys.length;q++){var kt=k0+fr2s(keys[q][0]);prop.addKey(kt);prop.setValueAtKey(kt,conv(keys[q],idx),q===keys.length-1);try{prop.setInterpolationTypeAtKey(kt,0,false);}catch(e){}}
  return keys.length;}
function constOrKeys(prop,k0,keys,idx,conv){
  if(!prop)return 'none'; var same=true;for(var q=1;q<keys.length;q++){if(String(conv(keys[q],idx))!==String(conv(keys[0],idx)))same=false;}
  if(same||keys.length===1){prop.setTimeVarying(false);prop.setValue(conv(keys[0],idx),1);return 'const';}
  return keyAll(prop,k0,keys,idx,conv)+' keys';}
var NUM=function(k,i){return k[i];}, POS=function(k,i){return [k[i],k[i+1]];};
try{
 step='find seq';
 var seq=findSeq(PL.seq);if(!seq)throw new Error('no sequence '+PL.seq);
 TB=Number(seq.timebase);
 var st=seq.getSettings();S.push('SEQ '+st.videoFrameWidth+'x'+st.videoFrameHeight+' part '+A0+'-'+A1);
 if(st.videoFrameWidth!==PL.W||st.videoFrameHeight!==PL.H)throw new Error('sequence is '+st.videoFrameWidth+'x'+st.videoFrameHeight+', renders are '+PL.W+'x'+PL.H);
 app.project.openSequence(seq.sequenceID);app.enableQE();var qs=qe.project.getActiveSequence();

 step='remove old';
 var mine={};mine[norm(PL.adjName)]=1;for(var i=0;i<PL.old.length;i++)mine[norm(PL.old[i])]=1;for(i=0;i<PL.layers.length;i++)mine[norm(PL.layers[i].name)]=1;
 var tag=norm(PL.adjName.replace(/ - Camera$/,' - '));
 function ours(x){var n=norm(x.name);if(mine[n]||n.indexOf(tag)===0)return true;var mp='';try{mp=norm(x.projectItem.getMediaPath());}catch(e){}if(mp.indexOf('/downloads/')>=0)return true;for(var j=0;j<PL.layers.length;j++){if(mp===norm(PL.layers[j].file))return true;}for(j=0;j<PL.stock.length;j++){if(mp===norm(PL.stock[j].file))return true;}return false;}
 var removed=0;
 for(var t=1;t<seq.videoTracks.numTracks;t++){var cc=seq.videoTracks[t].clips;for(var m=cc.numItems-1;m>=0;m--){var x=cc[m];if(x.start.seconds>=A0-0.01&&x.end.seconds<=A1+0.01&&ours(x)){x.remove(false,false);removed++;}}}
 S.push('removed '+removed+' old clips');

 function addTrack(){var n0=seq.videoTracks.numTracks;try{qs.addTracks(1,n0,0);}catch(e){}
  if(seq.videoTracks.numTracks<=n0){try{qs.addTracks(1,n0,0,1,seq.audioTracks.numTracks,0,0,0);}catch(e2){}}
  if(seq.videoTracks.numTracks<=n0)throw new Error('could not add a video track');}
 var placed=[]; /* [track,a,b] of what this job placed */
 function pick(minT,a,b){var lo=minT;for(var p=0;p<placed.length;p++){if(placed[p][1]<b-0.005&&placed[p][2]>a+0.005&&placed[p][0]+1>lo)lo=placed[p][0]+1;}
  var t=lo;while(true){while(t>=seq.videoTracks.numTracks)addTrack();if(!overlaps(seq.videoTracks[t],a,b))return t;t++;}}
 function put(item,t,a,b,srcIn){var tr=seq.videoTracks[t];
  var pad=overlaps(tr,b,b+0.2)?0:0.2; /* longer than its place would wipe the start of the next clip on this track */
  if(srcIn!==null){item.setInPoint(srcIn,4);item.setOutPoint(srcIn+(b-a)+pad,4);}
  tr.overwriteClip(item,tfr(a));if(srcIn!==null){try{item.clearInPoint();item.clearOutPoint();}catch(e){}}
  var c=findClipAt(tr,a);if(!c)throw new Error('not placed '+item.name+' at '+a);
  if(srcIn!==null&&Math.abs(c.inPoint.seconds-srcIn)>0.02){c.inPoint=tm(srcIn);c=findClipAt(tr,a);}
  c=fixEnd(tr,a,b);
  placed.push([t,a,b,c.name]);return c;}
 function qeItem(t,a){var qt=qs.getVideoTrackAt(t);for(var i=0;i<qt.numItems;i++){var x=qt.getItemAt(i);if(x&&String(x.type)==='Clip'){var s=-1;try{s=Number(x.start.secs);}catch(e){}if(Math.abs(s-a)<0.02)return x;}}return null;}
 function addFx(t,a,fx){var x=qeItem(t,a);if(!x)throw new Error('qe item not found V'+(t+1)+' at '+a);var ef=qe.project.getVideoEffectByName(fx);if(!ef)throw new Error('no effect '+fx);x.addVideoEffect(ef);var cl=findClipAt(seq.videoTracks[t],a);for(var i=0;i<cl.components.numItems;i++){if(String(cl.components[i].displayName)===fx)return cl.components[i];}return lastComp(cl);} /* a second effect is not listed last: look for its name */
 var bin=findBin(app.project.rootItem,'AI render');if(!bin)bin=app.project.rootItem.createBin('AI render');
 var sbin=findBin(app.project.rootItem,'Stock');if(!sbin)sbin=app.project.rootItem.createBin('Stock');

 step='adjustment layer';
 var floor=1;
 if(!PL.idle){
  var adj=findByName(app.project.rootItem,PL.adjItem);
  if(!adj){ /* an adjustment layer in the bins (File > New > Adjustment Layer): no media path, named "Adjustment Layer…" */
   (function walk(it){for(var i=0;i<it.children.numItems&&!adj;i++){var c=it.children[i];if(c.type===ProjectItemType.BIN)walk(c);else if(/^adjustment layer/i.test(String(c.name))){var mp='x';try{mp=c.getMediaPath();}catch(e){mp='';}if(!mp)adj=c;}}})(app.project.rootItem);
  }
  if(!adj){ /* any adjustment layer already in a sequence of this project */
   for(var si=0;si<app.project.sequences.numSequences&&!adj;si++){var sq=app.project.sequences[si];for(var vt=0;vt<sq.videoTracks.numTracks&&!adj;vt++){var cl=sq.videoTracks[vt].clips;for(var ci=0;ci<cl.numItems;ci++){var isA=false;try{isA=cl[ci].isAdjustmentLayer();}catch(e){}if(isA){adj=cl[ci].projectItem;break;}}}}
  }
  if(!adj&&PL.adjTemplate){try{var before=app.project.rootItem.children.numItems;app.project.importFiles([PL.adjTemplate],true,bin,false);adj=findByName(app.project.rootItem,PL.adjItem);}catch(e){S.push('template import failed '+e);}}
  if(!adj){var qm=[];try{var r=qe.project.reflect.methods;for(var i=0;i<r.length;i++){if(/adjust/i.test(r[i].name))qm.push(r[i].name);}}catch(e){}
   for(var i=0;i<qm.length&&!adj;i++){try{qe.project[qm[i]](PL.W,PL.H,1,1);}catch(e){try{qe.project[qm[i]]();}catch(e2){}}
    for(var c=0;c<app.project.rootItem.children.numItems;c++){var it=app.project.rootItem.children[c];if(/adjustment/i.test(String(it.name))){var mp='x';try{mp=it.getMediaPath();}catch(e){mp='';}if(!mp){adj=it;break;}}}}
   if(!adj&&!PL.local)throw new Error('NEED_ADJ no adjustment layer in this project (QE methods: '+qm.join(',')+')');}
  if(!adj){S.push('NO_ADJ no zoom placed');}else{
  try{adj.setColorLabel(15);}catch(e){}
  var at=pick(1,A0,A1);
  var ac=put(adj,at,A0,A1,null);try{ac.name=PL.adjName;}catch(e){}
  ac=findClipAt(seq.videoTracks[at],A0);
  var tf=addFx(at,A0,'Transform');
  var k0=ac.inPoint.seconds;
  var sc=compProp(tf,['Scale','Scale Height']);var sw=compProp(tf,['Scale Width']);var us=compProp(tf,['Uniform Scale']);
  if(us){try{us.setValue(true,1);}catch(e){}}
  var po=compProp(tf,['Position']);
  var sh=compProp(tf,["Use Composition's Shutter Angle"]);if(sh){try{sh.setValue(false,1);}catch(e){}}
  S.push('ADJ V'+(at+1)+' scale '+constOrKeys(sc,k0,PL.keys,1,NUM)+' pos '+constOrKeys(po,k0,PL.keys,2,POS));
  try{S.push('ADJ check scale@0 '+(sc.isTimeVarying()?sc.getValueAtKey(sc.getKeys()[0]):sc.getValue())+' pos@0 '+(po.isTimeVarying()?po.getValueAtKey(po.getKeys()[0]):po.getValue()));}catch(e){}
  /* Ease In / Out: linear first, then mode 3 (measured 12 Dec: mode 5 stays linear from a script) */
  var EZ=[sc,po];for(var p=0;p<2;p++){if(EZ[p]&&EZ[p].isTimeVarying()){var KS=EZ[p].getKeys();for(var q=0;q<KS.length;q++)EZ[p].setInterpolationTypeAtKey(KS[q],0,false);for(q=0;q<KS.length;q++)EZ[p].setInterpolationTypeAtKey(KS[q],3,q===KS.length-1);}}
  floor=at+1;}
 }else S.push('camera does not move: no adjustment layer');

 step='background layers';
 var gfx=null;
 function putLayer(L,minT){var it=getItem(L.file,bin);var t=pick(minT,A0,A1);var cuts=[A0].concat(PL.cuts).concat([A1]);
  for(var p=0;p<cuts.length-1;p++){put(it,t,cuts[p],cuts[p+1],cuts[p]-A0);}
  S.push(L.name+' V'+(t+1)+' in '+(cuts.length-1)+' pieces');return t;}
 var extras=null;
 /* stock the Studio draws BEHIND the speaker goes right above the Background, with the free roto track above it */
 var behind=0,bf=-1;for(var i=0;i<PL.stock.length;i++){if(PL.stock[i].behind)behind=1;}
 for(var i=0;i<PL.layers.length;i++){var g=PL.layers[i].g;if(g==='gfx'){gfx=PL.layers[i];continue;}if(g==='extras'){extras=PL.layers[i];continue;}var lt=putLayer(PL.layers[i],floor);floor=lt+1;
   if(g==='plate'&&PL.roto&&PL.roto.length){bf=lt+1;floor=lt+2+behind;S.push('ROTO track V'+(lt+2+behind)+' left free');}}
 if(behind&&bf<0){bf=floor;floor=bf+1;if(PL.roto&&PL.roto.length){floor=bf+2;S.push('ROTO track V'+(bf+2)+' left free');}}

 step='stock';
 for(var i=0;i<PL.stock.length;i++){var K=PL.stock[i];
  var it=getItem(K.file,sbin);
  var sub=findByName(app.project.rootItem,'Video only · '+it.name);
  if(!sub){var t0=new Time();t0.seconds=0;var t1=new Time();t1.seconds=3600;try{sub=it.createSubClip('Video only · '+it.name,t0,t1,0,1,0);}catch(e){sub=null;}if(!sub)sub=it;}
  var t=pick(K.behind?bf:floor,K.a,K.b);var c=put(sub,t,K.a,K.b,K.in);
  var k0=c.inPoint.seconds;
  var r='stock '+K.k+' V'+(t+1)+' '+K.a.toFixed(3)+'-'+K.b.toFixed(3)+' in '+c.inPoint.seconds.toFixed(3);
  r+=' scale '+constOrKeys(getProp(c,'Motion','Scale'),k0,K.keys,1,NUM)+' pos '+constOrKeys(getProp(c,'Motion','Position'),k0,K.keys,2,POS);
  var op=getProp(c,'Opacity','Opacity');r+=' opacity '+constOrKeys(op,k0,K.keys,4,NUM);
  if(K.blend==='screen'){var bm=getProp(c,'Opacity','Blend Mode');if(bm){bm.setValue(22,1);r+=' screen';}}
  if(K.pin){ /* a turned box: Crop and Corner Pin run before Motion, so Motion's own crop stays at 0 */
   var cm=0;for(var z=0;z<K.cropk.length;z++)cm=Math.max(cm,K.cropk[z][1],K.cropk[z][2],K.cropk[z][3],K.cropk[z][4]);
   if(cm>0.1){var ce=qe.project.getVideoEffectByName('Crop');var cf=addFx(t,K.a,ce&&ce.name?'Crop':'Crop (Legacy)'); /* Premiere 27 renamed it */var n4=['Left','Top','Right','Bottom'];for(var z=0;z<4;z++){var cp=compProp(cf,[n4[z]]);if(cp)r+=(z?'/':' crop ')+constOrKeys(cp,k0,K.cropk,1+z,NUM);}}
   var pf=addFx(t,K.a,'Corner Pin');var pn=['Upper Left','Upper Right','Lower Left','Lower Right'];
   for(var z=0;z<4;z++){var pp=compProp(pf,[pn[z]]);if(!pp)throw new Error('Corner Pin has no '+pn[z]);r+=(z?'/':' corner pin ')+constOrKeys(pp,k0,K.pin,1+z*2,POS);}
   }
  else if(K.crop){var nm4=['Crop Left','Crop Top','Crop Right','Crop Bottom'];for(var z=0;z<4;z++){var pp=getProp(c,'Motion',nm4[z]);if(pp)pp.setValue(K.crop[z],1);}r+=' crop '+K.crop.join('/');}
  if(K.gray){addFx(t,K.a,'Black & White');r+=' B&W';}
  S.push(r);
  if(K.tint){var ti=getItem(K.tint.file,bin);var tt=pick(t+1,K.a,K.b);var tc=put(ti,tt,K.a,K.b,null);var tk0=tc.inPoint.seconds;
   S.push('  tint V'+(tt+1)+' scale '+constOrKeys(getProp(tc,'Motion','Scale'),tk0,K.tint.keys,1,NUM)+' pos '+constOrKeys(getProp(tc,'Motion','Position'),tk0,K.tint.keys,2,POS));}
 }

 step='stock extras';
 if(extras){var top0=floor;for(var p=0;p<placed.length;p++){if(placed[p][0]+1>top0)top0=placed[p][0]+1;}putLayer(extras,top0);}
 step='graphics';
 if(gfx){var top=floor;for(var p=0;p<placed.length;p++){if(placed[p][0]+1>top)top=placed[p][0]+1;}putLayer(gfx,top);}

 step='roto markers';
 var mk=seq.markers,tagR='ROTO - '+PL.part+' ';
 var old=[];for(var q=mk.getFirstMarker();q;q=mk.getNextMarker(q)){if(String(q.name).indexOf(tagR)===0)old.push(q);}
 for(var i=0;i<old.length;i++){try{mk.deleteMarker(old[i]);}catch(e){}}
 var R=PL.roto||[];for(var i=0;i<R.length;i++){var nm=mk.createMarker(R[i].a);nm.name=tagR+R[i].beat;nm.comments='Gupitin ang speaker (Object Mask / Roto) at ilagay sa bakanteng track sa ibabaw ng Background';try{nm.end=R[i].b;}catch(e){}try{nm.setColorByIndex(1);}catch(e){}S.push('MARKER '+nm.name+' '+R[i].a+'-'+R[i].b);}

 step='audio check';
 var aud=0;for(var k=0;k<seq.audioTracks.numTracks;k++){var ca=seq.audioTracks[k].clips;for(var m=ca.numItems-1;m>=0;m--){var x=ca[m];if(x.start.seconds>=A0-0.01&&x.end.seconds<=A1+0.01){var mp='';try{mp=norm(x.projectItem.getMediaPath());}catch(e){}if(mp.indexOf('/downloads/')>=0||mp.indexOf('/ai render/')>=0){x.remove(false,false);aud++;}}}}
 if(aud)S.push('WARN removed '+aud+' stock/render audio clips');

 step='edge check'; /* read back from Premiere: every clip ends exactly on its frame, and no picture ends or starts 1-3 frames beside an A-roll cut */
 var sn=snapEnds(seq);if(sn[0].length)S.push('snapped to the frame: '+sn[0].length);for(var i=0;i<sn[1].length;i++)S.push('EDGE clip is off the frame grid: '+sn[1][i]);
 var CF=[];for(var t=0;t<2&&t<seq.videoTracks.numTracks;t++){var cv=seq.videoTracks[t].clips;for(var m=0;m<cv.numItems;m++){CF.push(Math.round(Number(cv[m].start.ticks)/TB));CF.push(Math.round(Number(cv[m].end.ticks)/TB));}}
 for(var p=0;p<placed.length;p++){var q=placed[p],y=clipFrom(seq.videoTracks[q[0]],q[1]);if(!y||offBy(y.end,q[2])!==0)S.push('EDGE clip does not end on its cut: V'+(q[0]+1)+' '+q[1].toFixed(3)+'-'+q[2].toFixed(3)+' '+q[3]);}
 for(var i=0;i<PL.stock.length;i++){var K=PL.stock[i],E2=[Math.round(K.a*TPS/TB),Math.round(K.b*TPS/TB)];for(var z=0;z<2;z++){var on=0,near=0;for(var c=0;c<CF.length;c++){var df=E2[z]-CF[c];if(df===0)on=1;else if(Math.abs(df)<=3)near=df;}
   for(var c=0;c<PL.stock.length&&near;c++){if(c!==i&&Math.round((z?PL.stock[c].a:PL.stock[c].b)*TPS/TB)===E2[z])on=1;} /* picture straight into the next picture: the A-roll cut is hidden */
   if(near&&!on)S.push('EDGE picture '+K.k+' '+(z?'ends ':'starts ')+Math.abs(near)+' frame(s) '+(near>0?'after':'before')+' the cut in Premiere, at '+(z?K.b:K.a).toFixed(3));}}

 step='after';
 for(var t=1;t<seq.videoTracks.numTracks;t++){var cv=seq.videoTracks[t].clips;for(var m=0;m<cv.numItems;m++){var x=cv[m];if(x.start.seconds<A1-0.005&&x.end.seconds>A0+0.005){var mp='';try{mp=x.projectItem.getMediaPath();}catch(e){}S.push('AFTER V'+(t+1)+' '+x.start.seconds.toFixed(3)+'-'+x.end.seconds.toFixed(3)+' in '+x.inPoint.seconds.toFixed(3)+' '+x.name);}}}
 S.push('OK');
}catch(e){S.push('ERROR at '+step+': '+String(e)+' line '+e.line);}
out(S);return {type:'ping'};})()
