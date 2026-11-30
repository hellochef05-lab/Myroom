const DEFAULT_API_TIMEOUT_MS = 45000;

export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function apiFetch(url, options = {}, config = {}) {
  const { retries = 4, timeoutMs = DEFAULT_API_TIMEOUT_MS } = config;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok && response.status >= 500 && attempt < retries) {
        await wait(900 * (attempt + 1));
        continue;
      }

      return response;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;

      if (attempt < retries) {
        await wait(900 * (attempt + 1));
        continue;
      }
    }
  }

  if (lastError?.name === "AbortError") {
    throw new Error("Still connecting on a slow network. Keep the app open — it will retry.");
  }

  throw lastError || new Error("Network request failed. Please check your internet connection.");
}

export function readLocalJson(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}
