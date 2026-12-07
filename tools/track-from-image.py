import sys, json, numpy as np, cv2
from skimage.morphology import skeletonize
img = cv2.imread(sys.argv[1])
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
mask = cv2.inRange(hsv, (5,120,120), (25,255,255))
mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((5,5),np.uint8))
n, lab, stats, _ = cv2.connectedComponentsWithStats(mask)
big = 1+np.argmax(stats[1:,cv2.CC_STAT_AREA]); mask = (lab==big)
sk = skeletonize(mask)
ys,xs = np.nonzero(sk); pts=set(zip(xs.tolist(),ys.tolist()))
print('skeleton px', len(pts), file=sys.stderr)
def nb(p):
    x,y=p; return [(x+dx,y+dy) for dx in(-1,0,1) for dy in(-1,0,1) if (dx or dy) and (x+dx,y+dy) in pts]
deg={p:len(nb(p)) for p in pts}
print('deg hist', {d:sum(1 for v in deg.values() if v==d) for d in set(deg.values())}, file=sys.stderr)
# walk
start=min(pts); path=[start]; seen={start}; cur=start
while True:
    c=[q for q in nb(cur) if q not in seen]
    if not c: break
    # prefer 4-neighbours
    c.sort(key=lambda q: abs(q[0]-cur[0])+abs(q[1]-cur[1]))
    cur=c[0]; path.append(cur); seen.add(cur)
print('walked', len(path), 'of', len(pts), 'gap to start', np.hypot(path[-1][0]-start[0], path[-1][1]-start[1]), file=sys.stderr)
P=np.array(path,float)
# resample every ~4px & smooth
d=np.r_[0,np.cumsum(np.hypot(*np.diff(np.vstack([P,P[:1]]),axis=0).T))]
L=d[-1]; s=np.arange(0,L,4.0)
Pc=np.vstack([P,P[:1]])
x=np.interp(s,d,Pc[:,0]); y=np.interp(s,d,Pc[:,1])
k=5
for _ in range(3):
    x=np.convolve(np.r_[x[-k:],x,x[:k]],np.ones(2*k+1)/(2*k+1),'valid'); y=np.convolve(np.r_[y[-k:],y,y[:k]],np.ones(2*k+1)/(2*k+1),'valid')
L=np.sum(np.hypot(np.diff(np.r_[x,x[:1]]),np.diff(np.r_[y,y[:1]])))
scale=float(sys.argv[2])/L
out=[[round((xi-x.mean())*scale,2), round((yi-y.mean())*scale,2)] for xi,yi in zip(x,y)]
print('pts',len(out),'scale m/px',scale, file=sys.stderr)
json.dump(out, open(sys.argv[3],'w'))
