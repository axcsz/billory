// 接口请求：超时、会话代次校验、401 回登录页。app.js 注入代次读取与过期回调。
export function staleError() {
  const err = new Error("会话已退出");
  err.stale = true;
  return err;
}

export function createApi({ getGeneration, onUnauthorized }) {
  return async function api(path, options = {}) {
    const generation = getGeneration();
    const { timeout = 15000, ...fetchOptions } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let res, data;
    try {
      res = await fetch(path, {
        headers: { "content-type": "application/json" },
        ...fetchOptions,
        signal: controller.signal,
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      if (generation !== getGeneration()) throw staleError();
      if (err.name === "AbortError") throw new Error("请求超时，检查网络后重试。");
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (generation !== getGeneration()) throw staleError();
    if (!res.ok || data.ok === false) {
      if (res.status === 401 && !["/api/login", "/api/setup", "/api/password"].includes(path)) {
        onUnauthorized();
      }
      throw new Error(data.error || `请求失败（${res.status}）`);
    }
    return data;
  };
}
