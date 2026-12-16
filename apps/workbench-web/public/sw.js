/* global self, caches */
/*
 * 退役的 Service Worker（不要在页面里注册它）。
 *
 * 2026-10 的 PWA 版本曾在员工端与管理端注册 /sw.js，它缓存入口页并接管之后打开的页面。
 * 之后的版本去掉了 PWA，/sw.js 回落为入口页（text/html），浏览器更新检查失败，旧 Worker 一直生效：
 * 新标签页仍是旧界面，地址不存在于旧路由时显示“页面不存在”（例如员工 OAuth 的 /oauth/mcp/start）。
 *
 * 浏览器检查更新时取到这个文件：安装即生效，清空本站缓存并注销自己，再重新加载它控制的页面。
 * 没有 fetch 处理，生效期间请求照常走网络。
 * 管理端 public/sw.js 与本文件相同。
 */
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.map((key) => caches.delete(key)))
    await self.registration.unregister()
    const windows = await self.clients.matchAll({ type: 'window' })
    await Promise.all(windows.map((client) => client.navigate(client.url).catch(() => undefined)))
  })())
})
