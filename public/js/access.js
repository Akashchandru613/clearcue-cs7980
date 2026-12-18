// What a page's link carries, added to every request the page makes to its own server:
//   key=   the access key of a hosted copy of the lab (the server's ACCESS_KEY), so a public copy cannot be used
//          by anyone without the link;
//   s=     a student's personal sign-in link (classroom.js): the student's view, set up by their instructor;
//   admin= the staff key (the server's ADMIN_KEY): the instructor's class pages on a hosted copy.
// On this computer there are none of them and nothing changes.
const params = new URLSearchParams(location.search);
export const ACCESS_KEY = params.get('key') || null;
export const STUDENT_TOKEN = /^[A-Za-z0-9_-]{20,64}$/.test(params.get('s') ?? '') ? params.get('s') : null;
// The staff key can also be typed once on the class page (instructor.js), which keeps it in this browser, so the
// lab link's Class & grading button works without the staff link. A key kept that way is sent only by the class page
// and never written into a link.
const STAFF_STORE = 'voice-live-lab:staff-key';
const LINK_ADMIN = params.get('admin') || null;
const ON_STAFF_PAGE = /\/instructor\.html$/.test(location.pathname);
function storedAdmin() {
  try {
    return localStorage.getItem(STAFF_STORE) || null;
  } catch {
    return null;
  }
}
export const ADMIN_KEY = LINK_ADMIN || (ON_STAFF_PAGE ? storedAdmin() : null);
/** True when the staff key came from this browser rather than from the page's link. */
export const ADMIN_KEY_REMEMBERED = !LINK_ADMIN && !!ADMIN_KEY;
export function rememberAdminKey(value) {
  try {
    localStorage.setItem(STAFF_STORE, String(value).trim());
  } catch {}
}
export function forgetAdminKey() {
  try {
    localStorage.removeItem(STAFF_STORE);
  } catch {}
}

const HEADERS = [
  ['x-access-key', ACCESS_KEY],
  ['x-student-token', STUDENT_TOKEN],
  ['x-admin-key', ADMIN_KEY],
].filter(([, v]) => v);

if (HEADERS.length) {
  const native = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url ?? '';
    const own = url.startsWith('/') ? !url.startsWith('//') : url.startsWith(location.origin + '/');
    if (own) {
      const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
      for (const [name, value] of HEADERS) headers.set(name, value);
      init = { ...init, headers };
    }
    return native(input, init);
  };
}

/** A same-origin URL with the key (and a student's link) in it, for what cannot send a header: <img>, <video>, downloads. */
export function withKey(url) {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return url;
  const add = [ACCESS_KEY && `key=${encodeURIComponent(ACCESS_KEY)}`, STUDENT_TOKEN && `s=${encodeURIComponent(STUDENT_TOKEN)}`].filter(Boolean);
  return add.length ? `${url}${url.includes('?') ? '&' : '?'}${add.join('&')}` : url;
}

/** The same page's link parameters (key, s, admin), for a link to another page of the lab. */
export function keepKeys(path) {
  const add = [['key', ACCESS_KEY], ['admin', LINK_ADMIN]].filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`);
  return add.length ? `${path}${path.includes('?') ? '&' : '?'}${add.join('&')}` : path;
}
