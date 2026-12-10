// 登录后的跳转地址只允许站内路径，阻断开放重定向。
// 浏览器解析 URL 时会把 \ 当作 /、并忽略 tab 与换行，"/\evil.com"、"/\t/evil.com" 都会变成 https://evil.com/；
// "/..//evil.com" 规范化后又是 "//evil.com"，因此拒绝反斜杠与控制字符，规范化后再核对 origin 与前导 //。
const BASE = 'https://redirect.invalid'

/** 将外部输入的 redirect 参数规范为安全站内路径，非法载荷回退到 fallback。 */
export function safeRedirectPath(value: string | null | undefined, fallback: string): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(value)) {
    return fallback
  }
  const url = new URL(value, BASE)
  const path = `${url.pathname}${url.search}${url.hash}`
  return url.origin === BASE && !path.startsWith('//') ? path : fallback
}
