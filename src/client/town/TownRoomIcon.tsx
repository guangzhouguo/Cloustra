import {useInterfaceTheme} from '../ThemeToggle';
import type {TownBuildingKind} from '../../shared/town-buildings';
import office from './art/room-office.webp';
import research from './art/room-research.webp';
import school from './art/room-school.webp';
import library from './art/room-library.webp';
import archive from './art/room-archive.webp';
import mail from './art/room-post-office.webp';

const roomArt: Record<TownBuildingKind, string> = {
 office, research, school, library, archive, 'post-office': mail,
};

import type {BuildingId} from './town-state';
/** Code-native artwork stays crisp at every device size, with no image requests. */
export function TownRoomIcon({building}:{building:BuildingId}){
 if(useInterfaceTheme()!=='guo'&&Object.hasOwn(roomArt,building)){
  return <img className="town-room-art" src={roomArt[building as TownBuildingKind]} alt="" width="112" height="94" loading="lazy" draggable={false}/>;
 }
 return <svg viewBox="0 0 128 106" aria-hidden="true" className="town-room-art" fill="none">
  <ellipse cx="64" cy="96" rx="46" ry="6" fill="currentColor" opacity=".10"/>
  <path d="M17 34 63 12l48 22v50L65 99 17 80Z" fill="var(--room-wall)"/>
  <path d="m63 12 48 22v50L64 68Z" fill="currentColor" opacity=".13"/>
  <path d="M17 34v46l47-12V12Z" fill="white" opacity=".5"/>
  <path d="m17 80 47-12 47 16-46 15Z" fill="currentColor" opacity=".22"/>
  <path d="M17 80V34l46-22 48 22v50L65 99Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity=".4"/>
  <path d="m29 36 22-10v24L29 59Z" fill="white" stroke="currentColor" strokeWidth="1.5"/>
  <path d="M40 31v23m-11-7 22-9" stroke="currentColor" opacity=".4"/>
  {building==='office'?<>
   <path d="m39 65 34-12 28 11-35 13Z" fill="var(--room-accent)" stroke="currentColor" strokeLinejoin="round"/>
   <path d="M43 67v17m52-17v18M67 77v13" stroke="currentColor" strokeWidth="3"/>
   <path d="m60 44 22 7v17l-22-7Z" fill="currentColor"/><path d="m63 48 16 5v10l-16-5Z" fill="white" opacity=".9"/>
   <path d="m78 27 15 6v15l-15-5Z" fill="white" opacity=".7"/>
  </>:building==='research'?<>
   <path d="m36 68 32-12 33 12-33 13Z" fill="var(--room-accent)" stroke="currentColor"/><path d="M41 70v14m54-13v15" stroke="currentColor" strokeWidth="3"/>
   <path d="M63 38v16l-10 13q-2 6 12 7t14-7L69 54V40" fill="white" stroke="currentColor" strokeWidth="2"/><path d="m57 63-3 5q5 8 23 1l-4-6Z" fill="currentColor" opacity=".5"/><path d="m61 38 11 3" stroke="currentColor" strokeWidth="3"/>
   <circle cx="87" cy="48" r="4" fill="var(--room-accent)"/><path d="m84 40 8 17m-14-9 18 2" stroke="currentColor" opacity=".6"/>
  </>:building==='school'?<>
   <path d="m73 26 28 10v26L73 52Z" fill="currentColor"/><path d="m79 36 15 5m-15 2 9 3" stroke="white" strokeWidth="2"/>
   <path d="m35 69 27-11 29 12-27 11Z" fill="var(--room-accent)" stroke="currentColor"/><path d="M41 72v14m43-13v14" stroke="currentColor" strokeWidth="3"/>
   <path d="m48 64 13-4 7 5 9 1-12 7-6-5Z" fill="white" stroke="currentColor"/>
  </>:building==='library'?<>
   <path d="m72 26 30 10v45L72 70Z" fill="currentColor" opacity=".7"/><path d="m74 48 26 9m-26 8 26 9" stroke="var(--room-wall)" strokeWidth="3"/>
   <path d="m79 32 0 14m7-12v14m8-11v14m-15 2v11m9-8v12m7-10v11" stroke="var(--room-accent)" strokeWidth="4"/>
   <path d="m31 74 18-7 10 5 13 2-20 10-9-6Z" fill="white" stroke="currentColor" strokeLinejoin="round"/>
  </>:<>
   <path d="m60 42 33 11v32L60 74Z" fill="currentColor" opacity=".7"/><path d="m62 52 28 10m-28 1 28 10" stroke="var(--room-wall)" strokeWidth="2"/>
   <path d="m72 49 8 3m-8 8 8 3m-8 7 8 3" stroke="white" strokeWidth="3"/>
   <path d="m28 68 16-6 14 5v15l-16 5-14-5Z" fill="var(--room-accent)" stroke="currentColor"/><path d="m29 69 13 5 16-6m-16 6v12" stroke="currentColor" opacity=".6"/>
  </>}
  <path d="M25 76v-8" stroke="currentColor" strokeWidth="2"/><path d="M25 70q-9-2-6-10 7 1 6 10m0-3q0-10 7-10 3 8-7 10" fill="currentColor" opacity=".7"/>
 </svg>;
}
