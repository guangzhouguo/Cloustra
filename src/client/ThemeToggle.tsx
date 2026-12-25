import {uiText} from './language';
import {createContext, useContext, useEffect, useId, useLayoutEffect, useState, type ReactNode} from 'react';
import {publishAndroidAppearance} from './android-workspace-view';
import {townSceneries} from './town/town-sceneries';
import {Icon} from './icons';
import {readTownScenery, saveTownScenery, type TownScenery, type InterfaceTheme, applyTheme, readColorPreference, readInterfaceTheme, resolveTheme, saveTheme, subscribeTheme, systemPrefersDark, type ColorPreference, type Theme} from './theme';
import {SetupDialog} from './SetupCenter';
import './chen-appearance.css';
import './interface-theme.css';

const ThemeContext = createContext<{
  scenery: TownScenery; chooseScenery: (scenery:TownScenery)=>void;
  interfaceTheme: InterfaceTheme;
  theme: Theme; preference: ColorPreference;
  chooseColor: (value: ColorPreference) => void;
}>({scenery:'river', chooseScenery:()=>{}, interfaceTheme:'guo', theme:'light', preference:'system', chooseColor:()=>{}});

export function useTownScenery() { return useContext(ThemeContext).scenery; }
export function useInterfaceTheme() { return useContext(ThemeContext).interfaceTheme; }

export function useChenSessionTools() {
  // Embeds without a workspace provider have no floating launcher.
  return useInterfaceTheme()!=='guo';
}

export function ThemeProvider({children}: {children: ReactNode}) {
  const [scenery,setScenery] = useState(readTownScenery);
  const chooseScenery=(next:TownScenery)=>{saveTownScenery(next);setScenery(next);};
  const [preference, setPreference] = useState(readColorPreference);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const theme = resolveTheme(preference, systemDark);
  useLayoutEffect(() => { applyTheme(theme, scenery); }, [theme, scenery]);
  useLayoutEffect(() => { publishAndroidAppearance(preference, scenery); }, [preference, scenery]);
  useEffect(()=>{void window.cloustraWorkspaceBar?.setAppearance?.(readInterfaceTheme(),theme,scenery).catch(()=>{});},[theme,scenery]);
  useEffect(() => {
    const sync: Parameters<typeof subscribeTheme>[0] = change => {
      if (change === 'all') setScenery(readTownScenery());
      if (change === 'all' || change === 'color') setPreference(readColorPreference());
      if (change === 'all' || change === 'system') setSystemDark(systemPrefersDark());
    };
    const unsubscribe = subscribeTheme(sync);
    sync('all');
    return unsubscribe;
  }, []);
  const chooseColor = (next: ColorPreference) => {
    applyTheme(resolveTheme(next, systemDark), scenery);
    saveTheme(next);
    setPreference(next);
  };
  return <ThemeContext.Provider value={{scenery,chooseScenery,interfaceTheme:readInterfaceTheme(),theme, preference, chooseColor}}>{children}</ThemeContext.Provider>;
}

export function AppearanceButton() {
  const [settings,setSettings]=useState(false);
  return <>
    <button type="button" className="theme-toggle" aria-label={uiText('外观设置')} aria-haspopup="dialog" onClick={()=>setSettings(true)}>
      <Icon name="settings" size={18}/><span>{uiText('外观')}</span>
    </button>
    {settings&&<AppearanceDialog onClose={()=>setSettings(false)}/>}
  </>;
}

export function ThemeToggle() {
  const {theme,chooseColor} = useContext(ThemeContext);
  return <>
    <AppearanceButton/>
    <button type="button" className="theme-toggle" aria-label={uiText('夜晚主题')} aria-pressed={theme === 'dark'} title={theme === 'dark' ? uiText('切换到白天主题') : uiText('切换到夜晚主题')} onClick={()=>chooseColor(theme === 'dark' ? 'light' : 'dark')}>
      <Icon name={theme === 'dark' ? 'moon' : 'sun'} size={18}/><span>{theme === 'dark' ? uiText('夜晚') : uiText('白天')}</span>
    </button>
  </>;
}

export function AppearanceDialog({onClose}:{onClose:()=>void}) {
  const {scenery,chooseScenery,preference,chooseColor} = useContext(ThemeContext);
  const group = useId();
  return <SetupDialog title={uiText('外观设置')} onClose={onClose}><div className="design-settings">
    <fieldset className="interface-themes town-scenery-settings"><legend>{uiText('界面主题')}</legend>
      <div className="interface-choices">{townSceneries.map(({id,name,image,detail})=>
        <label key={id} data-palette={id} className="interface-choice" data-selected={scenery===id}>
          <img className="interface-preview" alt="" src={image}/>
          <span className="interface-choice-name">{uiText(name)}</span>
          <input type="radio" name={group} aria-label={uiText(name)} aria-describedby={group+id}
            checked={scenery===id} onChange={()=>chooseScenery(id)}/>
          <small id={group+id}>{uiText(detail)}</small>
        </label>
      )}</div>
    </fieldset>
    <label>{uiText('明暗模式')}<select aria-label={uiText('明暗模式')} value={preference} onChange={event=>chooseColor(event.target.value as ColorPreference)}>
      <option value="system">{uiText('跟随系统')}</option><option value="light">{uiText('白天')}</option><option value="dark">{uiText('夜晚')}</option>
    </select></label>
  </div></SetupDialog>;
}
