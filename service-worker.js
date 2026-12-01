/* NEXUS v1.15 — cache únicamente de imágenes y recursos gráficos.
   La aplicación y las comunicaciones Firebase siguen siempre por red. */
const CACHE='nexus-art-v115';
self.addEventListener('install',event=>{self.skipWaiting();});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    try{
      const keys=await caches.keys();
      await Promise.all(keys.filter(k=>k.startsWith('nexus-art-')&&k!==CACHE)
        .map(k=>caches.delete(k).catch(()=>false)));
    }catch(error){console.warn('La caché antigua no se ha podido limpiar',error);}
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||!url.pathname.includes('/assets/'))return;
  event.respondWith((async()=>{
    let cache=null;
    try{
      cache=await caches.open(CACHE);
      const hit=await cache.match(event.request);
      if(hit)return hit;
    }catch(error){
      // Almacenamiento deshabilitado, sin cuota o no disponible: seguir por red.
      console.warn('La caché de imágenes no está disponible; se utiliza la red.',error);
      cache=null;
    }
    const response=await fetch(event.request);
    if(cache&&response.ok){
      const writing=cache.put(event.request,response.clone()).catch(error=>
        console.warn('No se pudo guardar una imagen en caché',error));
      if(typeof event.waitUntil==='function')event.waitUntil(writing);
    }
    return response;
  })());
});
