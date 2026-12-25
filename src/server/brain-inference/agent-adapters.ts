import type {ModelConnection} from '../../shared/model-service.js';
/** Only a Cloustra loopback capability is supplied to the original native engine. */
export function codexBrainRuntime(connection:ModelConnection){const url=new URL(connection.baseUrl);if(connection.protocol!=='responses'||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||url.username||url.password||url.search||url.hash)throw Error('Codex 主机接口必须是本机受控桥。');return {args:['app-server','--listen','stdio://','-c','model_provider="openai"','-c','openai_base_url='+JSON.stringify(connection.baseUrl),'-c','cli_auth_credentials_store="ephemeral"'],login:{type:'apiKey',apiKey:connection.apiKey}};}

export interface AgentInferenceAdapter {describe():{engine:string;ready:boolean;inFlight:number;reason:string};drain():Promise<void>;bind(connection:ModelConnection):Promise<void>}
