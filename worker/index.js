// Minimal delivery API for on-device processing (pre-trial, 2026-12-02).
//
// The kiosk removes the background on the iPad and composes the final photo
// itself, so the server only has to hand out a session id, store the finished
// JPEG in R2 and serve it back through an expiring download token. This
// implements the subset of the FastAPI contract (docs/API_REFERENCE.md) that
// the kiosk and the /d/<token> page call. Everything else is static assets.
//
// Publicity copies (2026-12-08): the booth notice tells visitors that using it
// lets Accurova and Little Red Dot Tours keep their photo for publicity. Each
// result is also stored at publicity/<Singapore date>/<publicityKey>.jpg, which
// the results/ lifecycle rule does not touch. publicityKey is derived from the
// download token, so a removal request quoting the link finds the file
// (see docs/PRIVACY.md). The visitor's link still expires after LINK_HOURS.

const LINK_HOURS = 24;
const MAX_BYTES = 25 * 1024 * 1024;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const NOTICE_VERSION = '2026-12-08';
const SGT_OFFSET_MS = 8 * 3600 * 1000;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
const fail = (status, detail) => json({ detail }, status);

function randomId(bytes = 18) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** JPEG width and height from the SOF marker, without decoding. */
function jpegSize(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    i += 2 + length;
  }
  return null;
}

/** First 32 hex characters of SHA-256(token): names the publicity copy without exposing the link. */
async function publicityKey(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function storePublicityCopy(env, token, bytes, meta) {
  const now = new Date();
  const day = new Date(now.getTime() + SGT_OFFSET_MS).toISOString().slice(0, 10);
  await env.RESULTS.put(`publicity/${day}/${await publicityKey(token)}.jpg`, bytes, {
    httpMetadata: { contentType: 'image/jpeg' },
    customMetadata: { ...meta, createdAt: now.toISOString(), noticeVersion: NOTICE_VERSION },
  });
}

async function createSession(request) {
  const body = await request.json().catch(() => ({}));
  const templateId = typeof body.templateId === 'string' ? body.templateId.slice(0, 80) : '';
  if (!templateId) return fail(422, 'templateId is required.');
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  return json({ sessionId: randomId(12), templateId, status: 'active', hasResult: false, expiresAt });
}

async function storeResult(request, env, sessionId) {
  const type = request.headers.get('Content-Type') || '';
  if (!type.startsWith('image/jpeg')) return fail(415, 'The result must be a JPEG.');
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return fail(413, 'The image is empty or too large.');
  const size = jpegSize(bytes);
  if (!size) return fail(415, 'The result is not a readable JPEG.');

  const token = randomId(24);
  const expiresAt = new Date(Date.now() + LINK_HOURS * 3600 * 1000).toISOString();
  await env.RESULTS.put(`results/${token}.jpg`, bytes, {
    httpMetadata: { contentType: 'image/jpeg' },
    customMetadata: { sessionId, expiresAt, width: String(size.width), height: String(size.height) },
  });
  try {
    // The visitor's download must not fail because the publicity copy did.
    await storePublicityCopy(env, token, bytes, { sessionId, width: String(size.width), height: String(size.height) });
  } catch (error) {
    console.error('publicity copy failed', error);
  }
  const imageUrl = `/api/download/${token}`;
  return json({
    sessionId,
    token,
    imageUrl,
    infoUrl: `${imageUrl}/info`,
    width: size.width,
    height: size.height,
    expiresAt,
  });
}

async function findResult(env, token, withBody) {
  if (!TOKEN.test(token)) return null;
  const key = `results/${token}.jpg`;
  const object = withBody ? await env.RESULTS.get(key) : await env.RESULTS.head(key);
  if (!object) return null;
  if (Date.parse(object.customMetadata?.expiresAt ?? '') < Date.now()) return null;
  return object;
}

async function handleApi(request, env, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  const method = request.method;

  if (method === 'GET' && parts[1] === 'health') return json({ status: 'ok', mode: 'on-device' });
  if (method === 'POST' && parts[1] === 'session' && parts[2] === 'create') return createSession(request);
  if (parts[1] === 'session' && parts.length === 4) {
    const [, , sessionId, action] = parts;
    if (method === 'PUT' && action === 'result') return storeResult(request, env, sessionId);
    if (method === 'POST' && action === 'complete') return json({ sessionId, status: 'complete' });
  }
  if (method === 'GET' && parts[1] === 'download' && parts[2]) {
    const token = decodeURIComponent(parts[2]);
    const wantsInfo = parts[3] === 'info';
    const object = await findResult(env, token, !wantsInfo);
    if (!object) return fail(404, 'This link has expired or does not exist.');
    const meta = object.customMetadata ?? {};
    if (wantsInfo) {
      return json({
        templateId: 'little-red-dot-tours',
        width: Number(meta.width) || 0,
        height: Number(meta.height) || 0,
        expiresAt: meta.expiresAt,
        imageUrl: `/api/download/${token}`,
      });
    }
    return new Response(object.body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Disposition': `inline; filename="little-red-dot-tours-${token.slice(0, 8)}.jpg"`,
        'Cache-Control': 'private, max-age=3600',
      },
    });
  }
  return fail(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env, url);
      } catch {
        return fail(500, 'The photobooth service hit an error.');
      }
    }
    return env.ASSETS.fetch(request);
  },
};
