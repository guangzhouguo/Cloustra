export interface FriendGrant {root:string;files:boolean;commands:boolean}
export interface Friend {id:string;name:string;baseUrl:string;grant:FriendGrant;createdAt:string}
export interface FriendSource {kind:'dm'|'session';id:string;title:string}
export interface FriendMessage {id:string;peerId:string;direction:'incoming'|'outgoing';text:string;createdAt:string;status:'sent'|'unknown'}
export interface FriendEvent {id:string;type:'accepted'|'tool'|'result'|'assistant'|'usage'|'status';text:string;createdAt:string}
export interface FriendTask {id:string;peerId:string;direction:'incoming'|'outgoing';source:FriendSource;text:string;status:'running'|'completed'|'answered'|'review'|'failed'|'stopped'|'interrupted'|'unknown';createdAt:string;events:FriendEvent[]}
export interface FriendsView {contactCards?:boolean;self:{id:string;name:string};friends:Friend[];messages:FriendMessage[];tasks:FriendTask[];prototype:true}
