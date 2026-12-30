# Practice sessions played from the scores: rubato, pauses, restarts, slips, then a sampled piano in a room.
import json,random,struct,subprocess,sys,math,os
import numpy as np
D=os.environ.get('FOLLOW','recordings/')
SF={'fluid':'/usr/share/sounds/sf2/FluidR3_GM.sf2','tim':'/usr/share/sounds/sf2/TimGM6mb.sf2'}
def vlq(n):
    b=[n&127]; n>>=7
    while n: b.append(128|(n&127)); n>>=7
    return bytes(reversed(b))
def midi(ev,path):
    out=b''; last=0
    for t,m in sorted(ev,key=lambda e:(e[0],e[1][0]&0xF0!=0x80)):
        k=int(round(t*1000)); out+=vlq(k-last)+bytes(m); last=k
    out+=vlq(1500)+b'\xff\x2f\x00'; trk=b'\x00\xff\x51\x03'+(500000).to_bytes(3,'big')+out
    open(path,'wb').write(b'MThd'+struct.pack('>IHHH',6,0,1,500)+b'MTrk'+struct.pack('>I',len(trk))+trk)
def make(name,score,plan,speed=.85,rub=.12,slip=0.0,miss=0.0,sf='fluid',noise=.0015,wet=.25,seed=1,pedal=True,trans=0):
    R=random.Random(seed); s=json.load(open(D+score+'.json')); sec=s['sec']; M=s['measures']
    def secAt(q): x=q*4; i=min(int(x),len(sec)-2); return sec[i]+(sec[i+1]-sec[i])*(x-i)
    ev=[]; truth=[]; t=1.0; steps=[]
    for p in plan:
        if p[0]=='pause': t+=p[1]; steps.append(('pause',t-p[1],t)); continue
        a,b=p[1],p[2]  # bars, may be fractional: play from a to b
        qa=M[int(a)]['start']+M[int(a)]['len']*(a%1); qb=M[int(b)]['start']+M[int(b)]['len']*(b%1) if b<len(M) else s['total']
        # local speed wanders
        t0=t; q=qa; wander=0; tm=[(qa,t)]
        while q<qb-1e-6:
            q2=min(qb,q+.5); wander=.85*wander+R.gauss(0,rub*.5); sp=speed*math.exp(max(-.35,min(.35,wander))); t+=(secAt(q2)-secAt(q))/sp; q=q2; tm.append((q,t))
        def at(x):
            for (q0,t0_),(q1,t1) in zip(tm,tm[1:]):
                if x<=q1+1e-9: return t0_+(t1-t0_)*max(0,x-q0)/(q1-q0)
            return tm[-1][1]
        steps.append(('play',t0,t,qa,qb)); truth+= [(at(q0),q0) for q0,_ in tm]
        for n in s['notes']:
            if n['q']<qa-1e-6 or n['q']>=qb-1e-6: continue
            if R.random()<miss: continue
            on=at(n['q'])+R.gauss(0,.012)-(.09 if n['grace'] else 0); off=at(min(n['end'],qb))-.02; m=n['midi']+trans; v=int(max(25,min(115,18+n['level']*11+R.gauss(0,6))))
            if R.random()<slip: m+=R.choice([-2,-1,1,2])
            if n['trill']=='trill':
                x=on;k=0
                while x<off: ev+=[(x,(0x90,m+(2 if k%2 else 0),v)),(x+.08,(0x80,m+(2 if k%2 else 0),0))]; x+=.09;k+=1
                continue
            ev+=[(max(0,on),(0x90,m,v)),(max(on+.05,off),(0x80,m,0))]
        if pedal:
            for m in M:
                q=m['start']
                if qa<=q<qb: ev+=[(at(q)+.02,(0xB0,64,0)),(at(q)+.12,(0xB0,64,127))]
            ev.append((t+.05,(0xB0,64,0)))
    midi(ev,D+name+'.mid'); raw=D+name+'.raw.wav'
    subprocess.run(['fluidsynth','-ni','-q','-R','0','-C','0','-g','0.6','-r','48000','-F',raw,SF[sf],D+name+'.mid'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    pcm=subprocess.run(['ffmpeg','-v','error','-i',raw,'-ac','1','-ar','48000','-f','f32le','-'],stdout=subprocess.PIPE,check=True).stdout; os.remove(raw)
    x=np.frombuffer(pcm,dtype=np.float32).copy(); g=np.random.default_rng(seed); L=int(.45*48000); ir=g.normal(size=L)*np.exp(-np.arange(L)/48000*13); ir/=np.sqrt((ir**2).sum()); n=len(x)+L; F=2**int(np.ceil(np.log2(n))); w=np.fft.irfft(np.fft.rfft(x,F)*np.fft.rfft(ir,F),F)[:len(x)]
    y=x*.35+w*wet; X=np.fft.rfft(y); f=np.fft.rfftfreq(len(y),1/48000); X*=(f/(f+110))*(1/(1+(f/9000)**2)); y=np.fft.irfft(X,len(y))
    pk=np.abs(y).max(); y=y/pk*.25; h=np.cumsum(g.normal(size=len(y)))*0+g.normal(size=len(y)); y+=h*noise; y.astype(np.float32).tofile(D+name+'.f32')
    json.dump({'score':score,'truth':sorted(truth),'steps':steps,'dur':len(y)/48000},open(D+name+'.t.json','w')); print(name,round(len(y)/48000),'s')
P=lambda a,b:('play',a,b); W=lambda s:('pause',s)
jobs={
 'i_plain':dict(score='int',plan=[P(0,50)]),
 'i_dense':dict(score='int',plan=[P(75,113)],speed=.7),
 'i_restart':dict(score='int',plan=[P(8,13.5),W(1.2),P(13,17.4),W(.8),P(14,20.6),W(3),P(18,30.4),W(1),P(26,36)],speed=.8),
 'i_dense_restart':dict(score='int',plan=[P(83,85.6),W(1),P(85,87.3),W(1.5),P(83,89.5),W(6),P(89,94.6),W(1),P(92,100)],speed=.6),
 'c_plain':dict(score='cho',plan=[P(0,64)],speed=.95,rub=.2),
 'c_restart':dict(score='cho',plan=[P(4,7.6),W(1.5),P(7,9.5),W(1),P(5,12.7),W(8),P(12,16.4),W(1),P(16,22.5),W(.7),P(20,28)],speed=.8,rub=.18,sf='tim'),
 'c_slips':dict(score='cho',plan=[P(0,14.5),W(1),P(14,30)],speed=.7,slip=.06,miss=.06,rub=.18),
 'c_mid':dict(score='cho',plan=[P(44,48.5),W(2),P(46,52.4),W(1),P(52,64)],speed=.8,rub=.2),
 'j_plain':dict(score='joplin',plan=[P(0,51)],speed=.7,sf='tim'),
 'j_restart':dict(score='joplin',plan=[P(1,4.5),W(1),P(4,8.5),W(.8),P(5,12.5),W(4),P(12,20.5),W(1),P(18,26)],speed=.55,slip=.03,miss=.03),
 'z_all':dict(score='moz',plan=[P(0,3.5),W(1),P(2,6.6),W(.6),P(4,12)],speed=.6),
 's_noisy':dict(score='clara',plan=[P(0,7.5),W(1.5),P(4,15.4),W(5),P(15,30)],speed=.7,noise=.012,wet=.6),
}
if __name__=='__main__':
    from concurrent.futures import ThreadPoolExecutor
    ks=sys.argv[1:] or list(jobs); list(ThreadPoolExecutor(4).map(lambda k:make(k,seed=hash(k)%1000 if False else sum(map(ord,k)),**jobs[k]),ks))
