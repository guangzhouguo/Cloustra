"""Synthetic 2.16 GB PSB with real-size planar data; sparse storage avoids disk waste."""
import json, resource, struct, tempfile, time, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'scripts'))
from paint_layered import Document
with tempfile.TemporaryDirectory() as folder:
 folder=Path(folder);path=folder/'large.psb';w,h=30000,24000
 with open(path,'wb') as out:
  out.write(b'8BPS'+struct.pack('>H',2)+b'\0'*6+struct.pack('>HIIHH',3,h,w,8,3)+struct.pack('>IIQH',0,0,0,0));out.truncate(out.tell()+w*h*3)
 start=time.monotonic()
 with Document(path,folder/'cache') as doc:
  patch=doc.region(29000,23000,256,256);preview=doc.overview(512)
  assert patch.size==(256,256) and patch.getpixel((0,0))==(0,0,0,255)
 rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/(1024**2 if sys.platform=='darwin' else 1024)
 print(json.dumps({'sourceBytes':path.stat().st_size,'sourcePixels':[w,h],'regionPixels':patch.size,'overviewPixels':preview.size,'peakRSSMiB':round(rss,1),'seconds':round(time.monotonic()-start,2)}))
 assert rss<160,'The decoder exceeded its measured memory budget'
