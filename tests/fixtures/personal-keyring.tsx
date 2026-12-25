import {createRoot} from 'react-dom/client';
import {setToken} from '../../src/client/api';
import {PersonalKeyringPanel,PersonalKeyringUnlock} from '../../src/client/web-passwords/PersonalKeyring';
import {connectInterfaceLanguage, useInterfaceLanguage} from '../../src/client/language';
setToken('fixture');
connectInterfaceLanguage();
function Keychain(){
  useInterfaceLanguage();
  if(location.search.includes('unlockOnly'))return <PersonalKeyringUnlock>
    {(owner,vault)=><span data-testid="unlocked">{owner.owner} · {typeof vault.list}</span>}
  </PersonalKeyringUnlock>;
  return <PersonalKeyringPanel onChanged={async()=>{}}/>;
}
createRoot(document.getElementById('root')!).render(<Keychain/>);
