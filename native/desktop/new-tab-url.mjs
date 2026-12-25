export const NEW_TAB_URL='cloustra://newtab/';
export function isNewTabURL(value){
 try{const u=new URL(value);return u.protocol==='cloustra:'&&u.hostname==='newtab'&&['','/'].includes(u.pathname)&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash;}catch{return false;}
}
