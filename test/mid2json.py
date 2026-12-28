import mido,sys,json
m=mido.MidiFile(sys.argv[1]); tpb=m.ticks_per_beat
ev=[]
for tr in m.tracks:
    t=0
    for e in tr:
        t+=e.time; ev.append((t,e))
ev.sort(key=lambda x:x[0]); tempo=500000;last=0;sec=0;out=[];tm=[]
for t,e in ev:
    sec+=(t-last)/tpb*tempo/1e6; last=t
    if e.type=='set_tempo': tempo=e.tempo; tm.append((t/tpb,round(6e7/tempo,2)))
    if e.type=='note_on' and e.velocity>0: out.append(dict(q=t/tpb,t=sec,midi=e.note,vel=e.velocity))
json.dump(dict(notes=out,tempos=tm),open(sys.argv[2],'w')); print(len(out),tm[:12],round(sec,1))
