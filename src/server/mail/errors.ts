export class MailError extends Error {
 constructor(message:string,readonly status=400){super(message);this.name='MailError';}
}
export function mailFailure(error:unknown):{error:string;status:number}{
 if(error instanceof MailError)return {error:error.message,status:error.status};
 return {error:'邮箱操作未完成，请核对连接后重试。',status:503};
}
