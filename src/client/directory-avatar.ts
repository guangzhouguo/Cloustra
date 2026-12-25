import './directory-avatar.css';

const tones=['jade','indigo','amber','blue','rose','teal'];

export function avatarTone(id:string) {
  let hash=0;
  for(const char of id)hash=(31*hash+char.charCodeAt(0))|0;
  return tones[Math.abs(hash)%tones.length];
}
