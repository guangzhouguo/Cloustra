import type {TownBuildingKind} from '../../shared/town-buildings';
import './OfficeRoomArt.css';

const scenes = ['ocean', 'sage', 'honey', 'iris', 'teal', 'rose'] as const;

/** Each map owns one set of vector symbols, shared by all its room cards. */
export function OfficeRoomArtDefs({prefix}: {prefix: string}) {
 return (
  <svg className="office-room-art-defs" aria-hidden="true" width="0" height="0">
   <defs>
    <g id={`${prefix}-base`}>
     <ellipse cx="149" cy="139" rx="102" ry="7" fill="var(--desk-edge)" opacity=".14" stroke="none"/>
     <ellipse cx="149" cy="146" rx="39" ry="4" fill="var(--desk-edge)" opacity=".11" stroke="none"/>
     <path d="M64 96h8l-1 42h-7zM226 96h8v42h-7z" fill="var(--desk-wood)"/>
     <path d="M72 102h155v7H72z" fill="var(--desk-woodside)"/>
     <rect x="184" y="98" width="36" height="38" rx="3.5" fill="var(--desk-ivory)"/>
     <path d="M185 116h34m-21-8h8m-8 16h8" fill="none"/>
     <path d="M60 91h178l5 4-2 6H57l-2-6Z" fill="var(--desk-woodside)"/>
     <rect x="55" y="89" width="188" height="8" rx="3.5" fill="var(--desk-wood)"/>
     <path d="M60 91.5h178" stroke="var(--desk-ivory)" opacity=".65" strokeWidth="1.7"/>
    </g>
    <g id={`${prefix}-chair`}>
     <path d="M147 118h6v17h-6z" fill="var(--desk-smoke)"/>
     <path d="M130 141v-3l20-5 20 5v3M150 135v7" fill="none" strokeWidth="3"/>
     <g fill="var(--desk-ink)"><circle cx="130" cy="142" r="2.6"/><circle cx="170" cy="142" r="2.6"/><circle cx="150" cy="144" r="2.6"/></g>
     <rect x="122" y="111" width="56" height="11" rx="5.5" fill="var(--desk-edge)"/>
     <path d="M125 107h-8m5 1v7m53-8h8m-5 1v7" fill="none" strokeWidth="3.4"/>
     <path d="M126 96q-2-10 10-10h28q12 0 10 10l-2 15q-1 7-9 7h-26q-8 0-9-7Z" fill="var(--desk-tone)"/>
     <path d="M130 96q0-6 7-6h26q6 0 7 5" fill="none" stroke="var(--desk-light)" strokeWidth="3"/>
     <rect x="142" y="102" width="16" height="5" rx="2.5" stroke="none" fill="var(--desk-edge)" opacity=".58"/>
    </g>
    <g id={`${prefix}-plant`} strokeWidth="1.9">
     <path d="M0-11Q-10-39 1-41q10 4-1 30Z" fill="var(--desk-leaf)"/>
     <path d="M-1-12q-24-9-18-18c10-3 18 11 18 18Z" fill="var(--desk-stem)"/>
     <path d="M2-11q0-16 15-21c6 8-4 19-15 21Z" fill="var(--desk-leaf)"/>
     <path d="M-12-15h24L9-2q-.6 2-3 2H-6q-2 0-3-2Z" fill="var(--desk-ivory)"/>
     <rect x="-13" y="-18" width="26" height="5" rx="2" fill="var(--desk-light)"/>
    </g>
    <g id={`${prefix}-books`} strokeWidth="1.85">
     <rect width="33" height="7" x="-17" y="-7" rx="1.8" fill="var(--desk-ivory)"/>
     <path d="M15-7h-31v7h31" fill="var(--desk-tone)"/>
     <rect width="32" height="7" x="-12" y="-14" rx="1.8" fill="var(--desk-ivory)"/>
     <path d="M-12-14h32v7h-32" fill="var(--desk-gold)"/>
     <rect width="30" height="7" x="-16" y="-21" rx="1.5" fill="var(--desk-ivory)"/>
     <path d="M13-21h-29v7h29" fill="var(--desk-book)"/>
     <path d="M-7-19h16M-9-5H9m-17-7H9" stroke="var(--desk-ivory)" strokeWidth="1.7" opacity=".7"/>
    </g>
    <g id={`${prefix}-pen`} strokeWidth="1.9">
     <path d="m-5-9-6-24 4-1 6 24m5 0 5-24 4 1-5 24" fill="var(--desk-gold)"/>
     <path d="M0-15v-15" stroke="var(--desk-tone)" strokeWidth="4"/>
     <path d="M-11-18h22L9-2Q9 0 6 0H-6q-3 0-3-2Z" fill="var(--desk-light)"/>
     <path d="M-6-14v8" stroke="var(--desk-ivory)"/>
    </g>
    <g id={`${prefix}-spark`} fill="var(--desk-ivory)" stroke="var(--desk-tone)" strokeWidth="1.5"><path d="M0-6Q0 0 5 0 0 0 0 6 0 0-5 0 0 0 0-6Z"/></g>
    <symbol id={`${prefix}-illustration-0`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-tone)" strokeWidth="1.6" opacity=".5">
       <rect x="202" y="24" width="45" height="41" rx="6" fill="var(--desk-ivory)"/><path d="M224 24v41m-22-22h45M242 31l-10 9m-13 7-12 11"/>
       <path d="M42 55h25c9 0 7-11 0-10-3-12-19-9-19 1-10-3-13 9-6 9Z" fill="var(--desk-ivory)"/>
      </g>
      <use href={`#${prefix}-spark`} x="82" y="26"/><use href={`#${prefix}-spark`} x="263" y="73"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.55">
       <use href={`#${prefix}-base`}/>
       <path d="m137 72-2 13h-7q-3 0-3 4h44q0-4-3-4h-7l-2-13z" fill="var(--desk-smoke)"/>
       <rect x="91" y="27" width="111" height="53" rx="6.5" fill="var(--desk-ivory)"/>
       <path d="M97 27h99q6 0 6 6v37H91V33q0-6 6-6Z" fill="var(--desk-tone)"/>
       <path d="M95 65V34q0-3 3-3h46" opacity=".65" stroke="var(--desk-light)"/>
       <g stroke="var(--desk-light)" strokeWidth="1.8"><path d="M103 44h12m-12 5h17m-17 5h7m65 3 4-5-4-5m8 0 5 5-5 5"/></g>
       <path d="M135 59h24c13 0 14-18 3-18-6-16-26-11-26 0-16 0-14 18-1 18Z" fill="var(--desk-ivory)" stroke="var(--desk-edge)" strokeWidth="1.9"/>
       <path d="m142 50 4 4 7-8" stroke="var(--desk-tone)" strokeWidth="3"/>
       <circle cx="146.5" cy="75" r="1.6" fill="var(--desk-ink)" stroke="none"/>
       <use href={`#${prefix}-plant`} transform="translate(71 89) scale(.93)"/>
       <path d="M212 71h16v13q0 5-5 5h-6q-5 0-5-5Z" fill="var(--desk-gold)"/>
       <path d="M229 74c10-1 9 10 0 10m-12-6h3" strokeWidth="2.1"/>
       <path d="M217 66q-3-5 0-8m6 8q-3-5 0-8" stroke="var(--desk-edge)" strokeWidth="1.6" opacity=".5"/>
       <use href={`#${prefix}-chair`} x="-3"/>
      </g>
     </g>
    </symbol>
    <symbol id={`${prefix}-illustration-1`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-tone)" strokeWidth="1.7" opacity=".64">
       <circle cx="64" cy="38" r="13" fill="var(--desk-ivory)"/><path d="M64 29v9l7 4M228 29l11-3 4 12-11 3Z"/>
       <path d="M226 42l12 3-3 9-12-3Z" fill="var(--desk-ivory)"/>
      </g>
      <use href={`#${prefix}-spark`} x="41" y="73"/><use href={`#${prefix}-spark`} x="255" y="55"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.45">
       <use href={`#${prefix}-base`}/>
       <rect x="89" y="18" width="122" height="59" rx="5" fill="var(--desk-wood)"/>
       <rect x="94" y="23" width="112" height="49" rx="1.5" fill="var(--desk-edge)" strokeWidth="1.8"/>
       <path d="M90 76h120" strokeWidth="3"/>
       <path d="M103 75h12" stroke="var(--desk-chalk)" strokeWidth="2.6"/>
       <rect x="175" y="67" width="19" height="7" rx="2" fill="var(--desk-gold)" strokeWidth="1.7"/>
       <g fill="none" stroke="var(--desk-chalk)" strokeWidth="1.85">
        <path d="M108 59h30l-19-25Z M119 34v25" strokeDasharray="100 1 3 3"/>
        <path d="M119 54h5v5m25-21h35m-35 7h42m-42 7h19m-19 7h30" opacity=".92"/>
        <circle cx="119" cy="34" r="2" fill="var(--desk-chalk)"/>
       </g>
       <g transform="translate(74 69)"><path d="M8-15C26-4 16 22-7 16m7 1v3m-8 0H8"/><circle r="13.5" fill="var(--desk-light)"/><path d="M-13-2q11-6 16-11M-7 11Q0 3 13-3M-9-10Q5-8 8 10" stroke="var(--desk-edge)" strokeWidth="1.5"/></g>
       <path d="M112 82q18-7 36 0 18-7 36 0l4 7h-79Z" fill="var(--desk-ivory)" strokeWidth="2"/>
       <use href={`#${prefix}-books`} transform="translate(221 89) scale(.92)"/>
       <use href={`#${prefix}-chair`}/>
      </g>
     </g>
    </symbol>
    <symbol id={`${prefix}-illustration-2`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-edge)" strokeWidth="1.6" opacity=".47">
       <path d="M60 36h38v19H60z" fill="var(--desk-ivory)"/><path d="M64 51l7-7 6 4 5-5 11 8m-26-21v-3h19v3"/>
       <rect x="223" y="33" width="17" height="17" rx="2" transform="rotate(8 232 42)" fill="var(--desk-light)"/><path d="M230 31v5"/>
      </g>
      <use href={`#${prefix}-spark`} x="46" y="65"/><use href={`#${prefix}-spark`} x="252" y="29"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.45">
       <use href={`#${prefix}-base`}/>
       <path d="M143 82v7m45-7v7" strokeWidth="5"/>
       <rect x="122" y="22" width="89" height="61" rx="4" fill="var(--desk-wood)"/>
       <rect x="127" y="27" width="79" height="51" rx="2" fill="var(--desk-ivory)" strokeWidth="1.65"/>
       <rect x="155" y="19" width="22" height="10" rx="2.5" fill="var(--desk-tone)"/>
       <g stroke="var(--desk-blue)" strokeWidth="1.8" fill="none"><path d="m139 46 16-8 16 8-16 8Z" fill="var(--desk-light)"/><path d="M139 46v15l16 8 16-8V46m-16 8v15m22-24h18m-18 6h13m-13 7h18m-18 6h7"/></g>
       <path d="M78 86 65 59l28-22" strokeWidth="7"/><path d="M78 86 65 59l28-22" strokeWidth="2.6" stroke="var(--desk-light)"/>
       <circle cx="65" cy="59" r="4" fill="var(--desk-gold)"/><path d="M63 89q1-7 7-7h12q7 0 8 7Z" fill="var(--desk-tone)"/>
       <circle cx="105" cy="53" r="7.5" fill="var(--desk-ivory)"/>
       <path d="M88 46q-3-14 10-14 10 0 18 14L91 59q-4-7-3-13Z" fill="var(--desk-tone)"/>
       <path d="M92 44q0-7 6-7" stroke="var(--desk-light)" strokeWidth="2.6"/>
       <use href={`#${prefix}-pen`} transform="translate(226 89) scale(.92)"/>
       <path d="M99 89q-3-8 3-8h19q6 0 6 8Z" fill="var(--desk-ivory)" strokeWidth="2"/>
       <use href={`#${prefix}-chair`} x="6"/>
      </g>
     </g>
    </symbol>
    <symbol id={`${prefix}-illustration-3`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-tone)" strokeWidth="1.7" opacity=".7">
       <rect x="218" y="26" width="21" height="22" rx="3" transform="rotate(12 228 37)" fill="var(--desk-ivory)"/>
       <path d="M222 40l6-7 5 9Z" fill="var(--desk-light)"/>
       <path d="M53 35h20m-10-10v20"/><circle cx="63" cy="35" r="6" fill="var(--desk-ivory)"/>
      </g>
      <use href={`#${prefix}-spark`} x="43" y="59"/><use href={`#${prefix}-spark`} x="255" y="53"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.45">
       <use href={`#${prefix}-base`}/>
       <path d="m140 73-2 11h-6q-4 0-4 5h44q0-5-4-5h-6l-2-11Z" fill="var(--desk-smoke)"/>
       <rect x="94" y="21" width="112" height="57" rx="6" fill="var(--desk-ivory)"/>
       <rect x="99" y="26" width="102" height="45" rx="2.5" fill="var(--desk-light)" strokeWidth="1.75"/>
       <circle cx="155" cy="39" r="8" fill="var(--desk-gold)" stroke="var(--desk-ivory)" strokeWidth="1.8"/>
       <path d="m100 65 30-29 31 34h-61Z" fill="var(--desk-tone)" stroke="var(--desk-edge)" strokeWidth="1.8"/>
       <path d="m119 48 11-11 11 12-8-2-4 5-4-6Z" fill="var(--desk-ivory)" stroke="none"/>
       <path d="m144 70 31-25 25 18v7Z" fill="var(--desk-edge)" stroke="none"/>
       <path d="M99 71h102" strokeWidth="1.75"/>
       <path d="M61 85c-15-12 0-33 19-30 14 2 20 16 10 18-8 2-8 5-4 10 5 9-17 7-25 2Z" fill="var(--desk-ivory)"/>
       <g stroke="none"><circle cx="64" cy="73" r="4" fill="var(--desk-tone)"/><circle cx="71" cy="63.5" r="4" fill="var(--desk-book)"/><circle cx="82.5" cy="64" r="4" fill="var(--desk-gold)"/></g>
       <circle cx="74" cy="79" r="3.6" fill="var(--desk-light)" strokeWidth="1.8"/>
       <use href={`#${prefix}-pen`} transform="translate(225 89)"/>
       <use href={`#${prefix}-chair`}/>
      </g>
     </g>
    </symbol>
    <symbol id={`${prefix}-illustration-4`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-tone)" strokeWidth="1.7" opacity=".72">
       <circle cx="67" cy="37" r="13" fill="var(--desk-ivory)"/><path d="M67 24v13h13A13 13 0 0 0 67 24Z" fill="var(--desk-light)"/>
       <path d="M220 41l8-6 7 3 10-12m-7 1 7-1 1 7"/>
      </g>
      <use href={`#${prefix}-spark`} x="42" y="67"/><use href={`#${prefix}-spark`} x="256" y="66"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.45">
       <use href={`#${prefix}-base`}/>
       <path d="M122 76v11m56-11v11" strokeWidth="5"/>
       <rect x="91" y="21" width="118" height="59" rx="5" fill="var(--desk-edge)"/>
       <rect x="96" y="26" width="108" height="49" rx="2" fill="var(--desk-ivory)" strokeWidth="1.7"/>
       <g stroke="var(--desk-edge)" strokeWidth="1.7">
        <path d="M107 68V57h13v11m30 0V51h13v17" fill="var(--desk-light)"/>
        <path d="M128.5 68V48h13v20" fill="var(--desk-gold)"/>
        <path d="M171.5 68V39h13v29" fill="var(--desk-tone)"/>
        <path d="M103 68h91" strokeWidth="2"/>
       </g>
       <path d="m107 48 26-11 23 5 35-11m-8-1 8 1-5 7" stroke="var(--desk-book)" strokeWidth="3.7"/>
       <use href={`#${prefix}-books`} transform="translate(72 89) scale(.94)"/>
       <use href={`#${prefix}-plant`} transform="translate(225 89) scale(.87)"/>
       <use href={`#${prefix}-chair`}/>
      </g>
     </g>
    </symbol>
    <symbol id={`${prefix}-illustration-5`} viewBox="0 0 300 164">
     <g strokeLinecap="round" strokeLinejoin="round" fill="none">
      <g stroke="var(--desk-tone)" strokeWidth="1.7" opacity=".67">
       <g transform="rotate(-13 72 39)"><rect x="59" y="31" width="26" height="17" rx="2" fill="var(--desk-ivory)"/><path d="m60 32 12 9 12-9"/></g>
       <path d="m222 27 23 6-17 12 1-9Z" fill="var(--desk-ivory)"/><path d="m229 36 16-3"/>
      </g>
      <use href={`#${prefix}-spark`} x="46" y="65"/><use href={`#${prefix}-spark`} x="202" y="28"/>
      <g stroke="var(--desk-ink)" strokeWidth="2.45">
       <use href={`#${prefix}-base`}/>
       <path d="M117 56V21h65v35Z" fill="var(--desk-ivory)"/>
       <path d="M128 30h33m-33 7h44m-44 7h24" stroke="var(--desk-edge)" strokeWidth="2.2"/>
       <path d="M96 54h108" strokeWidth="5"/>
       <rect x="104" y="49" width="92" height="13" rx="4" fill="var(--desk-light)"/>
       <path d="M110 56h80q4 0 5 5l6 21q2 7-6 7h-90q-8 0-6-7l6-21q1-5 5-5Z" fill="var(--desk-tone)"/>
       <path d="M108 66h84l3 13h-90Z" fill="var(--desk-edge)" strokeWidth="1.7"/>
       <path d="M113 70h75m-71 5h67" stroke="var(--desk-ivory)" strokeDasharray="4 6" strokeWidth="3.1"/>
       <rect x="125" y="81" width="50" height="4" rx="2" fill="var(--desk-light)" strokeWidth="1.35"/>
       <path d="M65 68h20v15q0 6-6 6h-8q-6 0-6-6Z" fill="var(--desk-gold)"/>
       <path d="M65 72q-14 0-7 9l7 1"/><path d="M72 62q-5-5 0-9m7 9q-4-4 0-8" stroke="var(--desk-edge)" strokeWidth="1.8" opacity=".6"/>
       <use href={`#${prefix}-books`} transform="translate(221 89) scale(.94)"/>
       <use href={`#${prefix}-chair`}/>
      </g>
     </g>
    </symbol>
    <g id={`${prefix}-bench`} strokeWidth="2.5" stroke="var(--desk-ink)" fill="none">
     <use href={`#${prefix}-base`}/><use href={`#${prefix}-spark`} x="75" y="24"/><use href={`#${prefix}-spark`} x="210" y="33"/><use href={`#${prefix}-spark`} x="48" y="62"/>
     <path d="M212 18l7-6m-4 11 9-1M84 40l-9-3" stroke="var(--desk-tone)" opacity=".7"/>
    </g>
    <g id={`${prefix}-leaves`}><use href={`#${prefix}-plant`} transform="translate(221 89) scale(.86)"/><use href={`#${prefix}-books`} transform="translate(78 89) scale(.9)"/></g>
    <g id={`${prefix}-drawers`}>
     <rect x="0" y="0" width="51" height="66" rx="4" fill="var(--desk-tone)"/>
     <rect x="5" y="6" width="41" height="24" rx="3" fill="var(--desk-light)"/>
     <rect x="5" y="35" width="41" height="24" rx="3" fill="var(--desk-light)"/>
     <path d="M17 11h17v7H17zM17 40h17v7H17z" strokeWidth="1.8" fill="var(--desk-ivory)"/>
     <path d="M22 23h7m-7 29h7" strokeWidth="3"/>
    </g>
    <g id={`${prefix}-rack`}>
     <path d="M0 0h13v32H0Z" fill="var(--desk-gold)"/><path d="M14 5h11v27H14Z" fill="var(--desk-tone)"/>
     <path d="M26 1h10v31H26Z" fill="var(--desk-leaf)"/><path d="M38 3l10-3 9 29-10 3Z" fill="var(--desk-book)"/>
     <path d="M2 5h9m4 6h9m4-4h6m-18 18h7m21-8 7-2" stroke="var(--desk-ivory)" strokeWidth="2"/>
    </g>
    <g id={`${prefix}-illustration-6`}>
     <use href={`#${prefix}-bench`}/>
     <path d="M114 21h27m-21 0v30l-19 29q-3 9 6 9h42q9 0 6-9l-20-29V21" fill="var(--desk-ivory)"/>
     <path d="M115 66q8-5 23-1l13 19h-46Z" fill="var(--desk-tone)" stroke="none"/>
     <path d="M168 32h22m-19 0v17a21 21 0 1 0 16 0V32" fill="var(--desk-ivory)"/>
     <path d="M162 66q12-3 20-1t14-1a17 17 0 1 1-34 2" stroke="none" fill="var(--desk-gold)"/>
     <g fill="var(--desk-light)" stroke="var(--desk-edge)" strokeWidth="1.8"><circle cx="151" cy="40" r="4"/><circle cx="174" cy="16" r="4"/><circle cx="188" cy="6" r="2.5"/></g>
     <path d="M122 72v1m10 4v1m44-7v1" stroke="var(--desk-ivory)" strokeWidth="4"/>
     <use href={`#${prefix}-leaves`}/><use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-7`}>
     <use href={`#${prefix}-bench`}/>
     <rect x="96" y="15" width="108" height="65" rx="5" fill="var(--desk-ivory)"/>
     <g transform="translate(150 47)" stroke="var(--desk-edge)" strokeWidth="2.6">
      <ellipse rx="34" ry="11"/><ellipse rx="34" ry="11" transform="rotate(58)"/><ellipse rx="34" ry="11" transform="rotate(-58)"/>
      <circle r="6" fill="var(--desk-gold)"/><circle cx="32" cy="-3" r="4" fill="var(--desk-tone)"/><circle cx="-18" cy="-25" r="4" fill="var(--desk-leaf)"/>
     </g>
     <path d="M131 81v7m39-7v7" strokeWidth="6"/>
     <use href={`#${prefix}-plant`} transform="translate(75 89) scale(.94)"/><use href={`#${prefix}-pen`} transform="translate(221 89)"/>
     <use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-8`}>
     <use href={`#${prefix}-bench`}/>
     <rect x="92" y="14" width="116" height="75" rx="3" fill="var(--desk-woodside)"/>
     <path d="M98 20h104v63H98z" fill="var(--desk-ivory)"/>
     <use href={`#${prefix}-rack`} transform="translate(100 22) scale(.89 .86)"/>
     <use href={`#${prefix}-books`} transform="translate(175 49) scale(1.13 1.15)"/>
     <use href={`#${prefix}-rack`} transform="translate(149 56) scale(.86 .82)"/>
     <use href={`#${prefix}-books`} transform="translate(122 82) scale(1.1 1.09)"/>
     <path d="M97 49h106v6H97Z" fill="var(--desk-wood)"/>
     <use href={`#${prefix}-plant`} transform="translate(72 89) scale(.85)"/><use href={`#${prefix}-pen`} transform="translate(224 89) scale(.9)"/>
     <use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-9`}>
     <use href={`#${prefix}-bench`}/>
     <path d="M94 32q33-6 56 10 22-16 56-10v55H94z" fill="var(--desk-tone)"/>
     <path d="M100 23q29-4 50 10 21-14 50-10v56q-30-4-50 6-20-10-50-6Zm50 10v52" fill="var(--desk-ivory)"/>
     <path d="M108 36q15-1 32 5m-32 6q15-1 32 5m-32 6q13-1 25 3m28-20q14-6 30-5m-30 16q14-6 30-5m-30 16q9-4 19-4" stroke="var(--desk-tone)" strokeWidth="3"/>
     <path d="M174 24v19l6-5 6 4V22Z" fill="var(--desk-book)" strokeWidth="2"/>
     <use href={`#${prefix}-leaves`}/><use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-10`}>
     <use href={`#${prefix}-bench`}/><use href={`#${prefix}-drawers`} x="97" y="23"/><use href={`#${prefix}-drawers`} x="152" y="23"/><use href={`#${prefix}-leaves`}/><use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-11`}>
     <use href={`#${prefix}-bench`}/>
     <path d="M99 34q0-5 5-5h28l8 9h54q5 0 5 5v40H99Z" fill="var(--desk-gold)"/>
     <path d="M112 66V17h64l14 13v42M176 17v15h14" fill="var(--desk-ivory)"/>
     <path d="M124 29h30m-30 9h47m-47 8h28" stroke="var(--desk-tone)" strokeWidth="3"/>
     <path d="M97 52h106l-8 36h-90Z" fill="var(--desk-tone)"/><path d="M132 59h36v15h-36Z" fill="var(--desk-ivory)"/><path d="M143 66h14"/>
     <use href={`#${prefix}-leaves`}/><use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-12`}>
     <use href={`#${prefix}-bench`}/>
     <rect x="91" y="16" width="118" height="63" rx="5" fill="var(--desk-ivory)"/>
     <rect x="98" y="23" width="48" height="48" rx="3" fill="var(--desk-light)"/>
     <rect x="153" y="23" width="48" height="48" rx="3" fill="var(--desk-gold)"/>
     <circle cx="122" cy="40" r="9" fill="var(--desk-ivory)"/><path d="M106 70v-5a16 14 0 0 1 32 0v5z" fill="var(--desk-tone)"/>
     <circle cx="177" cy="40" r="9" fill="var(--desk-ivory)"/><path d="M161 70v-5a16 14 0 0 1 32 0v5z" fill="var(--desk-leaf)"/>
     <path d="M150 80v9" strokeWidth="8"/><use href={`#${prefix}-leaves`}/><use href={`#${prefix}-chair`}/>
    </g>
    <g id={`${prefix}-illustration-13`}>
     <use href={`#${prefix}-bench`}/>
     <rect x="99" y="17" width="106" height="61" rx="5" fill="var(--desk-edge)"/>
     <rect x="104" y="22" width="96" height="50" rx="2" fill="var(--desk-ivory)" strokeWidth="1.6"/>
     <path d="M134 79v9m37-9v9" strokeWidth="5"/>
     <rect x="112" y="31" width="36" height="31" rx="4" fill="var(--desk-light)" stroke="var(--desk-tone)"/>
     <path d="M116 56l10-12 7 7 5-6 7 11Z" fill="var(--desk-tone)" stroke="var(--desk-tone)"/>
     <circle cx="136" cy="38" r="3" fill="var(--desk-gold)" stroke="var(--desk-gold)"/>
     <path d="M156 34h33m-33 9h22m-22 9h17" stroke="var(--desk-edge)" strokeWidth="3"/>
     <rect x="180" y="36" width="32" height="54" rx="6" fill="var(--desk-light)"/>
     <rect x="184" y="42" width="24" height="40" rx="2" fill="var(--desk-tone)" stroke="none"/>
     <path d="M191 62l4 4 7-8" stroke="var(--desk-ivory)" strokeWidth="3"/>
     <path d="M194 86h4" strokeWidth="1.8"/>
     <use href={`#${prefix}-plant`} transform="translate(77 89) scale(.93)"/><use href={`#${prefix}-chair`}/>
    </g>
   </defs>
  </svg>
 );
}

const illustrations={
 office:[0,1,2,3,4,5,12,11,2,3,13,9],
 research:[7,6,6,4,6,7],
 school:[2,1,9,3,1,8],
 library:[9,8,9,8,5,3],
 archive:[11,10,10,10,10,11],
 'post-office':[5],
};

export function OfficeRoomArt({index,prefix,kind}: {index:number;prefix:string;kind:TownBuildingKind}) {
 const options=illustrations[kind];
 return (
  <span className="office-room-art" data-scene={scenes[index%scenes.length]} aria-hidden="true">
   <svg viewBox="24 -8 252 180" fill="none" stroke="var(--desk-ink)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.6">
    <use width="300" height="164" href={`#${prefix}-illustration-${options[index%options.length]}`}/>
   </svg>
  </span>
 );
}
