/**
 * BEST WEATHER — APNs HTTP/2 Provider JWT (ES256) with 50-minute cache
 * Prevents Apple 429 TooManyProviderTokenUpdates rejections.
 */

const APNS_JWT_TTL_SEC = 50 * 60; // 50 min (Apple allows up to 60 min)
let _cachedJwt = { token: '', exp: 0, keyId: '', teamId: '' };

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj) {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem) {
  const clean = String(pem || '')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export function resetApnsJwtCache() {
  _cachedJwt = { token: '', exp: 0, keyId: '', teamId: '' };
}

export async function getApnsProviderJwt({ keyP8, keyId, teamId }, nowSec = Math.floor(Date.now() / 1000)) {
  if (
    _cachedJwt.token &&
    _cachedJwt.keyId === keyId &&
    _cachedJwt.teamId === teamId &&
    nowSec < _cachedJwt.exp
  ) {
    return _cachedJwt.token;
  }

  const keyData = pemToArrayBuffer(keyP8);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const headerB64 = base64UrlEncodeJson({ alg: 'ES256', kid: keyId });
  const claimsB64 = base64UrlEncodeJson({ iss: teamId, iat: nowSec });
  const signingInput = `${headerB64}.${claimsB64}`;

  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );

  const token = `${signingInput}.${base64UrlEncodeBytes(new Uint8Array(signature))}`;
  _cachedJwt = { token, exp: nowSec + APNS_JWT_TTL_SEC, keyId, teamId };
  return token;
}

export async function sendApnsNotification({ deviceToken, apnsEnv, payload, env, fetchImpl = fetch }) {
  if (!env?.APNS_KEY_P8 || !env?.APNS_KEY_ID || !env?.APNS_TEAM_ID || !env?.APNS_BUNDLE_ID) {
    throw new Error('Missing APNs credentials in Worker secrets');
  }
  const jwt = await getApnsProviderJwt({
    keyP8: env.APNS_KEY_P8,
    keyId: env.APNS_KEY_ID,
    teamId: env.APNS_TEAM_ID
  });
  const host = apnsEnv === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const url = `https://${host}/3/device/${deviceToken}`;

  const apnsBody = {
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: 'default',
      'thread-id': payload.type || 'bw-weather'
    },
    tab: payload.data?.tab || 'tab-overview',
    type: payload.type || 'alert'
  };

  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'authorization': `bearer ${jwt}`,
      'apns-topic': env.APNS_BUNDLE_ID,
      'apns-push-type': 'alert',
      'apns-priority': payload.isEmergency ? '10' : '5',
      'apns-collapse-id': String(payload.tag || payload.type || 'bw').slice(0, 64),
      'content-type': 'application/json'
    },
    body: JSON.stringify(apnsBody)
  });

  if (res.status === 200) {
    return { ok: true, statusCode: 200 };
  }
  const reason = await res.text().catch(() => '');
  return {
    ok: false,
    statusCode: res.status,
    unregistered: res.status === 410 || reason.includes('BadDeviceToken') || reason.includes('Unregistered'),
    error: reason.slice(0, 200)
  };
}

/**
 * Sendet ein Start-, Update- oder End-Signal für eine iOS Live Activity via APNs HTTP/2.
 * Erwartet den fertigen JSON-String aus `core/liveActivity.js` (`buildApnsLiveActivityBody`).
 */
export async function sendApnsLiveActivity({
  token, apnsEnv, apnsBodyJson, priority = 5, collapseId = 'bw-la', env, fetchImpl = fetch
}) {
  if (!env?.APNS_KEY_P8 || !env?.APNS_KEY_ID || !env?.APNS_TEAM_ID || !env?.APNS_BUNDLE_ID) {
    throw new Error('Missing APNs credentials in Worker secrets');
  }
  const body = typeof apnsBodyJson === 'string' ? apnsBodyJson : JSON.stringify(apnsBodyJson);
  if (new TextEncoder().encode(body).length > 4096) {
    return { ok: false, statusCode: 413, unregistered: false, error: 'Live Activity payload exceeds 4096 bytes' };
  }
  const jwt = await getApnsProviderJwt({
    keyP8: env.APNS_KEY_P8,
    keyId: env.APNS_KEY_ID,
    teamId: env.APNS_TEAM_ID
  });
  const host = apnsEnv === 'sandbox' ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
  const url = `https://${host}/3/device/${token}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'authorization': `bearer ${jwt}`,
      'apns-topic': `${env.APNS_BUNDLE_ID}.push-type.liveactivity`,
      'apns-push-type': 'liveactivity',
      'apns-priority': String(priority === 10 ? 10 : 5),
      'apns-collapse-id': String(collapseId || 'bw-la').slice(0, 64),
      'content-type': 'application/json'
    },
    body
  });
  if (res.status === 200) {
    return { ok: true, statusCode: 200 };
  }
  const reason = await res.text().catch(() => '');
  return {
    ok: false,
    statusCode: res.status,
    unregistered: res.status === 410 || reason.includes('BadDeviceToken') || reason.includes('Unregistered'),
    error: reason.slice(0, 200)
  };
}
