/* LifeOS service worker: receives Web Push reminders and opens the right page when tapped,
   and receives things shared from other apps. Deliberately does no caching or offline work
   (keeps the app's data always fresh); the one cache holds a shared image until /share reads it. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = { title: "LifeOS", body: "", url: "/" };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    if (event.data) data.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.tag,
      data: { url: data.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const w of windows) {
        if (new URL(w.url).origin === self.location.origin && "navigate" in w) {
          await w.focus();
          return w.navigate(url.href);
        }
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});

// Share sheet (manifest share_target, POST). Park any image for the page to pick up, then
// redirect to /share with the text fields. Every other request goes to the network untouched.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.origin !== self.location.origin || url.pathname !== "/share-target") return;
  event.respondWith(
    (async () => {
      const params = new URLSearchParams();
      try {
        const form = await event.request.formData();
        for (const key of ["title", "text", "url"]) {
          const v = form.get(key);
          if (typeof v === "string" && v.trim()) params.set(key, v.slice(0, 6000));
        }
        const image = form.get("image");
        if (image && typeof image !== "string" && image.size > 0 && image.size < 25000000 && /^image\//.test(image.type)) {
          const cache = await caches.open("lifeos-share");
          await cache.put("/shared-image", new Response(image, { headers: { "content-type": image.type } }));
          params.set("image", "1");
        }
      } catch {
        // Unreadable share: land on the page anyway so the user can paste instead.
      }
      return Response.redirect(new URL(`/share?${params.toString()}`, self.location.origin).href, 303);
    })(),
  );
});
