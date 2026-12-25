import {runNativeHost} from './native-host.js';

const argument=(name:string)=>{const at=process.argv.indexOf(name);if(at<0||!process.argv[at+1])throw Error('Native host setup is incomplete');return process.argv[at+1];};
try{
 const host=await runNativeHost({configPath:argument('--config'),extensionId:argument('--extension'),origin:process.argv.find(value=>value.startsWith('chrome-extension://'))??'',input:process.stdin,output:process.stdout});
 const error=await host.closed;if(error){process.stderr.write('云舱 Chrome 连接已结束：'+error.message+'\n');process.exitCode=1;}
}catch{process.stderr.write('云舱 Chrome 桥接尚未就绪。\n');process.exitCode=1;}
