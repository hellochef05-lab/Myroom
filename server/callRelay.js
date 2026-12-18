const credentialLifetime = 3600;

export function createCallRelay({ keyId, apiToken, fetchImpl = fetch, now = Date.now }) {
  if (!keyId || !apiToken) return null;
  const entries = new Map();

  return deviceId => {
    const time = now();
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= time) entries.delete(id);
    }
    const cached = entries.get(deviceId);
    if (cached) return cached.result;

    const url = `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`;
    const entry = { expiresAt: Infinity };
    entry.result = Promise.resolve().then(async () => {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: credentialLifetime }),
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) throw new Error("Relay credentials unavailable");
      const { iceServers } = await response.json();
      if (!Array.isArray(iceServers) || !iceServers.some(server => (
        server?.username && server?.credential && [server.urls].flat().some(url => /^turns?:/i.test(url))
      ))) throw new Error("Invalid relay credentials");
      entry.expiresAt = now() + (credentialLifetime - 300) * 1000;
      return iceServers;
    }).catch(error => {
      entries.delete(deviceId);
      throw error;
    });
    entries.set(deviceId, entry);
    return entry.result;
  };
}

export function createTurnixRelay({ apiToken, fetchImpl = fetch, now = Date.now }) {
  if (!apiToken) return null;
  const entries = new Map();

  return deviceId => {
    const time = now();
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= time) entries.delete(id);
    }
    const cached = entries.get(deviceId);
    if (cached) return cached.result;

    const entry = { expiresAt: Infinity };
    entry.result = Promise.resolve().then(async () => {
      const response = await fetchImpl("https://turnix.io/api/v1/credentials/ice", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: credentialLifetime }),
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) throw new Error("Relay credentials unavailable");
      const { iceServers, expiresAt } = await response.json();
      const expiry = Date.parse(expiresAt);
      const currentTime = now();
      if (!Number.isFinite(expiry) || expiry <= currentTime + 60_000 || !Array.isArray(iceServers)) {
        throw new Error("Invalid relay credentials");
      }
      const servers = iceServers.flatMap(server => {
        const urls = [server?.urls].flat().filter(url => typeof url === "string");
        const turnUrls = urls.filter(url => /^turns?:/i.test(url));
        const stunUrls = urls.filter(url => /^stuns?:/i.test(url));
        const valid = [];
        if (stunUrls.length) valid.push({ urls: stunUrls });
        if (turnUrls.length && typeof server.username === "string" && server.username &&
            typeof server.credential === "string" && server.credential) {
          valid.push({ urls: turnUrls, username: server.username, credential: server.credential });
        }
        return valid;
      });
      if (!servers.some(server => server.username)) throw new Error("Invalid relay credentials");
      entry.expiresAt = Math.min(expiry - 60_000, currentTime + (credentialLifetime - 300) * 1000);
      return servers;
    }).catch(error => {
      entries.delete(deviceId);
      throw error;
    });
    entries.set(deviceId, entry);
    return entry.result;
  };
}

