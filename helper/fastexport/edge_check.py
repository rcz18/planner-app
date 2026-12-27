"""No picture runs over a cut, not even one frame: check (and snap) a Premiere sequence.

usage: python edge_check.py <project folder> "<sequence name>"
Snaps the end of render / stock clips that are a hair off the frame grid (under 0.1 frame), then lists every render / stock clip
that starts or ends 1-3 frames beside a cut. Nothing is saved. Exit code 0 = clean, 2 = something to fix."""
import json, sys
import export_fast as E
import open_premiere

JSX = E.JSX_LIB + r"""(function(){var S=[];try{var s=findSeq(__SEQ__);TB=Number(s.timebase);var r=snapEnds(s),i,t,c;S.push('snapped '+r[0].length);for(i=0;i<r[1].length;i++)S.push('EDGE off the frame grid: '+r[1][i]);
var C=[],P=[];function fr(x){return Math.round(Number(x.ticks)/TB);}
for(t=0;t<s.videoTracks.numTracks;t++){for(c=0;c<s.videoTracks[t].clips.numItems;c++){var x=s.videoTracks[t].clips[c],mp='';if(x.disabled)continue;try{mp=norm(x.projectItem.getMediaPath());}catch(e){}
 if(mp.indexOf('/ai render/')>=0||mp.indexOf('/downloads/')>=0)P.push([fr(x.start),fr(x.end),'V'+(t+1)+' '+x.start.seconds.toFixed(3)+'-'+x.end.seconds.toFixed(3)+' '+x.name]);else if(t<2){C.push(fr(x.start));C.push(fr(x.end));}}}
for(i=0;i<P.length;i++)for(var z=0;z<2;z++){var on=0,near=0;for(c=0;c<C.length;c++){var d=P[i][z]-C[c];if(d===0)on=1;else if(Math.abs(d)<=3)near=d;}
 for(c=0;c<P.length&&near;c++)if(c!==i&&P[c][1-z]===P[i][z])on=1; /* straight into the next picture: the cut is hidden */
 if(near&&!on)S.push('EDGE '+(z?'ends ':'starts ')+Math.abs(near)+' frame(s) '+(near>0?'after':'before')+' the cut: '+P[i][2]);}
S.push('OK '+P.length+' pictures, '+C.length/2+' A-roll clips');}catch(e){S.push('EDGE ERROR '+e+' line '+e.line);}out(S);return {type:'ping'};})()"""

if __name__ == '__main__':
    root, seq = E.Path(sys.argv[1]), sys.argv[2]
    open_premiere.ensure(root, seq, print)
    r = E.apply_job(root, 'edge_check', JSX.replace('__SEQ__', json.dumps(seq)), wait=60) or 'EDGE Premiere did not answer'
    print(r)
    sys.exit(2 if 'EDGE' in r else 0)
