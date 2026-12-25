type Endpoint={id:string;name:string;ref?:string;host?:boolean;online:boolean};
type Device={key:string;name:string;connectionName?:string};
export function indexPageDevices(scopes:{key:string;name:string;devices:Endpoint[];local?:boolean;offline?:boolean;viewerId?:string;canConnect?:boolean;receiver?:{ref:string;action:string}}[]):Array<Device&{
 peers:Map<string,Device>;
 destinations:(sourceId:string,originId?:string)=>{id:string;name:string;connect?:boolean;unavailable?:'offline'|'disconnected'}[];
 targets:(sourceId:string,originId?:string)=>{id:string;name:string}[];
}>;
