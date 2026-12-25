/** Personal-account operations that cannot use a team model stay on their
 * original provider. Include admitted operations in account source draining. */
export class PersonalModelGate {
 private active=0;
 constructor(private readonly check:()=>Promise<void>){}
 get inFlight(){return this.active;}
 async run<T>(operation:()=>Promise<T>):Promise<T>{
  this.active++;
  try{
   await this.check();
   return await operation();
  }finally{
   this.active--;
  }
 }
}
