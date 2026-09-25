// 登录状态存哪里：默认「不记住」——会话只放在 sessionStorage，关掉标签页/浏览器就退出；
// 登录时勾了「记住我」才放进 localStorage，下次打开还在。
// 所有创建 Supabase 客户端的页面都要把 authStorage 传给 createClient({ auth: { storage } })，
// 这样同一个浏览器里各页面对「记不记住」的看法一致。
// 这个文件刻意不 import supabase-js，避免 admin.html 等页面为了它多建一个客户端。
const FLAG = 'auth_remember'
const KEY_RE = /^sb-.*-auth-token/

const safe = (fn, fallback) => { try { return fn() } catch { return fallback } }

export const getRemember = () => safe(() => localStorage.getItem(FLAG) === '1', false)
export const setRemember = on => safe(() => (on ? localStorage.setItem(FLAG, '1') : localStorage.removeItem(FLAG)))

export const authStorage = {
  getItem: k => safe(() => sessionStorage.getItem(k) ?? localStorage.getItem(k), null),
  setItem: (k, v) => safe(() => {
    const [keep, drop] = getRemember() ? [localStorage, sessionStorage] : [sessionStorage, localStorage]
    keep.setItem(k, v)
    drop.removeItem(k)
  }),
  removeItem: k => safe(() => { sessionStorage.removeItem(k); localStorage.removeItem(k) }),
}

// 以前登录的人，会话还留在 localStorage 里。没选过「记住我」的，挪到 sessionStorage，
// 这样新默认（不记住）对老会话也立刻生效。
safe(() => {
  if (getRemember()) return
  for (const k of Object.keys(localStorage)) {
    if (KEY_RE.test(k)) {
      if (sessionStorage.getItem(k) == null) sessionStorage.setItem(k, localStorage.getItem(k))
      localStorage.removeItem(k)
    }
  }
})
