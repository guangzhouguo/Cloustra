// macOS can deliver documents/deep links before asynchronous verification ends.
// Register synchronously and hand them to main only after its listeners exist.
export function captureStartupEvents(app){
 const events=[],listeners=new Map();let released=false;
 for(const name of ['open-file','open-url']){
  const listener=(event,value)=>{event.preventDefault();events.push([name,value]);};
  listeners.set(name,listener);app.on(name,listener);
 }
 return ()=>{
  if(released)return;released=true;
  for(const [name,listener]of listeners)app.removeListener(name,listener);
  for(const [name,value]of events)app.emit(name,{preventDefault(){}},value);
  events.length=0;
 };
}
