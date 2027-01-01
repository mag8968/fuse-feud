/* Fuse Feud service worker: keeps a copy of the game so the installed app opens
   and plays without a connection.

   The network is always tried first, so a new version shows up as soon as the
   device is online; the stored copy is the fallback, also when the host answers
   with an error or with a "starting up" page of its own. Talk with the game
   server (rooms, live matches) is never stored. */
const CACHE = 'fuse-feud-v1';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function store(request, response) {
  if (response && (response.ok || response.type === 'opaque')) {
    const copy = response.clone();
    caches.open(CACHE).then(cache => cache.put(request, copy)).catch(() => {});
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (FONT_HOSTS.indexOf(url.hostname) >= 0) { // fonts never change: the stored copy first
    event.respondWith(caches.match(request).then(hit => hit || fetch(request).then(res => store(request, res))));
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (/\/(server-info|ws)$/.test(url.pathname)) return;

  const stored = () => caches.match(request, { ignoreSearch: true });
  event.respondWith(
    fetch(request)
      .then(res => (res.ok ? store(request, res) : stored().then(hit => hit || res)))
      .catch(() => stored().then(hit => hit || caches.match('index.html')))
  );
});
