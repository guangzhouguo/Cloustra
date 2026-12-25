window.captureDesktopFrame=async()=>{
 let stream,video,timer;
 try{
  stream=await navigator.mediaDevices.getDisplayMedia({audio:false,video:{resizeMode:'none',cursor:'never',frameRate:1}});
  video=document.createElement('video');video.muted=true;video.playsInline=true;document.body.append(video);
  const ready=new Promise((resolve,reject)=>{video.addEventListener('loadeddata',resolve,{once:true});video.addEventListener('error',()=>reject(Error('无法读取系统画面。')),{once:true});timer=setTimeout(()=>reject(Error('等待系统画面超时。')),8000);});
  video.srcObject=stream;await Promise.all([video.play(),ready]);
  if(!video.videoWidth||!video.videoHeight||video.videoWidth*video.videoHeight>64*1024*1024)throw Error('窗口尺寸过大或画面不可用，请缩小窗口后重试。');
  const canvas=document.createElement('canvas');canvas.width=video.videoWidth;canvas.height=video.videoHeight;
  canvas.getContext('2d').drawImage(video,0,0);return canvas.toDataURL('image/png');
 }finally{clearTimeout(timer);for(const track of stream?.getTracks()??[])track.stop();if(video){video.srcObject=null;video.remove();}}
};
