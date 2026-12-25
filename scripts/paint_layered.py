#!/usr/bin/env python3
"""Bounded PSD/PSB host reader. Never instantiate a full-resolution document.

Original layer records/channels remain opaque during export. Editable content is
an additional normal RGBA layer. Format: Adobe Photoshop File Formats, PSD/PSB.
"""
import array
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import sys
sys.dont_write_bytecode = True  # Keep the verified embedded runtime immutable.
import tempfile
import zlib
from functools import lru_cache
try:
    from PIL import Image
except (ImportError, OSError):
    sys.exit(78)  # Document runtime unavailable, independent of file contents.

CHUNK = 1024 * 1024
TILE = 512
MAX_SPOOL = 16 * 1024**3

def pack(fmt, *values): return struct.pack('>' + fmt, *values)
def check(value, message='PSD/PSB 数据不完整或超出支持范围。'):
    if not value: raise ValueError(message)

def identity(path):
    s = os.stat(path, follow_symlinks=False)
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]

class Document:
    def __init__(self, path, cache):
        self.path = Path(path)
        self.f = os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb')
        self.initial = identity(path)
        self.length = self.initial[2]
        self.cache = Path(cache)
        self.streams = {}
        try: self._index()
        except BaseException:
            self.f.close()
            raise
    def __enter__(self): return self
    def __exit__(self, *_):
        self.f.close()
        for stream in self.streams.values(): stream.close()
    def read(self, n):
        check(0 <= n <= CHUNK * 8 and self.f.tell() + n <= self.length)
        data = self.f.read(n); check(len(data) == n)
        return data
    def number(self, fmt): return struct.unpack('>' + fmt, self.read(struct.calcsize('>' + fmt)))[0]
    def skip(self, n, end=None):
        check(n >= 0 and self.f.tell() + n <= (self.length if end is None else end))
        self.f.seek(n, 1)
    def unchanged(self): check(identity(self.path) == self.initial, '原工程已在电脑上更新，请重新打开。')
    def _index(self):
        check(self.read(4) == b'8BPS')
        self.version = self.number('H'); check(self.version in (1, 2))
        check(self.read(6) == b'\0'*6)
        self.channels = self.number('H'); self.height = self.number('I'); self.width = self.number('I')
        self.depth = self.number('H'); self.mode = self.number('H')
        check(3 <= self.channels <= 56 and 0 < self.width <= (30000 if self.version == 1 else 300000) and 0 < self.height <= (30000 if self.version == 1 else 300000))
        check(self.depth == 8 and self.mode == 3, '主机分块首版支持 RGB 8 位工程；请保留原文件并另存 RGB 8 位副本。')
        self.sizefmt = 'I' if self.version == 1 else 'Q'; self.sizebytes = 4 if self.version == 1 else 8
        self.skip(self.number('I')); self.skip(self.number('I'))
        self.layer_section = self.f.tell()
        section_size = self.number(self.sizefmt); self.section_end = self.f.tell() + section_size
        check(self.section_end <= self.length - 2)
        self.layers = []; self.signed_count = 0; self.layer_data_end = self.records_end = self.records_start = self.info_end = self.f.tell()
        if section_size:
            info_size = self.number(self.sizefmt); self.info_end = self.f.tell() + info_size
            check(self.info_end <= self.section_end)
            if info_size:
                self.signed_count = self.number('h'); check(abs(self.signed_count) <= 10000)
                self.records_start = self.f.tell()
                for i in range(abs(self.signed_count)):
                    start = self.f.tell(); top, left, bottom, right = struct.unpack('>iiii', self.read(16))
                    check(0 <= right-left <= 600000 and 0 <= bottom-top <= 600000)
                    count = self.number('H'); check(count <= 56)
                    channels = [{'id': self.number('h'), 'length': self.number(self.sizefmt)} for _ in range(count)]
                    check(self.read(4) == b'8BIM'); blend = self.read(4).decode('ascii', errors='replace')
                    opacity, clipping, flags, _ = self.read(4)
                    extra_end = self.number('I') + self.f.tell(); check(extra_end <= self.info_end)
                    mask_len = self.number('I'); self.skip(mask_len, extra_end)
                    self.skip(self.number('I'), extra_end)
                    n = self.number('B'); name = self.read(n).decode('mac_roman', errors='replace'); self.skip((-n-1) % 4, extra_end)
                    tags = []; group = 0
                    while self.f.tell() + 12 <= extra_end:
                        sig = self.read(4); check(sig in (b'8BIM', b'8B64'))
                        key = self.read(4).decode('ascii', errors='replace')
                        long = self.version == 2 and key in ('LMsk','Lr16','Lr32','Layr','Mt16','Mt32','Mtrn','Alph','FMsk','lnk2','FEid','FXid','PxSD')
                        size = self.number('Q' if long else 'I'); end = self.f.tell() + size; check(end <= extra_end)
                        tags.append(key)
                        if key == 'luni' and 4 <= size <= 65540:
                            chars = self.number('I'); check(chars*2 <= size-4)
                            name = self.read(chars*2).decode('utf-16-be', errors='replace')
                        if key in ('lsct','lsdk') and size >= 4: group = self.number('I')
                        self.f.seek(end + size % 2); check(self.f.tell() <= extra_end)
                    self.f.seek(extra_end)
                    self.layers.append({'id':str(i),'name':name,'rect':[left,top,right-left,bottom-top], 'visible':not bool(flags&2),'opacity':opacity,'blend':blend,'group':group,'tags':tags,'channels':channels,'record':[start,self.f.tell()-start]})
                self.records_end = self.f.tell()
                for layer in self.layers:
                    for channel in layer['channels']:
                        channel['offset'] = self.f.tell(); check(channel['length'] >= 2)
                        self.skip(channel['length'], self.info_end)
                self.layer_data_end = self.f.tell()
            self.f.seek(self.section_end)
        self.merged = self.f.tell(); self.codec = self.number('H'); check(self.codec in (0,1,2,3))
        self.has_alpha = self.signed_count < 0
        check(not self.has_alpha or self.channels >= 4)
        if self.codec == 0: check(self.f.tell() + self.width*self.height*self.channels <= self.length, '工程缺少完整合成预览；请在电脑保存时开启最大兼容性。')
        self.unchanged()
    def metadata(self):
        return {'width':self.width,'height':self.height,'format':'psd' if self.version==1 else 'psb','depth':self.depth,'colorMode':'RGB','compression':self.codec,'size':self.length,'identity':[str(v) for v in self.initial],'layers':[{k:v for k,v in l.items() if k not in ('record','channels','tags')}|{'editable':False} for l in self.layers]}
    def _channel(self, key, offset, length, width, height, planes=1):
        if key in self.streams: return self.streams[key]
        stream = Channel(self, offset, length, width, height, planes, key)
        self.streams[key] = stream; return stream
    def _merged(self): return self._channel('merged', self.merged, self.length-self.merged, self.width,self.height,self.channels)
    def region(self,x,y,w,h):
        check(0 <= x < self.width and 0 <= y < self.height and 0 < w <= self.width-x and 0 < h <= self.height-y and w*h <= 2048**2)
        channel = self._merged()
        planes = [Image.frombytes('L',(w,h),b''.join(channel.row(c,y+dy)[x:x+w] for dy in range(h))) for c in range(4 if self.has_alpha else 3)]
        if not self.has_alpha: planes.append(Image.new('L',(w,h),255))
        self.unchanged(); return Image.merge('RGBA',planes)
    def layer_region(self,index,x,y,w,h):
        check(0 <= index < len(self.layers) and w*h <= 2048**2)
        layer = self.layers[index]; lx,ly,lw,lh = layer['rect']; planes=[]
        for cid in (0,1,2,-1):
            plane=Image.new('L',(w,h),255 if cid==-1 else 0)
            channel=next((c for c in layer['channels'] if c['id']==cid),None)
            if channel and lw and lh:
                stream=self._channel(f'{index}-{cid}',channel['offset'],channel['length'],lw,lh)
                left,top,right,bottom=max(x,lx),max(y,ly),min(x+w,lx+lw),min(y+h,ly+lh)
                if right>left and bottom>top:
                    data=b''.join(stream.row(0,row-ly)[left-lx:right-lx] for row in range(top,bottom))
                    plane.paste(Image.frombytes('L',(right-left,bottom-top),data),(left-x,top-y))
            if cid==-1:
                # Pixels outside a layer's bounds are transparent even without an alpha channel.
                mask=Image.new('L',(w,h),0);box=(max(0,lx-x),max(0,ly-y),min(w,lx+lw-x),min(h,ly+lh-y))
                if box[2]>box[0] and box[3]>box[1]:mask.paste(plane.crop(box),box)
                plane=mask
            planes.append(plane)
        return Image.merge('RGBA',planes)
    def overview(self, side=1024):
        check(1 <= side <= 2048)
        ratio=min(1,side/max(self.width,self.height));w=max(1,round(self.width*ratio));h=max(1,round(self.height*ratio));stream=self._merged()
        # Bounded separable filtering. Sample up to four source rows per display
        # row; never allocate the full composite. Editing always uses exact rows.
        planes=[]
        for c in range(4 if self.has_alpha else 3):
            output=Image.new('L',(w,h))
            for y in range(h):
                top=math.floor(y*self.height/h);bottom=max(top+1,math.floor((y+1)*self.height/h));n=min(4,bottom-top)
                rows=b''.join(stream.row(c,top+min(bottom-top-1,(2*i+1)*(bottom-top)//(2*n))) for i in range(n))
                row=Image.frombytes('L',(self.width,n),rows).resize((w,1),Image.Resampling.BOX)
                output.paste(row,(0,y))
            planes.append(output)
        if not self.has_alpha:planes.append(Image.new('L',(w,h),255))
        self.unchanged();return Image.merge('RGBA',planes)
    def copy(self,out,start,end):
        self.f.seek(start)
        while self.f.tell()<end:out.write(self.read(min(CHUNK,end-self.f.tell())))
    def export(self, destination, overlay, bounds):
        check(self.channels in (3,4) and (self.channels==3 or self.has_alpha), '带专色/额外 Alpha 通道的工程暂不支持分层导出。')
        # Alternate global layer tables would supersede our updated main table.
        # Preserve them in the source, but never export a silently stale table.
        if self.section_end-self.info_end>=4:
            self.f.seek(self.info_end);self.skip(self.number('I'),self.section_end)
            while self.f.tell()+12<=self.section_end:
                check(self.read(4) in (b'8BIM',b'8B64'))
                key=self.read(4)
                check(key not in (b'Layr',b'Lr16',b'Lr32'),'此工程包含备用图层表，暂不支持完整分层导出；原文件和绘画仍保留。')
                long=self.version==2 and key in (b'LMsk',b'Mt16',b'Mt32',b'Mtrn',b'Alph',b'FMsk',b'lnk2',b'FEid',b'FXid',b'PxSD')
                n=self.number('Q' if long else 'I');self.skip(n+(-n)%4,self.section_end)
        check(len(self.layers)<10000)
        x,y,w,h=bounds;check(w>0 and h>0 and x>=0 and y>=0 and x+w<=self.width and y+h<=self.height)
        # Keep the base layer section intact, adding one independent top layer.
        def make_record(name,x,y,w,h):
            extra=pack('II',0,0)+bytes([len(name)])+name+b'\0'*((-len(name)-1)%4)
            check(self.version==2 or 2+w*h<2**32,'此图层超过 PSD 容量，请在电脑另存 PSB。')
            return pack('iiiiH',y,x,y+h,x+w,4)+b''.join(pack('h'+self.sizefmt,c,2+w*h) for c in (0,1,2,-1))+b'8BIMnorm\xff\0\0\0'+pack('I',len(extra))+extra
        record=make_record(b'Mobile Paint',x,y,w,h)
        flat_record=make_record(b'Original',0,0,self.width,self.height) if not self.layers else b''
        old_records=self.records_end-self.records_start
        old_channels=self.layer_data_end-self.records_end
        flat_channels=4*(2+self.width*self.height) if flat_record else 0
        info_size=2+len(record)+len(flat_record)+old_records+flat_channels+4*(2+w*h)+old_channels;pad=info_size%2;info_size+=pad
        suffix=self.section_end-self.info_end if self.section_end>self.info_end else 0
        section_size=self.sizebytes+info_size+(suffix or 4)
        check(self.version==2 or section_size<2**32, '导出超过 PSD 容量，请先在电脑另存 PSB。')
        check(not Path(destination).exists(), '导出目标已存在。')
        try:
            with open(destination,'xb') as out:
                self.copy(out,0,12);out.write(pack('H',4));self.copy(out,14,self.layer_section)
                out.write(pack(self.sizefmt,section_size));out.write(pack(self.sizefmt,info_size));out.write(pack('h',-(len(self.layers)+1+bool(flat_record))))
                self.copy(out,self.records_start,self.records_end);out.write(flat_record);out.write(record)
                self.copy(out,self.records_end,self.layer_data_end)
                stream=self._merged()
                if flat_record:
                    for c in range(4):
                        out.write(pack('H',0))
                        for row in range(self.height):out.write(stream.row(c,row) if c<3 or self.has_alpha else b'\xff'*self.width)
                for c in range(4):
                    out.write(pack('H',0))
                    for row in range(y,y+h):out.write(overlay(x,row,w,1).getchannel(c).tobytes())
                if pad:out.write(b'\0')
                if suffix:self.copy(out,self.info_end,self.section_end)
                else:out.write(pack('I',0))
                out.write(pack('H',0))
                stream=self._merged()
                start=out.tell();plane_size=self.width*self.height
                for row in range(self.height):
                    base=[Image.frombytes('L',(self.width,1),stream.row(k,row)) for k in range(4 if self.has_alpha else 3)]
                    if not self.has_alpha:base.append(Image.new('L',(self.width,1),255))
                    image=Image.merge('RGBA',base)
                    if y<=row<y+h:image.alpha_composite(overlay(x,row,w,1),(x,0))
                    for c in range(4):
                        out.seek(start+c*plane_size+row*self.width);out.write(image.getchannel(c).tobytes())
                out.seek(start+4*plane_size)
                out.flush();os.fsync(out.fileno())
            self.unchanged()
        except BaseException:
            Path(destination).unlink(missing_ok=True);raise

class Channel:
    def __init__(self, doc, offset, length, width, height, planes, key):
        self.doc=doc;self.width=width;self.height=height;self.planes=planes;self.end=offset+length;self.raw=None
        f=doc.f;f.seek(offset);self.codec=doc.number('H');check(self.codec in (0,1,2,3));self.start=f.tell();self.offsets=None
        check(self.end<=doc.length)
        if self.codec==0:check(self.start+width*height*planes<=self.end)
        elif self.codec==1:
            n=height*planes;check(n<=16800000)
            step=2 if doc.version==1 else 4;pos=self.start+n*step;check(pos<=self.end)
            # 8 bytes per row, not per pixel. Merged images index at most 4 planes.
            keep=min(planes,4)*height;self.offsets=array.array('Q',[pos])
            for row in range(n):
                size=doc.number('H' if step==2 else 'I');pos+=size;check(pos<=self.end)
                if row<keep:self.offsets.append(pos)
        else:
            expected=width*height*planes;check(expected<=MAX_SPOOL,'此 ZIP 通道解码空间超过 16 GB 主机缓存上限。')
            doc.cache.mkdir(parents=True,exist_ok=True)
            stamp=hashlib.sha256(json.dumps([doc.initial,offset,length]).encode()).hexdigest();path=doc.cache/(stamp+'.raw')
            if not path.exists() or path.stat().st_size!=expected:
                tmp=path.with_suffix('.tmp');dec=zlib.decompressobj();total=0
                try:
                    with open(tmp,'wb') as out:
                        f.seek(self.start)
                        while f.tell()<self.end and not dec.eof:
                            data=doc.read(min(CHUNK,self.end-f.tell()))
                            while data:
                                decoded=dec.decompress(data,CHUNK);data=dec.unconsumed_tail;total+=len(decoded)
                                check(total<=expected,'ZIP 数据超过声明尺寸。');out.write(decoded)
                        check(dec.eof and total==expected,'ZIP 数据不完整。')
                        out.flush();os.fsync(out.fileno())
                    doc.unchanged();os.replace(tmp,path)
                finally:tmp.unlink(missing_ok=True)
            self.raw=open(path,'rb')
    def close(self):
        if self.raw:self.raw.close()
    def row(self,plane,y):
        check(0<=plane<min(self.planes,4) and 0<=y<self.height)
        n=plane*self.height+y;doc=self.doc
        if self.codec==0:doc.f.seek(self.start+n*self.width);return doc.read(self.width)
        if self.codec==1:
            start,end=self.offsets[n:n+2];doc.f.seek(start);data=doc.read(end-start);result=bytearray();i=0
            while i<len(data):
                v=data[i];i+=1
                if v<=127:
                    count=v+1;check(i+count<=len(data));result.extend(data[i:i+count]);i+=count
                elif v>=129:
                    check(i<len(data));result.extend(bytes([data[i]])*(257-v));i+=1
                check(len(result)<=self.width)
            check(len(result)==self.width);return bytes(result)
        self.raw.seek(n*self.width);row=self.raw.read(self.width);check(len(row)==self.width)
        if self.codec==3:
            values=bytearray(row)
            for i in range(1,len(values)):values[i]=(values[i]+values[i-1])&255
            return bytes(values)
        return row

class Tiles:
    def __init__(self, root, tiles):self.root=Path(root);self.tiles=tiles
    @lru_cache(maxsize=24)
    def tile(self,key):
        name=self.tiles.get(key)
        if not name:return Image.new('RGBA',(TILE,TILE))
        check(len(name)==68 and name.endswith('.png') and all(c in '0123456789abcdef' for c in name[:-4]))
        with Image.open(self.root/name) as image:
            check(image.size==(TILE,TILE));return image.convert('RGBA')
    def region(self,x,y,w,h):
        check(w*h<=max(2048**2,300000))
        out=Image.new('RGBA',(w,h))
        for ty in range(y//TILE,(y+h-1)//TILE+1):
            for tx in range(x//TILE,(x+w-1)//TILE+1):
                key=f'{tx},{ty}'
                if key not in self.tiles:continue
                l,t=max(x,tx*TILE),max(y,ty*TILE);r,b=min(x+w,(tx+1)*TILE),min(y+h,(ty+1)*TILE)
                out.paste(self.tile(key).crop((l-tx*TILE,t-ty*TILE,r-tx*TILE,b-ty*TILE)),(l-x,t-y))
        return out
    def save(self,patch,x,y):
        w,h=patch.size;result=dict(self.tiles);self.root.mkdir(parents=True,exist_ok=True)
        for ty in range(y//TILE,(y+h-1)//TILE+1):
            for tx in range(x//TILE,(x+w-1)//TILE+1):
                key=f'{tx},{ty}';tile=self.tile(key).copy();l,t=max(x,tx*TILE),max(y,ty*TILE);r,b=min(x+w,(tx+1)*TILE),min(y+h,(ty+1)*TILE)
                tile.paste(patch.crop((l-x,t-y,r-x,b-y)),(l-tx*TILE,t-ty*TILE))
                if not tile.getchannel('A').getbbox():result.pop(key,None);continue
                digest=hashlib.sha256(tile.tobytes()).hexdigest()+'.png';path=self.root/digest
                if not path.exists():
                    tmp=path.with_suffix('.tmp');tile.save(tmp,format='PNG')
                    with open(tmp,'rb') as handle:os.fsync(handle.fileno())
                    os.replace(tmp,path)
                result[key]=digest
        return result
    def preview(self,image,width,height,exclude=None):
        ratio=image.width/width;ry=image.height/height
        for key in self.tiles:
            tx,ty=map(int,key.split(','));tile=self.tile(key).copy();x=tx*TILE;y=ty*TILE
            if exclude:
                ex,ey,ew,eh=exclude;l,t=max(x,ex),max(y,ey);r,b=min(x+TILE,ex+ew),min(y+TILE,ey+eh)
                if r>l and b>t:tile.paste((0,0,0,0),(l-x,t-y,r-x,b-y))
            left,top=round(x*ratio),round(y*ry);right,bottom=round((x+TILE)*ratio),round((y+TILE)*ry)
            if right>left and bottom>top:image.alpha_composite(tile.resize((right-left,bottom-top),Image.Resampling.LANCZOS),(left,top))
        return image

def working_psd(path, base, paint):
    w,h=base.size;check(w*h<=2048**2 and paint.size==base.size)
    records=[];data=[]
    for name,image,locked in [(b'Original (read only)',base,True),(b'Mobile Paint',paint,False)]:
        extra=pack('II',0,0)+bytes([len(name)])+name+b'\0'*((-len(name)-1)%4)
        if locked:extra+=b'8BIMlspf'+pack('II',4,7)
        channels=[pack('H',2)+zlib.compress(image.getchannel(c).tobytes(),3) for c in range(4)]
        records.append(pack('iiiiH',0,0,h,w,4)+b''.join(pack('hI',c,len(channels[k])) for k,c in enumerate((0,1,2,-1)))+b'8BIMnorm\xff\0\0\0'+pack('I',len(extra))+extra)
        data.extend(channels)
    info=pack('h',-2)+b''.join(records)+b''.join(data)
    if len(info)%2:info+=b'\0'
    layer=pack('I',len(info))+info+pack('I',0)
    merged=Image.alpha_composite(base,paint)
    with open(path,'wb') as out:
        out.write(b'8BPS'+pack('H',1)+b'\0'*6+pack('HIIHH',4,h,w,8,3)+pack('II',0,0)+pack('I',len(layer))+layer+pack('H',2))
        compressor=zlib.compressobj(3)
        for c in range(4):out.write(compressor.compress(merged.getchannel(c).tobytes()))
        out.write(compressor.flush())

def main():
    request=json.load(sys.stdin);folder=Path(request['folder']);folder.mkdir(parents=True,exist_ok=True)
    with Document(request['path'],folder/'decode') as doc:
        check(not request.get('identity') or request['identity']==[str(v) for v in doc.initial], '原工程已在电脑上更新，请重新打开。')
        action=request['action'];tiles=Tiles(folder/'tiles',request.get('tiles',{}))
        if action=='inspect':result=doc.metadata()
        elif action=='overview':
            side=request.get('side',1024);cache=folder/f'base-{side}.png'
            if cache.exists():
                with Image.open(cache) as loaded:image=loaded.convert('RGBA')
            else:
                image=doc.overview(side);image.save(cache)
            tiles.preview(image,doc.width,doc.height,request.get('exclude')).save(request['output']);result={'width':image.width,'height':image.height}
        elif action=='region':
            x,y,w,h=request['rect'];check(0<=x and 0<=y and 0<w<=2048 and 0<h<=2048 and x+w<=doc.width and y+h<=doc.height)
            if 'layer' in request:image=doc.layer_region(int(request['layer']),x,y,w,h)
            elif request.get('base'):image=doc.region(x,y,w,h)
            else:image=tiles.region(x,y,w,h)
            scale=request.get('scale',1);check(scale in (.25,.5,1))
            if scale!=1:image=image.resize((math.ceil(w*scale),math.ceil(h*scale)),Image.Resampling.LANCZOS)
            if request.get('working'):
                base=doc.region(x,y,w,h)
                if scale!=1:base=base.resize(image.size,Image.Resampling.LANCZOS)
                working_psd(request['output'],base,image)
            else:image.save(request['output'])
            result={}
        elif action=='extract':
            check(len(doc.layers)==2 and doc.layers[1]['name']=='Mobile Paint' and doc.layers[0]['name']=='Original (read only)', '请在 Mobile Paint 图层绘画，保留原图参考层。')
            check(doc.width<=2048 and doc.height<=2048)
            if request.get('baseline'):
                with Document(request['baseline'],folder/'baseline-cache') as original:
                    check((doc.width,doc.height)==(original.width,original.height))
                    check(doc.layer_region(0,0,0,doc.width,doc.height).tobytes()==original.layer_region(0,0,0,doc.width,doc.height).tobytes(), '原图参考层已改变；请在 Mobile Paint 图层绘画。当前画布仍保留。')
            doc.layer_region(1,0,0,doc.width,doc.height).save(request['output']);result={}
        elif action=='patch':
            x,y,w,h=request['rect'];check(0<=x and 0<=y and 0<w<=2048 and 0<h<=2048 and x+w<=doc.width and y+h<=doc.height)
            with Image.open(request['patch']) as patch:
                check(patch.size==(w,h));result={'tiles':tiles.save(patch.convert('RGBA'),x,y)}
        elif action=='export':
            if not tiles.tiles:
                with open(request['output'],'xb') as out:doc.copy(out,0,doc.length);out.flush();os.fsync(out.fileno())
            else:
                coords=[tuple(map(int,k.split(','))) for k in tiles.tiles];x=min(p[0] for p in coords)*TILE;y=min(p[1] for p in coords)*TILE
                r=min(doc.width,(max(p[0] for p in coords)+1)*TILE);b=min(doc.height,(max(p[1] for p in coords)+1)*TILE)
                doc.export(request['output'],tiles.region,(x,y,r-x,b-y))
            result={}
        else:raise ValueError('不支持的主机绘画操作。')
        doc.unchanged();print(json.dumps(result,ensure_ascii=False))

if __name__=='__main__':
    try:main()
    except (ValueError,OSError,zlib.error) as error:
        print(json.dumps({'error':str(error)},ensure_ascii=False));sys.exit(1)
