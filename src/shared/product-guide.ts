/** Public product vocabulary only. Never put host data, project rules or user
 * memory in this catalogue. IDs are stable across UI languages and providers. */
// A public orientation shared by tool discovery, UW and portable clients.
// Do not enumerate any real accounts, tool grants, host paths or selections.
export const guideInstructions = [
 'Cloustra product glossary (云舱产品词表). Cloustra (云舱) connects projects, sessions and devices. The host (主机) may be remote.',
 'Accounts and keys (账号与密钥) includes Personal keychain (个人密码串). Clarify 账号密钥. Check host unlock (主机解锁) before authorized desktop use. Never ask for secrets.',
 'Mspace, M Space and M空间 mean Magic Space (M 空间), the session file workspace. Verify file, revision, page and edits.',
 'For Cloustra Browser (云舱浏览器), prefer cloustra_browser_open. Link Agent task pages (Agent 任务网页) with the verified App sessionId. If MCP is absent, check for an authorized same-host cloustra-task-browser.mjs CLI. Never silently substitute Computer Use or another browser. Use Background tabs (后台网页) for 接管到本机 or 返回原设备. 返回会话 only changes views. Verify tab availability. Owners complete login.',
 '工具说明不授予权限。Check actual tools and permissions. Reply in the requested language or the language of the question.',
].join(' ');

const browserCommands='For an authorized Cloustra Browser request, look for cloustra_browser_clients and cloustra_browser_open. Use the intended clientId, unique requestId, label, url and verified App sessionId for an Agent task page. Use cloustra_browser_act on that tab, cloustra_browser_request_human for handoff, cloustra_browser_status to check availability and cloustra_browser_close only when authorized. Never guess IDs. If MCP is missing, use only an authorized CLI from a verified Cloustra installation on that host. The developer entry is scripts/cloustra-task-browser.mjs with --data-dir <verified host data directory> and clients or open <JSON>, then --task <id> and read, act, request-human, status or close. Keep task handles private. Respect denials. Report missing access instead of substituting Computer Use or a built-in browser.';
const browserCommandsZh='用户指定云舱浏览器时，优先查找 cloustra_browser_clients 和 cloustra_browser_open。核对客户端，使用唯一请求编号、标题、网址和真实云舱 sessionId 关联 Agent 任务网页。缺少 MCP 时，仅使用同一主机上已有且获授权的 cloustra-task-browser.mjs，先查 clients，再用 open 打开。后续通过 --task <id> 读取、操作、请求接管或核对状态。不可猜测编号、泄露任务凭证、绕过拒绝或自行改用 Computer Use 和内置浏览器。';

type Topic = {
 id:string; name:string; zh:string; aliases:string[]; description:string; zhDescription:string; tools?:string[];
};
const topics:Topic[]=[
 {id:'cloustra',name:'Cloustra',zh:'云舱',aliases:['雲艙','Mac 管家','Mac Butler'],
  zhDescription:'云舱把项目、会话、设备和工具组织在一起。各会话接入的工具可能不同，执行前先核对本次会话的工具列表。',
  description:'The app that organizes projects, devices, sessions and their tools. Codex, ZCode and other agents can have different integrations. Check the current tool list before promising an action.'},
 {id:'tools',name:'Cloustra tools',zh:'云舱工具',aliases:['云舱产品词表','产品词表','云舱介绍数据库','云舱的介绍数据库','云舱工具库','云舱的命令工具','云舱命令工具','云舱自带命令行工具','云舱自带的命令行工具','Cloustra knowledge base','Cloustra command line','Cloustra product database','云舱产品知识库','云舱知识库','云舱的工具','云舱命令','云舱 CLI','云舱的 CLI','云舱命令行工具','云舱的命令行工具','云舱的 MCP','云舱的 MCP 工具','云舱 MCP','云舱 MCP 工具','Cloustra glossary','Cloustra product glossary','Cloustra CLI','Cloustra MCP','Cloustra commands','cloustra_help'],
  zhDescription:'云舱产品词表解释产品功能。MCP 列出本次连接提供的工具，CLI 在指定主机执行命令。使用前先核对权限和实际可用性。浏览器命令和接管流程见“后台网页”。',
  description:'The public glossary explains terms. MCP lists tools for this connection. CLI commands run on the selected host. Check both availability and authorization before acting. See Background tabs for task browser commands and handoff.'},
 {id:'project',name:'Project',zh:'项目',aliases:['項目','projects','proyecto','projet','プロジェクト','프로젝트'],
  zhDescription:'项目把多个会话归在一起，可以指定主机工作目录。操作前核对项目和会话，同名项目的历史可能不同。',
  description:'A workspace that groups sessions and may have a working directory on its host. Identify the specific project and conversation before acting. A common project name does not imply shared history.'},
 {id:'files',name:'Host File Center',zh:'主机文件中心',aliases:['主机文件库','主機文件庫','文件中心','文件库','檔案庫','host file library','file library','file center','ファイルライブラリ'],
  zhDescription:'主机文件中心保存主机上的文件。复制到会话 M 空间后可独立编辑，改动不会自动同步回原文件。',
  description:'The host file library. Creating an independent copy in a session’s M Space lets you edit that copy. Changes to it do not automatically update the library original.'},
 {id:'mspace',name:'Magic Space',zh:'M 空间',aliases:['M Space','文件空间','文件空間','Magic Space Repository','Magic Space 文件库','M空間','M区','M區','魔法空间','魔法空間','Mスペース','M스페이스','espacio mágico','espace magique','magischer raum','espaço mágico'],
  zhDescription:'Mspace 是当前会话的文件工作区，支持预览、批注和版本管理。从主机文件库选择“复制到会话 M 空间”，选定会话后点“复制并打开 M 空间”，核对副本。提供磁盘路径不会自动导入。编辑前请核对文件、版本和页码。',
  description:'The selected session’s file workspace (M Space) supports previews, annotations and versions. From the host library choose 复制到会话 M 空间, select the session, then 复制并打开 M 空间. Verify the copy appears there. A disk path alone does not import a file. For edits follow the supplied file, revision, page and result instructions.'},
 {id:'office',name:'My Office',zh:'我的办公室',aliases:['办公楼','办公中心','Office Center','Office building','办公室','辦公室','office workspace','mi oficina','mon bureau','マイオフィス','내 사무실'],
  zhDescription:'在办公中心或办公楼里查找项目，继续已有会话。注意区分云舱办公室和 Microsoft Office 文档编辑。',
  description:'The app workspace for finding and continuing project sessions. Distinguish this from Microsoft Office document editing.'},
 {id:'town',name:'My Town',zh:'我的城镇',aliases:['我的城鎮','云舱城镇','mi ciudad','ma ville','マイタウン'],
  zhDescription:'云舱首页。在这里可以进入办公室、协作楼等功能。',
  description:'The Cloustra home view with buildings that open features such as My Office and Collaboration.'},
 {id:'collaboration',name:'Collaboration',zh:'协作楼',aliases:['協作樓','collaboration building','协作房间','協作房間','collaboration room'],
  zhDescription:'与其他设备和参与者协作的房间。发送前先确认房间、接收者、任务与授权。加入房间不会获得远程管理权限。',
  description:'Rooms for collaboration with other devices and participants. Confirm the room, recipient and task before sending. A room does not grant remote administration.'},
 {id:'session',name:'Session',zh:'会话',aliases:['Chats','sessions','项目会话','项目与会话','會話','对话线程','聊天记录','聊天記錄','chat thread','sesión','セッション','세션'],
  zhDescription:'项目中的一条对话。原 Agent 对话与 UW 讨论分开保存。只访问用户指定的会话，读取历史不会发送任务。',
  description:'One conversation in a project. Original agent dialogue and UW discussions are separate. Only access the explicitly selected conversation. Reading history does not send a task.',
  tools:['butler_list_sessions','butler_read_session','butler_save_discussion','sessions_list','sessions_read']},
 {id:'uw',name:'UW',zh:'UW 助手',aliases:['Cloustra Assistant','UW助手','UW管家','UW assistant','云舱助手','待处理','待處理','会话交互','會話交互','Chat controls'],
  zhDescription:'处理会话操作和独立讨论。待答问题属于原任务。未经明确要求，不代替用户决定、委派其他 Agent 或保存讨论。',
  description:'Session actions and separate discussions. Pending questions belong to the originating task. Do not submit a user decision, delegate to another agent or save a discussion without an explicit request.'},
 {id:'copilot',name:'Clouie',zh:'小舱',aliases:['小艙','小舱对话','小舱语音','Cloustra Clouie'],
  zhDescription:'云舱内置的文字和语音助手。与小舱对话不会自动向项目会话发送消息，执行前先核对可用操作。',
  description:'The in-app assistant with voice interaction. Distinguish a request made here from a message already submitted to a project session. Check available actions before promising to execute a task.'},
 {id:'devices',name:'Devices',zh:'设备空间',aliases:['设备与连接','My device','Devices and connections','設備空間','设备连接','我的设备','我的設備','设备列表','设备切换','device space','device switcher','mis dispositivos','mes appareils','デバイス','기기 목록'],
  zhDescription:'查看账号设备和选择连接。显示工作区的本机与提供服务的主机可能不同。设备在线并不代表特定会话已连接。',
  description:'The account device list and connection picker. The local device displays the workspace. A selected remote host can supply its services. Account presence alone does not prove a particular session is connected.'},
 {id:'brain',name:'Host',zh:'主机',aliases:['章鱼大脑','Octopus Brain','云脑','主機','章魚大腦','主脑','主腦','大脑','大腦','默认主机','默認主機','main brain','primary host','default host','cerebro principal','hôte principal','メインホスト','기본 호스트'],
  zhDescription:'账号指定的主机，可能与本机、当前工作区主机和模型服务提供方不同。只根据获授权的信息确认设备别名。',
  description:'The designated main host for an account. It may be different from the local device, selected workspace host and model provider. Resolve device nicknames from authorized data only.'},
 {id:'quota',name:'Quota pool',zh:'额度池',aliases:['模型账号与额度','Model accounts and quotas','账户与额度','Accounts and Limits','額度池','主机额度','host quota','主脑额度','主腦額度','本机额度','共享额度','群聊额度','local quota','brain quota','shared quota'],
  zhDescription:'模型用量的来源。本机、主机和群聊额度各有使用条件。选择额度不会获取密钥或转移项目文件。',
  description:'The selected source of model usage. Local, main-host and shared group capacity have different access rules. Selecting a source does not reveal an account key or transfer project files.'},
 {id:'account-keys',name:'Account keys',zh:'账号密钥',aliases:['account key','帐号密钥','账户密钥','帳號密鑰','帳戶密鑰','帳號金鑰','賬號密鑰','帐号秘钥','帐户密钥','账号秘钥','アカウントキー','계정 키','clave de cuenta','clé de compte'],
  zhDescription:'请区分已保存的登录或 SSH 凭据、模型 API 密钥和加密收信密钥。含义不清时只问用途，切勿索要密钥。',
  description:'Clarify the intended operation if unclear. A saved sign-in or SSH credential, a model provider API key and an account encryption key are distinct. Ask which purpose the user means, never for the key itself.'},
 {id:'vault',name:'Accounts and keys',zh:'账号与密钥',aliases:['账号和密钥','账户与密钥','帳號與密鑰','帳號與金鑰','帐号与密钥','Accounts & keys','Passwords and credentials','密码与凭据','密码与凭证','个人密码串','Personal keychain','SSH 密码','SSH password','SSH 登录','SSH 账号','SSH 代用','服务凭据','Linux sudo','凭据目录','密碼與憑據','密碼與憑證','凭据管理','凭据库','密码串','密码库','网页密码','SSH 凭据','SSH 凭证','主脑凭据','passwords & credentials','credentials','credential vault','password vault','SSH credential','パスワードと認証情報','자격 증명','credenciales','identifiants','anmeldedaten','credenciais'],
  zhDescription:'在桌面端或移动端“我”中打开“账号与密钥”。由本人私下解锁个人密码串，核对“给 Agent 使用”“收回”和使用记录。仅在获授权后查询，并按用途匹配唯一启用的目标。按要求申请审批，只执行本会话已获批准的请求。拒绝或结果不明时停止。查询失败不代表未保存。网页代填和主机解锁需分别检查。',
  description:'Open Accounts and keys on desktop or from 我 on mobile. The owner unlocks Personal keychain (个人密码串) privately. Check 给 Agent 使用 or 收回 and 使用记录. For an authorized SSH or supported service task, list current credentials, match one enabled target by purpose and follow its listed operation. If approval is required, request it for this session and execute only the approved request. Stop on denial or uncertain execution. A failed lookup does not mean no records exist. Website autofill and host unlock have separate checks.',
  tools:['butler_credentials_list','butler_ssh_run','butler_credential_request','butler_credential_execute','butler_sudo_run','butler_mac_request','butler_mac_status']},
 {id:'host-unlock',name:'Host unlock',zh:'主机解锁',aliases:['主脑解锁','主機鎖屏','解锁本机','助手自动解锁','解鎖主機','Unlocking the host device','cloustra-host-unlock','主機解鎖','解锁主机','解锁电脑','解锁这台电脑','唤醒电脑','唤醒主机','Agent 解锁','助手解锁','解锁 Mac','解锁这台 Mac','Mac 锁屏','unlock the host','unlock the Mac','wake the Mac','unlock my Mac','unlock the desktop'],
  zhDescription:'操作已登录桌面前按主机解锁指引核对实际主机、锁屏状态和授权。终端、文件和接口任务无需解锁。仅在已锁屏且条件具备时调用一次本机封装并复核。状态不明、超时、被拒、刚开机或需本人验证时停止，不模拟输入或盲目重试。桌面解锁不会解锁个人密码串。',
  description:'For authorized work requiring the logged-in desktop, follow the installed host unlock skill (cloustra-host-unlock on Mac) before UI interaction. Skip for terminal, file and API work. Check the actual host and screen state, permissions and setup. If unlocked, continue. Only when locked and ready, use the enabled local wrapper once and verify unlocked. Stop on unknown state, timeout, denial, first boot or required personal authentication. Never simulate typing or retry uncertain input. Unlocking the desktop does not unlock the personal keychain.',
  tools:['butler_credentials_list','butler_host_unlock']},
 {id:'web-login',name:'Website autofill',zh:'网页代填',aliases:['网站代填','代填网站账号','代填登录','自动填充密码','网页自动填充','website login','password autofill','websiteLogin'],
  zhDescription:'本人要求时，可信设备可在原任务网页代填已保存的登录信息。核对原会话和完整 HTTPS 来源（含端口）。只自动代填唯一匹配且已授权的账号。网站账号与主机凭据分开，由本人提交并完成验证。代填回执不代表已登录。',
  description:'A trusted device can fill a saved website login on the original task tab at the owner’s request. Check the original session and exact HTTPS origin (including port). Only one authorized matching account may be filled automatically. Website entries are separate from the host credential list. Hand back to the owner for submission and verification. A fill receipt does not establish sign-in.',
  tools:['cloustra_browser_act','cloustra_browser_status','cloustra_browser_request_login','cloustra_browser_login_status']},
 {id:'inbox-keys',name:'Encrypted inbox',zh:'账号加密收信',aliases:['Account encryption for messages','收信密钥','收信密鑰','收信备份','收信備份','账号加密密钥','账户加密密钥','inbox key','inbox backup','account encryption key'],
  zhDescription:'加密收信使用的账号密钥。备份用于恢复历史收信密钥，不含聊天记录。只在可信导入或导出界面操作，不把口令发到会话。',
  description:'The account keys used for encrypted inbox messages. The inbox backup restores historical receiving keys. It does not contain chat history. Use the account’s trusted import or export UI and keep passphrases out of chat.'},
 {id:'model-key',name:'Model API key',zh:'模型密钥',aliases:['云舱模型','Cloustra model','模型服务','Model services','模型 API 密钥','模型 API Key','API key','API keys','provider API key','API密钥','API密鑰','API秘钥','模型密鑰','模型连接','模型连接密钥','model connection','provider key','APIキー','API 키','clave API','clé API'],
  zhDescription:'在“设置 → 云舱模型”中配置。主机保存密钥并需保持在线，同一账号获授权的设备可以使用。大部分云舱应用无需配置模型。不要把密钥放入消息、工具参数或文件。',
  description:'Open Settings → Cloustra model (设置 → 云舱模型). Save once for authorized devices on the same account. The host keeps the key and must be online. Most apps work without it. Keep the value out of messages, tools and files.'},
 {id:'browser',name:'Background tabs',zh:'后台网页',aliases:['云舱浏览器工具','云舱浏览器 MCP','Agent task web page','打开云舱的浏览器','云舱的浏览器','Agent 任务网页','Agent 任务页','Agent task page','Agent task pages','Agent task tab','任务网页','cloustra-task-browser.mjs','cloustra-task-browser','打开云舱浏览器','云舱浏览器','雲艙瀏覽器','Cloustra Browser','接管到本机','接手登录','返回原设备','返回原設備','返回会话','返回原会话','回到会话','接管页面','网页返回','Move here','Back to chat','Take over sign-in','Return to original device','Send tab to device','交还给 Agent','交還給 Agent','後台網頁','后台标签页','接管网页','网页接管','交还网页','交还Agent','交还 Agent','交還 Agent','返回原所属','background pages','browser handoff','return to agent','pestañas en segundo plano','onglets en arrière-plan','バックグラウンドタブ'],
  zhDescription:'后台网页按网络主机分组，主机可能与当前设备不同。通过“接管到本机”或“发送到”转移网页，通过“返回原设备”交还。“返回会话”仅切换视图。交还 Agent 前检查原网页是否可用。登录和验证由本人完成，网页可用不代表已登录。'+browserCommandsZh,
  description:'Cloustra Browser (云舱浏览器) lists tabs by network host, which can differ from the display device. Link an authorized task tab to its originating session. In 后台网页 choose 接管到本机 to take over or 发送到 to transfer. On a moved tab choose 返回原设备 to hand it back. On the same device 返回会话 only changes the view. For 交还 Agent, verify that the original tab is available to the requesting agent. Availability alone never proves sign-in. The owner completes verification on the site. '+browserCommands,
  tools:['cloustra_browser_clients','cloustra_browser_open','cloustra_browser_act','cloustra_browser_request_human','cloustra_browser_status','cloustra_browser_close']},
 {id:'antenna',name:'Antenna',zh:'触角',aliases:['天线','天線','觸角','会话投递','发送到会话','send to session'],
  zhDescription:'在获授权的设备之间连接指定会话。先核实设备和会话，发送结果不明时核对原请求回执。仅查询不会发送任务。',
  description:'Connects explicitly selected sessions for authorized tasks. Confirm the target and use the original request receipt for uncertain delivery. Never send based solely on a lookup.',
  tools:['antenna_devices','antenna_list','antenna_settings','antenna_configure','antenna_read','antenna_send','antenna_stop']},
 {id:'connection',name:'Connection mode',zh:'连接方式',aliases:['功能状态','Feature status','应用连接与功能状态','App connections and feature status','Connection method','直连','直連','云端连接','雲端連接','direct connection','cloud connection','conexión directa','connexion directe','直接接続'],
  zhDescription:'功能状态显示应用连接情况。另行核对实际主机和本次会话的工具。云端与直连是网络路径，设备归属、授权和模型选择单独管理。切换路径后不要重复提交结果不明的操作。',
  description:'Feature status reports app connections. Verify the selected host and available tools separately. Cloud and direct are network routes. Device ownership, authorization and the selected model are separate. Verify the actual route and do not retry an uncertain operation just because the route changed.'},
 {id:'file-sync',name:'File sync',zh:'文件同步',aliases:['同步文件','同步冲突','文件同步冲突','file synchronization'],
  zhDescription:'在文件中心打开文件同步，确认来源、目标和方向，检查冲突及同步结果。复制到会话 M 空间是另一项操作。',
  description:'Open File Center and choose 文件同步. Check the source, destination and direction of the rule. Review conflicts and verify the destination after synchronization. Copying into a session’s M Space is a separate operation.'},
 {id:'meetings',name:'Cloustra Meetings',zh:'云舱会议',aliases:['视频会议','会议号','快速会议','加入会议','join a meeting'],
  zhDescription:'在云舱会议发起快速会议或用会议号加入。核对房间与设备权限，确认参与者能看到或听到目标内容。共享屏幕需单独操作。',
  description:'Open 云舱会议 to start a quick meeting or join by meeting number. Check the intended room and device permissions. Confirm participants can see or hear the intended stream. Screen sharing is a separate choice.'},
 {id:'messages',name:'Messages and friends',zh:'消息与好友',aliases:['好友申请','云舱消息','云舱好友','friend requests'],
  zhDescription:'在消息与好友中与个人和群组对话。获授权后发送前核对接收者和原回执。这里的聊天与项目会话、委派给 Agent 的任务分别管理。',
  description:'Open 消息与好友 for conversations with people and groups. Check the recipient and original delivery status before any authorized send. A chat here is separate from a project session or a task delegated to an agent.'},
 {id:'mail',tools:['butler_mail_accounts','butler_mail_folders','butler_mail_messages','butler_mail_read','butler_mail_drafts','butler_mail_save_draft','butler_mail_import_attachment'],name:'Mail',zh:'邮箱',aliases:['云舱邮箱','电子邮箱','mailbox','Cloustra Mail'],
  zhDescription:'在邮箱中核对账号、文件夹和目标邮件。邮箱与账号加密消息、登录地址分别管理。阅读邮件不会发送邮件。',
  description:'Open 邮箱 for email. Check the selected mailbox, folder and intended recipient. Distinguish email from encrypted account messages and from a sign-in address. Reading a message never authorizes sending one.'},
];

// Eager clients see this directory even if their model does not first call a
// lookup. Build it from the same labels as the UI and keep it free of host data.
const directory=topics.map(t=>t.name+' ('+t.zh+')').join(', ');
export const discoverGuide=guideInstructions+' 遇到云舱功能或工具，先按英中文名称查询。For Cloustra questions, use cloustra_help with just the feature or command name in English or Chinese. Use its definition before searching files or the web. Check available tools before acting. '+directory;

export const guideTool={
 name:'cloustra_help',
 description:'Look up public Cloustra features and commands. Omit query for the index. '+discoverGuide,
 inputSchema:{type:'object',properties:{query:{type:'string',maxLength:256}},additionalProperties:false},
 annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},
};

// Separate scripts can touch ("打开M Space吧"). Latin identifiers must still
// respect word boundaries, so "sessionStorage" is never a Session match.
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s_‐‑‒–—-]+/gu,' ').trim();
// A tool may be relevant to several procedures. Look up its primary topic
// by name, while retaining every applicable procedure's scoped tool list.
const toolOwners=new Map<string,Topic>();
for(const topic of topics)for(const name of topic.tools??[]){
 if(!toolOwners.has(name)||topic.id==='browser')toolOwners.set(name,topic);
}
const terms=topics.flatMap(topic=>{
 const names=(topic.tools??[]).filter(name=>toolOwners.get(name)===topic);
 return [...new Set([topic.name,topic.zh,...topic.aliases,...names].map(normalize))].map(term=>{
  const escaped=term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/([a-z])(?=[\p{Script=Han}\p{Script=Katakana}\p{Script=Hangul}])/gu,'$1 ').replace(/ /g,' *');
  const word=/[\p{Script=Latin}\p{N}]/u;
  const edge='[\\p{Script=Latin}\\p{N}]';
  const pattern=(word.test(term[0])?'(?<!'+edge+')':'')+escaped+(word.test(term.at(-1)!)?'(?!'+edge+')':'');
  // Every occurrence matters. The first 主脑 may be part of 主脑额度.
  return {topic,term,pattern:new RegExp(pattern,'gu')};
 });
});

// Standalone menu queries are meaningful. In a sentence these words also
// describe everyday things, and should not add unsolicited UW instructions.
const ambiguous=new Set(['主机','主機','host','办公室','辦公室','大脑','大腦','天线','天線','antenna','触角','觸角','待处理','待處理','邮箱','mail','api key','api keys','api密钥','api秘钥','api密鑰','apiキー','api 키','clave api','clé api']);
const productCue=/云舱|雲艙|\bcloustra\b|\bclouie\b|\buw\b|会话|會話|主脑|主腦|设备空间|m *空[间間]|小舱/u;
function relevant(term:string,topic:Topic,text:string){
 if(text===term||!ambiguous.has(term))return true;
 if(topic.id==='model-key')return /模型|\b(model|provider|openai|deepseek|anthropic)\b/u.test(text);
 if(productCue.test(text))return true;
 if(topic.id==='office')return /切回办公室|进入办公室|打开办公室|办公楼/u.test(text);
 if(topic.id==='mail')return /收件箱|发件箱|邮箱设置|打开邮箱|添加邮箱|\bopen mail\b/u.test(text);
 return false;
}
const topicLimit=5;
function matchTopics(query:string) {
 const text=normalize(query);
 if(!text)return [];
 const exact=topics.find(topic=>topic.id===query.trim().toLowerCase());
 if(exact)return [exact];
 const hits=terms.flatMap(({topic,term,pattern})=>{
  if(!relevant(term,topic,text))return [];
  return Array.from(text.matchAll(pattern),m=>({topic,at:m.index,end:m.index+m[0].length}));
 }).sort((a,b)=>a.at-b.at||b.end-a.end);
 const result=new Map<Topic,number>();
 let until=0;
 for(const {topic,at,end} of hits){
  if(at<until)continue;
  result.set(topic,at);
  until=end;
 }
 // Keep a bounded selection. Prioritize specific requests near the end
 // over broad context already covered by the common instructions.
 const selected=[...result.keys()];
 if(selected.length<=topicLimit)return selected;
 const broad=new Set(['cloustra','project','session','office','town']);
 const priority=(t:Topic)=>Number(!broad.has(t.id));
 const ranked=selected.slice().sort((a,b)=>priority(b)-priority(a)||result.get(b)!-result.get(a)!);
 const keep=new Set(ranked.slice(0,topicLimit));
 return selected.filter(t=>keep.has(t));
}

export function productHelp(input:unknown,available:ReadonlyArray<{name:string}>=[]){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='query'))throw Error('Expected a product term only.');
 const {query=''}=input as {query?:unknown};
 if(typeof query!=='string'||query.length>256)throw Error('Expected a product term of up to 256 characters.');
 const matches=matchTopics(query);
 const registered=new Set(available.map(t=>t.name));
 const applicable=(topic:Topic)=>topic.id==='tools'?[...toolOwners.keys()]:topic.tools??[];
 return {instructions:guideInstructions,
  topics:matches.map(topic=>{
   return {...publicTopic(topic),tools:applicable(topic).filter(name=>registered.has(name))};
  }),
  ...matches.length?{}:{index:topics.map(({id,name,zh})=>({id,name,zh}))}};
}

function publicTopic({id,name,zh,description,zhDescription}:Topic){
 return {id,name,zh,description,zhDescription};
}

/** Resolve only literal catalogue IDs in an internal handoff. */
export function sessionTopicsById(ids:readonly string[]){
 return [...new Set(ids.slice(0,topicLimit))].flatMap(id=>{
  const topic=topics.find(t=>t.id===id);
  return topic?[publicTopic(topic)]:[];
 });
}

/** For every agent the current request selects static definitions. A name
 * found in historical dialogue cannot change the focus of a later task. */
export function sessionTopics(text:string){
 // Pasted logs often precede the actual question. Bound the scan at both
 // ends and keep an explicit break so fragments cannot form a new term.
 const sample=text.length>8192?text.slice(0,4096)+' … '+text.slice(-4096):text;
 return matchTopics(sample).map(publicTopic);
}

/** Only the public descriptions. The original question stays with its caller. */
export function sessionGuideText(topics:ReturnType<typeof sessionTopics>,instructions=guideInstructions){
 return [instructions,...topics.map(t=>t.name+' ('+t.zh+') — '+t.description+'\n'+t.zhDescription)].join('\n');
}

// Compatibility for existing UW and Clouie integrations.
export const uwGuide=sessionTopics;

/** Plain reference for clients that cannot load local tools. */
export function portableProductGuide(basicsOnly=false,language:'en'|'zh-CN'='en'){
 const basics=new Set(['vault','host-unlock','web-login','mspace','browser']);
 const entries=basicsOnly?topics.filter(t=>basics.has(t.id)):topics;
 const zh=language==='zh-CN';
 const title=zh?(basicsOnly?'云舱会话基础说明':'云舱产品词表'):(basicsOnly?'Cloustra session essentials':'Cloustra product glossary');
 const introduction=zh?'云舱连接项目、会话和设备。主机可以与本机不同。Mspace 是当前会话的文件空间。操作前先核对目标、工具和授权。请用用户指定的语言或提问语言回答。':guideInstructions;
 return ['# '+title,introduction,
  ...entries.map(t=>'## '+t.name+' ('+t.zh+')\n\n'+(zh?t.zhDescription:t.description))].join('\n\n')+'\n';
}
