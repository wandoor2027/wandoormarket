const CACHE_NAME = 'kk-market-pwa-v4.2-global-push-with-tickets'';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(
        APP_SHELL.map((u) => cache.add(new Request(u, { cache: 'reload' })))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 僅快取同源靜態介面，絕不攔截 Firebase API、Worker 推播請求、HEAD 校時(?t=)或任何寫入
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.searchParams.has('t')) return;

  // 頁面導覽：網路優先並向伺服器驗證最新版本，斷網時回退至快取的 index.html
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req.url, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./index.html', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  // manifest.json：網路優先，確保名稱或圖示更新後立刻生效
  if (/manifest\.json$/i.test(url.pathname)) {
    e.respondWith(
      fetch(req.url, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('./manifest.json', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('./manifest.json'))
    );
    return;
  }

  // 靜態圖示與場館地圖：快取優先並背景更新
  if (/\.(png|jpe?g|webp|svg|ico)$/i.test(url.pathname)) {
    e.respondWith(
      caches.match(req).then((cached) => {
        const net = fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        }).catch(() => cached);
        return cached || net;
      })
    );
  }
});

// 背景推播接收（支援攤主通知＋票務媒合推播，支援 FCM HTTP v1 data-only 與 notification payload）
self.addEventListener('push', (e) => {
  if (!e.data) return;
  let payload = {};
  try {
    payload = e.data.json();
  } catch (err) {
    payload = { data: { title: '🏠 小門應援市集提醒', body: e.data.text() } };
  }
  const n = payload.notification || {};
  const d = payload.data || {};
  const title = d.title || n.title || '🏠 小門應援市集通知';
  const body = d.body || n.body || '您有新的狀態更新，點擊查看！';
  const uid = d.uid || d.vendorId || '';
  const alertType = d.alertType || d.type || 'preparing';
  const dayKey = d.dayKey || '';

  // 自動判斷是否為票務媒合／解鎖推播
  const isTicket =
    d.tab === 'tickets' ||
    d.category === 'ticket' ||
    Boolean(d.ticketId || d.matchId) ||
    /ticket|match|reveal/i.test(String(d.type || d.alertType || d.tag || '')) ||
    /媒合|票務|解鎖/.test(`${title} ${body}`);

  const tag = d.tag || (isTicket
    ? `kk-ticket-${d.matchId || d.ticketId || 'match'}`
    : (uid ? `kk-fav-${dayKey}-${uid}-${alertType}` : 'kk-market-push'));

  const url = typeof d.url === 'string' && /^https:\/\//i.test(d.url.trim()) ? d.url.trim() : ''; // ◀ 新增這行

  const notifData = {
    uid,
    alertType,
    dayKey,
    url, // ◀ 新增這行
    isTicket,
    tab: isTicket ? 'tickets' : (d.tab || ''),
    ticketId: d.ticketId || '',
    matchId: d.matchId || ''
  };

  e.waitUntil((async () => {
    // 務必呼叫 showNotification（iOS 16.4+ Safari PWA 強制規定每次 push 皆須顯示通知）
    await self.registration.showNotification(title, {
      body,
      icon: './icon-192.png',
      badge: './icon-192.png',
      tag,
      renotify: true,
      vibrate: [200, 100, 200],
      data: notifData
    });

    // 若前景已有開啟本頁，同步告知頁面更新或顯示提示（不觸發額外 Firestore 讀取）
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope)) {
        c.postMessage({ type: 'fcm-push-received', ...notifData, title, body });
      }
    }
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  const targetUrl = typeof data.url === 'string' ? data.url.trim() : '';

  // 若推播帶有外部網址（例如林口天氣預報），點擊通知直接開啟該連結
  if (targetUrl && /^https:\/\//i.test(targetUrl)) {
    e.waitUntil(self.clients.openWindow(targetUrl));
    return;
  }

  const isTicket = Boolean(data.isTicket || data.tab === 'tickets');

  e.waitUntil((async () => {
    const scope = self.registration.scope;
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const mine = list.filter(c => c.url.startsWith(scope));
    const target = mine.find(c => c.visibilityState === 'visible') || mine[0];

    if (target) {
      await target.focus();
      target.postMessage({
        type: 'notif-click',
        uid: data.uid || '',
        alertType: data.alertType || '',
        isTicket,
        tab: isTicket ? 'tickets' : (data.tab || ''),
        ticketId: data.ticketId || '',
        matchId: data.matchId || ''
      });
      return;
    }

    if (isTicket) {
      await self.clients.openWindow(scope + '#tab=tickets');
      return;
    }
    // 排除 system 系統全域推播，避免帶入無效的 #jump=system
    const q = (data.uid && data.uid !== 'system') ? `#jump=${encodeURIComponent(data.uid)}&t=${data.alertType || ''}` : '';
    await self.clients.openWindow(scope + q);
  })());
});
