// Developer-only, loopback demonstration with synthetic files; no public listener.
import express from 'express';
import {createServer} from 'node:http';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {MspaceShares} from '../src/server/mspace-shares.ts';
import {mspaceShareRoutes} from '../src/server/mspace-share-routes.ts';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),dataDir=join(root,'.local/mspace-demo');
const store=new MspaceShares(join(dataDir,'mspace-shares.sqlite'));
const share=store.create({title:'一起完成一个 C 项目',permission:'edit',files:[
 {name:'main.c',bytes:Buffer.from('#include <stdio.h>\n\nint main(void) {\n    printf("Hello, M Space!\\n");\n    return 0;\n}\n')},
 {name:'协作说明.md',bytes:Buffer.from('# 欢迎来到 M 空间\n\n这里的文件是主机提供的共享副本。\n\n你可以直接修改 main.c 并保存；也可以下载连接器，用自己的 Codex 建立独立会话。\n\n文件同步回共享主机，会话记录留在接收者电脑。\n')}
]});
store.close();const routes=mspaceShareRoutes({projectRoot:root,dataDir}),app=express();app.use('/mspace',routes.guests);
app.use((error,req,res,next)=>res.status(error.status??400).json({error:error.message}));
const server=createServer(app);server.listen(0,'127.0.0.1',()=>console.log(`http://127.0.0.1:${server.address().port}/mspace/?space=${share.id}#key=${share.token}`));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{routes.close();process.exit(0);}));
