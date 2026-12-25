/* Retire old Word-only workers. Keep this URL available for installed clients;
 * new editor frames use immutable HTTP assets and install no worker. */
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(
  self.clients.claim().catch(()=>{}).then(()=>self.registration.unregister())
));
