export const conferenceHomePath='/social/conferences/';
export const isConferencePage=(path:string)=>/^\/social\/conferences(?:\/[0-9]{9})?\/?$/.test(path);
