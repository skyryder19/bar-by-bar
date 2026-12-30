# Rooms with no piano in them: hiss, a fan, steps, dishes, talk (needs espeak-ng). Follow must not move in any of them.
import numpy as np, json, os, subprocess, wave
D=os.environ.get('FOLLOW','recordings/'); sr=48000; g=np.random.default_rng(11); n=sr*50
def col(n,p,lo=60,hi=9000):
    X=np.fft.rfft(g.normal(size=n)); f=np.fft.rfftfreq(n,1/sr); X*=1/np.maximum(f,20)**p*(f/(f+lo))/(1+(f/hi)**2); y=np.fft.irfft(X,n); return y/np.sqrt((y**2).mean())
t=np.arange(n)/sr
def swell(r): # loudness that wanders
    k=np.interp(t,np.arange(0,51,r),np.exp(g.normal(0,.7,size=len(np.arange(0,51,r))))); return k
def bumps(rate,lo,hi,dur):
    y=np.zeros(n)
    for _ in range(int(50*rate)):
        i=g.integers(0,n-sr); L=int(dur*sr*g.uniform(.4,1.5)); b=g.normal(size=L)*np.exp(-np.arange(L)/(L/5)); X=np.fft.rfft(b); f=np.fft.rfftfreq(L,1/sr); X*=(f>lo)*(f<hi); y[i:i+L]+=np.fft.irfft(X,L)*g.uniform(.2,1)
    return y/np.abs(y).max()
def voice(share):
    y=np.zeros(n); a=0.
    while a<49:
        if g.random()>share: a+=g.uniform(.3,2); continue
        L=g.uniform(.1,.35); m=int(L*sr); tt=np.arange(m)/sr; b=g.choice([110,125,190,215]); f0=b*2**((g.uniform(-3,3)+g.uniform(-4,4)*tt/L)/12); ph=2*np.pi*np.cumsum(f0)/sr; F1,F2=g.uniform(300,800),g.uniform(900,2300); v=sum(np.sin(k*ph)*(np.exp(-((k*b-F1)/200)**2)+.6*np.exp(-((k*b-F2)/300)**2)+.05) for k in range(1,22))*np.hanning(m); i=int(a*sr); e=v[:n-i]; y[i:i+len(e)]+=e/np.abs(v).max(); a+=L+g.uniform(.01,.12)
    return y
hum=sum(np.sin(2*np.pi*60*k*t+k)/k for k in (1,2,3,5))
R={'n_room':.0015*col(n,.5)*swell(1.5),'n_room_loud':.008*col(n,.5)*swell(.7),'n_faint':.0002*col(n,.3)*swell(1),'n_steps':.001*col(n,.5)+.03*bumps(1.5,40,900,.15)+.01*bumps(1,800,7000,.05),'n_ac':.004*col(n,1)*swell(4)+.002*hum,'n_talk':.001*col(n,.5)+.05*voice(.8),'n_talk_far':.002*col(n,.5)*swell(1)+.008*voice(.6),'n_dishes':.0015*col(n,.4)+.04*bumps(1.2,2000,9000,.1)}
txt="Are you nearly finished in there, because dinner is ready and everyone is sitting down. No, I said I would call her tomorrow. Oh wow, really? That is so good! Well, the patient in room four is doing much better today. Let me look at the schedule and see who is on call this weekend. "*3
def speech(v,p,s):
    subprocess.run(['espeak-ng','-v',v,'-p',str(p),'-s',str(s),'-w',D+'sp.wav',txt],check=True); w=wave.open(D+'sp.wav'); x=np.frombuffer(w.readframes(w.getnframes()),np.int16)/32768.; r=w.getframerate(); y=np.interp(np.arange(n)/sr,np.arange(len(x))/r,x); return y/np.abs(y).max()
def pink(m): X=np.fft.rfft(g.normal(size=m)); f=np.fft.rfftfreq(m,1/sr); X*=1/np.maximum(f,30)**.5; y=np.fft.irfft(X,m); return y/np.sqrt((y**2).mean())
base=.001*pink(n)
rooms={'n_sp_low':.2*speech('en-us',30,160)+base,'n_sp_high':.2*speech('en-us+f3',65,150)+base,'n_sp_slow':.1*speech('en-gb+f2',50,100)+base,'n_sp_mono':.2*speech('en-us+m3',45,130)+base}
rooms['n_sp_two']=rooms['n_sp_low']+np.roll(rooms['n_sp_high'],sr*7)
t=np.arange(n)/sr; hum=sum(np.sin(2*np.pi*120*k*t)/k for k in range(1,6)); on=((t%17)>8)*1.; on=np.convolve(on,np.ones(2400)/2400,'same'); rooms['n_fridge']=base*2+.01*hum*on
k=np.zeros(n); 
for a in np.arange(3,48,5.): i=int(a*sr); m=int(.12*sr); k[i:i+m]+=.05*np.sin(2*np.pi*2000*np.arange(m)/sr)*np.hanning(m)
rooms['n_beeps']=base+k
rooms.update(R)
w=wave.open(D+'n_sp_low_int.wav','w'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes((np.clip(rooms['n_sp_low'],-1,1)*32767).astype(np.int16).tobytes()); w.close()
for k,y in rooms.items():
    for sc in ('int','cho'): y.astype(np.float32).tofile(f'{D}{k}_{sc}.f32'); json.dump({'score':sc,'truth':[[0,0]],'steps':[],'dur':50},open(f'{D}{k}_{sc}.t.json','w'))
