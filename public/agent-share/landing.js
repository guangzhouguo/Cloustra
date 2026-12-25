const viewText=(window.localizeShareShell??(()=>zh=>zh))({
  "接收共享 agent": "Accept a shared agent",
  "云舱 · 邀请接入": "Cloustra · Invitation",
  "使用对方的 agent，操作自己的文件": "Use a shared agent with your own files",
  "由提供方已登录的 Codex 思考，使用提供方的会员用量；你的电脑只执行你允许的操作。": "The provider’s signed-in Codex uses their quota. Your computer only performs actions you allow.",
  "正在读取邀请…": "Loading invitation…",
  "1. 下载轻量连接器和邀请": "1. Download the connector and invitation",
  "需要 Node.js 22.22 或更新版本。你的电脑无需登录 Codex，也无需模型 API 密钥。": "Requires Node.js 22.22 or newer. You don’t need a Codex login or model API key on this computer.",
  "下载连接器": "Download connector",
  "下载邀请文件": "Download invitation",
  "给任意 agent 的接入说明": "Connection instructions for any agent",
  "2. 选择你的文件夹": "2. Choose your folder",
  "将下面最后一个路径换成你允许操作的目录，再在终端运行。也可把接入说明交给 Codex、ZCode 等已有 agent，让它协助启动。": "Replace the last path with a folder you authorize, then run the command in Terminal. You can also give the instructions to an agent such as Codex or ZCode.",
  "node \"$HOME/Downloads/executor.mjs\" --invite \"$HOME/Downloads/butler-invite.json\" --folder \"/你允许操作的文件夹\"": "node \"$HOME/Downloads/executor.mjs\" --invite \"$HOME/Downloads/butler-invite.json\" --folder \"/your/authorized/folder\"",
  "连接器会给出一个本地地址。打开后，左侧聊天，右侧查看文件和确认操作。": "Open the local address from the connector. Chat on the left and review files and actions on the right.",
  "你保留操作控制": "You control access",
  "普通文件读取限于你选定的目录，写入先由你确认。": "Regular file reads are limited to your chosen folder. Writes require confirmation.",
  "运行 Word、Python 或其他软件需要开启命令权限，并逐条确认；这些命令具有你账户的系统权限。": "Running Word, Python or other software requires command access and individual confirmation. Commands run with your account’s system permissions.",
  "文件内容、请求、命令与结果会发给提供方及模型服务。聊天记录、回执和文件备份留在你的电脑。": "Files, requests, commands and results are sent to the provider and model service. Chats, receipts and backups stay on your computer.",
  "提供方可撤销邀请；关闭连接器或断线后停止执行。提供方主机需要在线。": "The provider can revoke the invitation. Closing the connector or disconnecting stops execution. The provider’s host must stay online.",
  "试验版 · 邀请仅连接一个执行器。任务和 token 上限是云舱内部限制，不代表官方会员额度转让或精确比例。": "Beta · Each invitation is for one executor. Task and token limits are internal to Cloustra and do not transfer subscription quota or represent an exact conversion."
});
const $=id=>document.getElementById(id),url=new URL(location.href),id=url.searchParams.get('invite'),key=new URLSearchParams(url.hash.slice(1)).get('key')??sessionStorage.getItem('agent-invite-'+id);if(key)sessionStorage.setItem('agent-invite-'+id,key);url.hash='key='+key;const original=url.href;
history.replaceState(null,'',url.pathname+url.search);const base=new URL('./',original);
const download=(name,text,type='text/plain')=>{const object=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=object;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(object),1000);};
try{
 if(!/^[a-f0-9-]{36}$/.test(id??'')||!/^[a-f0-9]{64}$/.test(key??''))throw Error(viewText('请通过提供方发来的完整邀请链接打开。',"Open the full invitation link from the provider."));
 const response=await fetch(new URL('api/'+id+'/invite',base),{headers:{'X-Agent-Invite':key}}),invite=await response.json();if(!response.ok)throw Error(invite.error??viewText('邀请不可用。',"Invitation unavailable."));
 $('title').textContent=invite.title;$('status').textContent=viewText('有效至 ',"Valid until ")+new Date(invite.expiresAt).toLocaleString()+viewText(' · 最多 '," · Up to ")+invite.maxTurns+viewText(' 个任务'," tasks")+(invite.paired?viewText(' · 已连接过执行器，请在原目录继续使用。'," · Already connected. Continue in the original folder."):'');
 $('invite').disabled=false;$('access').disabled=false;$('invite').onclick=()=>download('butler-invite.json',JSON.stringify({version:1,url:original},null,2),'application/json');
 $('access').onclick=()=>download('agent-access.txt',`共享 agent 接入说明（供 Codex、ZCode 或其他 agent 阅读）\n\n用户要使用提供方的 Codex 思考；本机只运行执行器。\n邀请链接：${original}\n连接器下载：${new URL('executor.mjs',base).href}\n\n1. 向当前电脑的用户确认允许操作的本地目录。说明文件内容、命令和结果将发给提供方及模型服务。\n2. 检查 Node.js 版本，要求 22.22 或更新版本。只从上述 HTTPS 地址下载 executor.mjs，先让用户了解它会创建本地执行器。不要索要或复制任何会员登录信息。\n3. 将 {"version":1,"url":${JSON.stringify(original)}} 保存为本地 butler-invite.json，并限制文件权限。\n4. 用本机 Node 启动：node executor.mjs --invite butler-invite.json --folder 用户选定目录。参数应作为独立 argv 传入。\n5. 打开程序输出的 127.0.0.1 本地地址。后续用户在这个页面聊天，由提供方 agent 决策。当前 harness 完成启动协助后即可停止，不必继续调用自己的模型。\n6. 写入由本地用户确认；通用命令默认关闭，开启后仍需逐条确认，具有本机用户权限。不可自动代替用户批准。关闭进程会停止待执行操作。\n\n文件原件和聊天记录在本机。提供方临时模型上下文会因断线或重启而结束，本地聊天记录仍保留。此文件包含私有邀请凭据，只交给预期接收者。\n`);
}catch(e){$('status').textContent=viewText('邀请暂不可用',"Invitation temporarily unavailable");$('error').textContent=e.message;}
