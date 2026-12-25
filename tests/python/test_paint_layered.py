import importlib.util, io, os, struct, tempfile, unittest, zlib
from pathlib import Path
from PIL import Image

def u16(v): return struct.pack('>H',v)
def u32(v): return struct.pack('>I',v)
def u64(v): return struct.pack('>Q',v)

def fixture(path, version=1, compression=0, large=False):
    w,h=32,24; size=u64 if version==2 else u32
    planes=[bytes((x+y+c*70)%256 for y in range(h) for x in range(w)) for c in range(3)]
    extra=u32(0)+u32(0)+b'\x04Base\0\0\0'
    record=struct.pack('>iiiiH',0,0,h,w,3)+b''.join(struct.pack('>h',c)+size(2+w*h) for c in range(3))+b'8BIMnorm\xff\0\0\0'+u32(len(extra))+extra
    channels=b''.join(u16(0)+p for p in planes)
    info=struct.pack('>h',1)+record+channels
    layer=size(len(info))+info+u32(0)
    with open(path,'wb') as f:
        f.write(b'8BPS'+u16(version)+b'\0'*6+u16(3)+u32(h)+u32(w)+u16(8)+u16(3)+u32(0))
        f.write(u32(2**31+128 if large else 0))
        if large:f.seek(2**31+128,1)
        f.write(size(len(layer))+layer+u16(compression))
        if compression==0:f.write(b''.join(planes))
        elif compression==1:
            rows=[bytes([w-1])+p[y*w:(y+1)*w] for p in planes for y in range(h)]
            f.write(b''.join((u32 if version==2 else u16)(len(r)) for r in rows));f.write(b''.join(rows))
        else:
            raw=b''.join(planes)
            if compression==3:raw=b''.join(bytes([row[0]])+bytes((row[x]-row[x-1])%256 for x in range(1,w)) for p in planes for y in range(h) for row in [p[y*w:(y+1)*w]])
            f.write(zlib.compress(raw))
    return Image.merge('RGB',tuple(Image.frombytes('L',(w,h),p) for p in planes)).convert('RGBA')

class LayeredTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        spec=importlib.util.spec_from_file_location('host_psd',Path(__file__).resolve().parents[2]/'scripts/paint_layered.py');self.m=importlib.util.module_from_spec(spec);spec.loader.exec_module(self.m)
    def tearDown(self):self.tmp.cleanup()
    def test_psd_psb_all_compressions_exact_roi(self):
        for version in (1,2):
            for codec in (0,1,2,3):
                p=self.root/f'{version}-{codec}.psd';expected=fixture(p,version,codec)
                with self.m.Document(p,self.root/str(p.stem)) as doc:
                    self.assertEqual(doc.metadata()['layers'][0]['name'],'Base')
                    self.assertEqual(doc.region(3,4,12,9).tobytes(),expected.crop((3,4,15,13)).tobytes())
                    self.assertEqual(doc.layer_region(0,3,4,12,9).tobytes(),expected.crop((3,4,15,13)).tobytes())
    def test_sparse_file_above_2gb(self):
        p=self.root/'large.psb';expected=fixture(p,2,large=True)
        self.assertGreater(p.stat().st_size,2**31)
        with self.m.Document(p,self.root/'cache') as doc:self.assertEqual(doc.region(0,0,32,24).tobytes(),expected.tobytes())
    def test_truncated_lengths_are_rejected(self):
        p=self.root/'bad.psb';fixture(p,2);p.write_bytes(p.read_bytes()[:-20])
        with self.assertRaises(ValueError):
            with self.m.Document(p,self.root/'cache') as doc:doc.region(0,0,32,24)
    def test_streamed_export_preserves_original_layers(self):
        for version in (1,2):
            p=self.root/f'original{version}.psd';fixture(p,version)
            patch=Image.new('RGBA',(5,6),(240,10,20,128));patch.save(self.root/'tile.png')
            out=self.root/f'export{version}.psd'
            with self.m.Document(p,self.root/'cache') as doc:
                doc.export(out,lambda x,y,w,h: patch.crop((x-4,y-5,x-4+w,y-5+h)),(4,5,5,6))
                original=doc.layer_region(0,0,0,32,24).tobytes()
            with self.m.Document(out,self.root/'cache2') as doc:
                self.assertEqual(len(doc.layers),2);self.assertEqual(doc.layer_region(0,0,0,32,24).tobytes(),original)
                self.assertEqual(doc.layer_region(1,4,5,5,6).tobytes(),patch.tobytes())
            if version==1:
                with Image.open(out) as independent:self.assertEqual(independent.size,(32,24))

    def test_zip_bomb_and_unsupported_depth_rejected(self):
        p=self.root/'bomb.psd';fixture(p,compression=2)
        with self.m.Document(p,self.root/'cache') as doc:offset=doc.merged
        with open(p,'r+b') as out:out.seek(offset);out.write(u16(2)+zlib.compress(b'X'*100000));out.truncate()
        with self.assertRaises(ValueError):
            with self.m.Document(p,self.root/'cache') as doc:doc.region(0,0,10,10)
        p=self.root/'16bit.psd';fixture(p)
        with open(p,'r+b') as out:out.seek(22);out.write(u16(16))
        with self.assertRaisesRegex(ValueError,'RGB 8'):
            self.m.Document(p,self.root/'cache')
    def test_export_preserves_opaque_base_records_and_channels(self):
        p=self.root/'original.psb';fixture(p,2)
        with self.m.Document(p,self.root/'cache') as doc:
            start,length=doc.layers[0]['record'];doc.f.seek(start);record=doc.f.read(length)
            channels=[(c['offset'],c['length']) for c in doc.layers[0]['channels']]
            raw=[]
            for offset,size in channels:doc.f.seek(offset);raw.append(doc.f.read(size))
            doc.export(self.root/'out.psb',lambda x,y,w,h:Image.new('RGBA',(w,h),(255,0,0,128)),(2,3,4,5))
        with self.m.Document(self.root/'out.psb',self.root/'cache2') as doc:
            start,length=doc.layers[0]['record'];doc.f.seek(start);self.assertEqual(record,doc.f.read(length))
            for index,c in enumerate(doc.layers[0]['channels']):doc.f.seek(c['offset']);self.assertEqual(raw[index],doc.f.read(c['length']))
    def test_working_canvas_retains_native_pixels_under_transparent_paint(self):
        original=Image.new('RGBA',(16,12),(123,45,210,255));paint=Image.new('RGBA',original.size)
        p=self.root/'working.psd';self.m.working_psd(p,original,paint)
        with self.m.Document(p,self.root/'cache') as doc:
            self.assertEqual([l['name'] for l in doc.layers],['Original (read only)','Mobile Paint'])
            self.assertEqual(doc.layer_region(0,0,0,16,12).tobytes(),original.tobytes())
            self.assertEqual(doc.layer_region(1,0,0,16,12).tobytes(),paint.tobytes())

    def test_flat_psd_export_retains_base_as_a_layer(self):
        p=self.root/'flat.psd';base=Image.new('RGB',(16,12),(23,45,67))
        p.write_bytes(b'8BPS'+u16(1)+b'\0'*6+u16(3)+u32(12)+u32(16)+u16(8)+u16(3)+u32(0)*3+u16(0)+b''.join(base.getchannel(c).tobytes() for c in range(3)))
        out=self.root/'flat-export.psd'
        with self.m.Document(p,self.root/'cache') as doc:
            doc.export(out,lambda x,y,w,h:Image.new('RGBA',(w,h),(255,0,0,128)),(2,3,4,5))
        with self.m.Document(out,self.root/'cache2') as doc:
            self.assertEqual(len(doc.layers),2)
            self.assertEqual(doc.layer_region(0,0,0,16,12).tobytes(),base.convert('RGBA').tobytes())

if __name__=='__main__':unittest.main()
