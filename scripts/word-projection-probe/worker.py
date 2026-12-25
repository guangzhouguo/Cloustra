"""Only the fixed synthetic test document; no file path accepted from IPC requests."""
import json
from pathlib import Path
import sys
from core import ProjectionStore, ProjectionError
from sample import fixture

directory=Path(sys.argv[1]);directory.mkdir(parents=True,exist_ok=True,mode=0o700)
source=directory/'Word投影测试.docx'
if not source.exists():
    fixture(source)
    source.chmod(0o600)
store=ProjectionStore(source)
for line in sys.stdin:
    request_id=None
    try:
        if len(line)>300000:raise ProjectionError('修改请求过大。',413)
        request=json.loads(line);request_id=request['id']
        if request['action']=='snapshot':value=store.snapshot()
        elif request['action']=='apply':value=store.apply(request['body'])
        else:raise ProjectionError('不支持此实验操作。')
        response={'id':request_id,'value':value}
    except ProjectionError as error:
        response={'id':request_id,'error':str(error),'status':error.status}
    except Exception:
        response={'id':request_id,'error':'Word 测试文件暂时无法处理，请恢复连接后重试。','status':422}
    print(json.dumps(response,ensure_ascii=False,separators=(',',':')),flush=True)
