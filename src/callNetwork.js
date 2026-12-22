// Warm once when the room opens; calls share an in-flight lookup rather than
// racing negotiation against an unobserved background fetch.
export function createIceConfigLoader(url, {
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  timeoutMs = 4000,
  requestOptions = {},
} = {}) {
  let pending;
  let cached;
  let expiresAt = 0;
  return () => {
    if (cached && now() < expiresAt) return Promise.resolve(cached);
    if (pending) return pending;
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Call route lookup timed out'));
      }, timeoutMs);
    });
    const request = Promise.resolve().then(() => fetchImpl(url, {
      ...requestOptions, cache: 'no-store', signal: controller.signal,
    })).then(async response => {
      if (!response.ok) throw new Error('Call route lookup failed');
      const data = await response.json();
      if (!Array.isArray(data?.iceServers) || (data.relayConfigured && !isFreshCallRelay(data, now()))) {
        throw new Error('Invalid call routes');
      }
      return data;
    });
    pending = Promise.race([request, timeout]).then(data => {
      cached = data;
      // Retry absent relay configuration soon after an administrator enables it.
      expiresAt = data.relayConfigured
        ? Math.min(now() + 60000, Date.parse(data.expiresAt) - 60000)
        : now() + 10000;
      return data;
    }).finally(() => {
      clearTimeout(timer);
      pending = undefined;
    });
    return pending;
  };
}

export function getRelayServers(servers) {
  return (Array.isArray(servers) ? servers : []).flatMap(server => {
    const urls = [server?.urls].flat().filter(url => typeof url === 'string' && /^turns?:/i.test(url));
    return urls.length && server.username && server.credential ? [{ ...server, urls }] : [];
  });
}

export function isFreshCallRelay(data, now = Date.now()) {
  return data?.relayConfigured === true &&
    Date.parse(data.expiresAt) > now + 60000 &&
    getRelayServers(data.iceServers).length > 0;
}

// Don't hold up an answer for a slow credential request. The lookup can
// finish in the background and supply the next ICE recovery attempt.
export async function waitForCallRoutes(lookup, maxWaitMs = 350) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(lookup).catch(() => null),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), maxWaitMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function selectCallIceConfig(data, stunServers, fallbackServers, preferRelay = false, now = Date.now()) {
  if (!isFreshCallRelay(data, now)) {
    return { iceServers: [...stunServers, ...fallbackServers], iceTransportPolicy: 'all' };
  }
  return preferRelay
    ? { iceServers: getRelayServers(data.iceServers), iceTransportPolicy: 'relay' }
    : { iceServers: [...data.iceServers, ...stunServers], iceTransportPolicy: 'all' };
}

export function isCallTransportConnected(pc) {
  return pc?.connectionState
    ? pc.connectionState === 'connected'
    : ['connected', 'completed'].includes(pc?.iceConnectionState);
}

export function isCandidateForDescription(candidate, description) {
  if (!description) return false;
  const fragment = candidate.usernameFragment || candidate.candidate?.match(/\bufrag\s+(\S+)/)?.[1];
  if (!fragment) return true;
  const offerFragments = [...(description.sdp ?? '').matchAll(/^a=ice-ufrag:(\S+)/gm)];
  return !offerFragments.length || offerFragments.some(match => match[1] === fragment);
}

export function connectedCallStatus(isVideo, videoPlaying) {
  if (!isVideo) return 'Audio call connected';
  return videoPlaying ? 'Video call connected' : 'Call connected · Waiting for video…';
}

const VIDEO_MAX_FRAME_RATE = 24;

export const callVideoConstraints = (facingMode) => ({
  facingMode: { ideal: facingMode },
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: VIDEO_MAX_FRAME_RATE, max: VIDEO_MAX_FRAME_RATE },
});

// Browser congestion control can reduce further below these ceilings. Parameter
// support varies (notably Safari), so an unsupported limit must not end a call.
export async function applyCallBandwidthLimits(pc) {
  await Promise.all((pc?.getSenders?.() || []).map(async sender => {
    const kind = sender.track?.kind;
    if (!['audio', 'video'].includes(kind)) return;
    try {
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) return;
      for (const encoding of parameters.encodings) {
        const ceiling = kind === 'audio' ? 32000 : 1200000;
        encoding.maxBitrate = Math.min(encoding.maxBitrate ?? ceiling, ceiling);
        if (kind === 'video') {
          encoding.maxFramerate = Math.min(encoding.maxFramerate ?? VIDEO_MAX_FRAME_RATE, VIDEO_MAX_FRAME_RATE);
        }
      }
      await sender.setParameters(parameters);
    } catch {
      // Retain the negotiated browser defaults if RTP parameter changes fail.
    }
  }));
}
