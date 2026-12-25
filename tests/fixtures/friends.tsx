import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {FriendsWorkspace} from '../../src/client/FriendsWorkspace';
import {FriendRemotePanel} from '../../src/client/FriendRemotePanel';
import {setToken,setAccessMode} from '../../src/client/api';
import '../../src/client/styles.css';
setAccessMode(new URLSearchParams(location.search).has('public')?'public':'local');setToken(sessionStorage.getItem('friend-test-token')??'friend-browser-fixture');
function Fixture(){const [view,setView]=useState('friends');return <main style={{padding:16}}><nav>{['friends','session-a','session-b'].map(v=><button key={v} onClick={()=>setView(v)}>{v}</button>)}</nav>{view==='friends'?<FriendsWorkspace/>:<FriendRemotePanel key={view} source={{kind:'session',id:view,title:view}} expanded/>}</main>;}
createRoot(document.getElementById('root')!).render(<Fixture/>);
