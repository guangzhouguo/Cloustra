import React from 'react';
import {createRoot} from 'react-dom/client';
import {CredentialVault} from '../../src/client/CredentialVault';
import {setAccessMode,setToken} from '../../src/client/api';
import {LanguagePicker} from '../../src/client/LanguagePicker';
import {useInterfaceLanguage} from '../../src/client/language';
import '../../src/client/styles.css';
setAccessMode(location.search.includes('local')?'local':'public');
setToken('fixture-token');
function Fixture(){
 useInterfaceLanguage();
 return <>{location.search.includes('checkLanguage')&&<LanguagePicker/>}<CredentialVault/></>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
