"""
Rebuild public/courses-us.json: every US golf course, from Overture Maps.

A course is a golf_course area on the map (OpenStreetMap, via Overture's base
theme) named by its own label or by the golf business inside it (Overture's
places theme). Areas with neither are left out, as are closed courses and
things that only sound like golf (simulators, shops, mini golf).

    pip install pyarrow shapely
    python scripts/build_course_directory.py 2026-12-16.0

Ids come from Overture's stable ids, so posts keep pointing at the right course
after a rebuild. Rows: [id, name, city, state, lat, lng].
Credit is shown on the map: Overture Maps, OpenStreetMap contributors.
"""
import collections
import json
import pathlib
import re
import sys

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as fs
import shapely
from shapely.strtree import STRtree

ROOT = f'overturemaps-us-west-2/release/{sys.argv[1]}/'
S3 = fs.S3FileSystem(anonymous=True, region='us-west-2')
BOX = (
    (pc.field('bbox', 'xmin') > -125)
    & (pc.field('bbox', 'xmax') < -66)
    & (pc.field('bbox', 'ymin') > 24.3)
    & (pc.field('bbox', 'ymax') < 49.5)
)


def read(path, columns, extra):
    data = ds.dataset(ROOT + path, filesystem=S3, format='parquet')
    return data.to_table(columns=columns, filter=BOX & extra).to_pylist()


places = read(
    'theme=places/type=place/',
    ['id', 'geometry', 'confidence', 'names', 'addresses', 'operating_status'],
    pc.field('taxonomy', 'primary') == 'golf_course',
)
P = [r for r in places if (r['names'] or {}).get('primary') and r['operating_status'] in (None, 'open')]
L = read('theme=base/type=land_use/', ['id', 'geometry', 'names'], pc.field('class') == 'golf_course')
lg=[shapely.from_wkb(r['geometry']) for r in L]
pg=[shapely.from_wkb(r['geometry']) for r in P]
T=STRtree(lg)
US=lambda r:(r['addresses'] or [{}])[0].get('country')=='US'
BAD=re.compile(r'\b(mini(ature)?|putt[- ]?putt|disc|frisbee|simulator|topgolf|driving range|academy|lessons?|shop|store|cart|foundation|association|instruction|pro shop|restaurant|grill|wedding|banquet|maintenance|homeowners|hoa|villas?|condo\w*|apartments?|realty|lounge|indoor|superstore|tournament|charity|event center|closed|gardens)\b',re.I)
GOLF=re.compile(r'golf|country club|\bG\.?C\b|\bCC\b|links|course|club',re.I)
D=0.004 # ~400 m
by=collections.defaultdict(list);
for i,(r,g) in enumerate(zip(P,pg)):
    if not US(r) or BAD.search(r['names']['primary']): continue
    c=T.query(g,predicate='dwithin',distance=D)
    if len(c)==0: continue
    j=min(c,key=lambda k:lg[k].distance(g)); by[int(j)].append(i)
norm=lambda s:re.sub(r'\b(golf|course|club|country|the|links|at|and|gc|cc|municipal|resort|public)\b|[^a-z0-9]','',s.lower())
out=[]
for j,ids in by.items():
    osm=((L[j]['names'] or {}).get('primary') or '')
    seen=set()
    for i in sorted(ids,key=lambda i:(norm(P[i]['names']['primary'])!=norm(osm) or not osm,not GOLF.search(P[i]['names']['primary']),-P[i]['confidence'])):
        r=P[i];n=r['names']['primary'].strip()
        if seen: # one per course polygon
            break
        if r['confidence']<.5 and norm(n)!=norm(osm): continue
        seen.add(1);a=r['addresses'][0];ct=lg[j].representative_point()
        if osm and GOLF.search(osm) and not BAD.search(osm): n=osm
        if re.fullmatch(r'(the )?(golf|course|club|country|golf course|golf club|country club|driving range)',n,re.I) or re.match('former|closed|abandoned',n,re.I) or (not GOLF.search(n)): break
        out.append(dict(id='ov-'+r['id'],n=n,c=a.get('locality') or '',s=(a.get('region') or '').replace('US-',''),y=round(ct.y,4),x=round(ct.x,4)))
# split polygons of one facility: same normalised name within ~2.5km
out.sort(key=lambda o:(norm(o['n']),o['y']))
keep=[]
for o in out:
    if any(norm(k['n'])==norm(o['n']) and abs(k['y']-o['y'])<.025 and abs(k['x']-o['x'])<.03 for k in keep[-6:]): continue
    keep.append(o)
# named courses with no matching place
pt=STRtree([shapely.Point(o['x'],o['y']) for o in keep]);add=0
for j,l in enumerate(L):
    n=((l['names'] or {}).get('primary') or '').strip()
    if j in by or not n or not GOLF.search(n) or BAD.search(n) or re.match('former|closed|abandoned',n,re.I) or re.fullmatch(r'(the )?(golf course|golf club|country club)',n,re.I): continue
    ct=lg[j].representative_point()
    near=pt.query(ct,predicate='dwithin',distance=.6)
    if len(near)==0: continue
    ds=sorted(near,key=lambda k:(keep[k]['x']-ct.x)**2+(keep[k]['y']-ct.y)**2)
    if any(norm(keep[k]['n'])==norm(n) and abs(keep[k]['x']-ct.x)<.03 and abs(keep[k]['y']-ct.y)<.03 for k in ds[:6]): continue
    k=keep[ds[0]];keep.append(dict(id='ov-'+l['id'],n=n,c='near '+k['c'] if k['c'] else '',s=k['s'],y=round(ct.y,4),x=round(ct.x,4)));add+=1

ids=set();rows=[]
for o in sorted(keep,key=lambda o:(o['s'],o['n'])):
    i='gc-'+o['id'][3:].replace('-','')[-12:]
    assert i not in ids; ids.add(i)
    rows.append([i,o['n'][:80],o['c'],o['s'],o['y'],o['x']])
pathlib.Path(__file__).parents[1].joinpath('public/courses-us.json').open('w').write('[\n'+',\n'.join(json.dumps(r,ensure_ascii=False,separators=(',',':')) for r in rows)+'\n]\n')
print(len(rows),collections.Counter(r[3] for r in rows).most_common(60))
