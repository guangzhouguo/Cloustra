export const phoneDeskStyle=`
*{box-sizing:border-box} [hidden]{display:none!important}
:root{color-scheme:light dark;--paper:light-dark(#fff,#192221);--side:light-dark(#f5f7f6,#141c1b);--ink:light-dark(#182923,#e8f4ef);--sub:light-dark(#526a61,#b2c6bc);--line:light-dark(#dbe5df,#34443e);--green:light-dark(#106148,#90e4c4);--mint:light-dark(#e0f3ea,#234137);--warning:light-dark(#934e14,#f5bd7c);--pad:clamp(18px,4vw,60px)}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.6 system-ui,"Noto Sans CJK SC","Microsoft YaHei",sans-serif;display:flex;flex-direction:column;height:100vh;height:100dvh}
svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round;flex:none}
.logo{width:30px;height:30px;color:var(--green);stroke:none}
h1,h2,h3,p{margin:0;font-weight:inherit;overflow-wrap:anywhere} h1{font-size:16px;font-weight:600;min-width:0;text-overflow:ellipsis;overflow:hidden;white-space:nowrap} h2,h3{font-size:19px;font-weight:600;line-height:1.4}h2{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button,select,input,textarea{font:inherit;color:inherit;min-width:0;border:none;background:transparent}
button,select{cursor:pointer}button{border-radius:10px;padding:9px 13px;display:flex;align-items:center;justify-content:center;gap:9px;font-size:14px}
button:hover:enabled{background:var(--mint);color:var(--green)}
button:disabled,select:disabled{opacity:.52;cursor:default}
button[aria-current="page"]{background:var(--mint);color:var(--green);font-weight:600}
header,#title,footer,label,#tools,.row{display:flex;align-items:center;gap:10px}
header{padding:11px 22px;border-bottom:1px solid var(--line);flex:none}
header b{font-size:17px;white-space:nowrap}.crumb,small,#intro,#flow,#info{color:var(--sub);font-size:13px}
.crumb,#presence,#badge,#steps{flex:none;white-space:nowrap}#presence.online,#badge.ok{color:var(--green)}
#presence.online:before{content:"";display:inline-block;width:7px;height:7px;background:#29ae7b;border-radius:50%;margin:0 6px 1px 2px}
.workspace{flex:1;min-height:0;display:grid;grid-template-columns:clamp(185px,20%,245px) minmax(0,1fr)}
aside{padding:20px 13px 12px;background:var(--side);border-right:1px solid var(--line);display:flex;flex-direction:column;gap:17px;overflow:auto}
#new,#examples button,#refresh,.row button,#actions button{background:var(--paper);color:var(--green);border:1px solid var(--line)}
#new{font-weight:550}nav{display:grid;gap:4px}nav button,#hold,#shortcuts button{justify-content:flex-start;text-align:left}
#recent{border-top:1px solid var(--line);padding-top:15px}#recent small{padding-left:13px}
#shortcuts{margin-top:6px}#shortcuts button{width:100%;font-size:13px;color:var(--sub);display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#shortcuts button[aria-current=true]{color:var(--ink);font-weight:600}
#hold{margin-top:auto;color:var(--sub);font-size:13px}
main{min-width:0;min-height:0;display:flex;flex-direction:column;width:min(100%,1060px);margin:0 auto;padding:0 var(--pad)}
#title{padding:19px 0 12px;min-height:63px}#steps{margin-left:auto;font-size:13px;color:var(--sub);padding:6px 2px}
#badge:not(:empty){border-radius:14px;padding:2px 9px;background:var(--side);color:var(--warning);font-size:12px}#badge.ok:not(:empty){background:var(--mint);color:var(--green)}
#info:not(:empty),#error:not(:empty){margin:0 0 10px;padding:9px 12px;background:var(--side);border-radius:10px;overflow-wrap:anywhere}#error{color:var(--warning);font-size:14px}
section{flex:1;min-height:0;overflow:auto;padding-bottom:18px}
#chat{display:flex;flex-direction:column;padding-bottom:22px}
#history{flex:1;min-height:130px;overflow:auto;display:flex;flex-direction:column;padding:12px 0 20px}
#flow{white-space:pre-line;overflow:auto;max-height:32%;padding:11px 16px;background:var(--side);border-radius:10px}
#prompts{margin:auto;display:grid;justify-items:center;gap:15px;text-align:center}
#prompts .logo{width:49px;height:49px}
#examples,#actions{display:flex;flex-wrap:wrap;gap:8px}#examples{justify-content:center;max-width:510px}
article{display:flex;flex-direction:column;gap:24px}
#user,#reply{white-space:pre-wrap}#user{align-self:flex-end;max-width:88%;background:var(--mint);padding:11px 16px;border-radius:15px 15px 4px 15px}
.answer{display:grid;gap:12px;grid-template-columns:30px minmax(0,1fr)}#reply{line-height:1.8}
#actions:not(:empty),#result:not(:empty){margin-top:14px}
#result:not(:empty){border:1px solid var(--line);border-radius:14px;overflow:hidden}
.route{display:grid;grid-template-columns:1fr auto 1fr;gap:10px;align-items:center;text-align:center;padding:23px 14px;background:linear-gradient(165deg,var(--paper),var(--mint));overflow-wrap:anywhere}
.route b{font-size:clamp(17px,2vw,24px);font-weight:600}.route strong{font-size:15px;color:var(--green)}
.route strong:after{display:block;content:"⟶";font-size:21px}
#actions select{padding:6px 9px;max-width:min(225px,100%);border:1px solid var(--line);border-radius:10px}
#actions button[data-run]{background:var(--green);color:var(--paper)}
#result p{padding:11px 16px}#result p+p{border-top:1px solid var(--line)}
#result p:first-child{background:linear-gradient(150deg,var(--side),var(--mint));font-weight:550}
form{border:1px solid var(--line);border-radius:16px;padding:12px 14px 10px;box-shadow:0 3px 14px #112b2310}
form:focus-within{border-color:var(--green)}
textarea{width:100%;resize:vertical;max-height:24vh;min-height:40px;padding:0}
footer{justify-content:space-between}footer label{color:var(--sub);font-size:13px;min-width:0}
footer button{border-radius:50%;background:var(--green);color:var(--paper);width:36px;height:36px;flex:none}
footer button svg{width:21px;height:21px;stroke-width:2}
select option{color:var(--ink);background:var(--paper)}
#tools{margin:6px 0 13px}input,.row select{border:1px solid var(--line);padding:8px 11px;border-radius:10px;background:var(--paper)}
input{flex:1}#intro{margin:6px 0 14px;line-height:1.8}
.row{border-top:1px solid var(--line);padding:15px 0;flex-wrap:wrap;gap:8px}
.row div{display:grid;min-width:0;flex:1 1 165px;overflow-wrap:anywhere}
.row b{font-weight:550}.row button,.row select,#actions button{font-size:13px;padding:7px 11px}
.row select{max-width:100%}
#records button{width:100%;justify-content:flex-start;align-items:flex-start;text-align:left;flex-direction:column;gap:4px;padding:13px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
#records button span{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media(max-width:670px){
 :root{--pad:14px}header{padding:9px 13px;gap:7px}.crumb,header b,#recent{display:none}
 .workspace{display:flex;flex-direction:column}
 aside{padding:6px;flex:none;display:flex;flex-direction:row;gap:3px;align-items:center;border:0;border-bottom:1px solid var(--line)}
 #hold,#new{margin:0;padding:7px 5px;font-size:12px}#new svg{display:none}
 nav{display:flex;gap:2px;flex:1;justify-content:space-around}
 nav button{flex-direction:column;gap:3px;font-size:12px;padding:5px}
 main{flex:1}#title{min-height:52px;gap:6px;padding:12px 0}h2{font-size:16px}
 #steps{gap:3px;font-size:12px}#steps svg{display:none}
 .answer{display:block}.answer .logo{display:none}#chat{padding-bottom:12px}
 textarea{font-size:16px}#presence{font-size:12px}#hold{max-width:42px}
}
@media(max-width:398px){nav button{font-size:11px;padding:4px 1px}#hold,#new{padding:4px 2px;max-width:38px;font-size:11px}}
`;
