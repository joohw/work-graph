// Per-tab client identity for active single-writer project leases.

const CLIENT_ID_KEY = 'work-graph:client-id';

function randomClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `cli-${crypto.randomUUID()}`;
  }
  return `cli-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getClientId(): string {
  if (typeof window === 'undefined') return 'ssr-client';
  try {
    const existing = window.sessionStorage.getItem(CLIENT_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const created = randomClientId();
    window.sessionStorage.setItem(CLIENT_ID_KEY, created);
    return created;
  } catch {
    return randomClientId();
  }
}

export function getClientLabel(): string {
  if (typeof navigator === 'undefined') return '未知设备';
  const ua = navigator.userAgent ?? '';
  let os = '';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS/i.test(ua)) os = 'Mac';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  const parts = [os, browser].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : '浏览器';
}
