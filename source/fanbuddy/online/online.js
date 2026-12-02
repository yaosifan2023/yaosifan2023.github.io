(() => {
  const storageName = "fanbuddy-online-v1";
  const services = new Map();
  const pending = new Map();
  const text = new TextEncoder();
  const skills = fetch("./skills.json", { credentials: "omit" }).then((response) => response.json());
  const json = (value, status = 200) => Response.json(value, { status });
  const frame = (name, data) => text.encode("event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n");

  class RequestError extends Error {
    constructor(message, status = 422) {
      super(message);
      this.status = status;
    }
  }

  function read() {
    return JSON.parse(localStorage.getItem(storageName) || '{"nextId":1,"threads":{}}');
  }

  function write(store) {
    try {
      localStorage.setItem(storageName, JSON.stringify(store));
    } catch {
      throw new RequestError("无法保存浏览器历史，请检查可用空间。", 507);
    }
  }

  function connection(config) {
    let base;
    try {
      base = new URL(config.base_url.trim());
    } catch {
      throw new RequestError("请输入有效的 HTTPS API 基础地址。");
    }
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) {
      throw new RequestError("在线版需要不含用户名、密码和参数的 HTTPS API 地址。");
    }
    const path = base.pathname.replace(/\/+$/, "").replace(/\/(?:models|chat\/completions)$/, "");
    base.pathname = path || (base.hostname === "api.deepseek.com" ? "/" : "/v1");
    const key = config.api_key?.trim();
    const name = config.name?.trim();
    if (!name || !key || !/^[\x21-\x7e]+$/.test(key)) throw new RequestError("请填写服务名称和有效的 API Key。");
    return { base: base.href.replace(/\/$/, ""), key, name };
  }

  async function upstream(service, path, signal, body) {
    const headers = { Authorization: "Bearer " + service.key };
    if (body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(service.base + path, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: "omit",
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new RequestError("浏览器无法访问该接口。请检查地址，或换用支持网页跨域访问的服务商。", 502);
    }
    if (!response.ok) {
      await response.body?.cancel();
      const detail = {
        400: "服务拒绝该请求，请检查模型是否支持对话。",
        401: "API Key 验证失败。",
        403: "当前密钥无权访问此接口。",
        404: "找不到接口或模型，请检查基础地址。",
        429: "模型服务限流或额度不足。",
      }[response.status];
      throw new RequestError(detail || "模型服务请求失败（HTTP " + response.status + "）。", response.status);
    }
    return response;
  }

  function options() {
    return [...services.values()].flatMap((service) =>
      [...service.models].map(([id, name]) => ({ id, name, provider: service.name })));
  }

  function findModel(id) {
    for (const service of services.values()) {
      if (service.models.has(id)) return { service, actual: service.models.get(id) };
    }
    throw new RequestError("请先在模型菜单中添加并选择在线模型。");
  }

  async function discover(service, signal) {
    const response = await upstream(service, "/models", signal);
    const data = await response.json();
    const models = [...new Set(Array.isArray(data.data)
      ? data.data.map((model) => model?.id).filter((id) => typeof id === "string" && id.trim())
      : [])];
    if (!models.length) throw new RequestError("服务没有返回可选模型。");
    return models;
  }

  async function* upstreamText(response) {
    if (!response.body) throw new RequestError("模型没有返回内容。", 502);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          if (finished) return;
          throw new RequestError("模型连接提前结束，请重试。", 502);
        }
        buffer += value;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline).trimEnd();
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (raw === "[DONE]") return;
          const packet = JSON.parse(raw);
          if (packet.error) throw new RequestError("模型服务中断了回复。", 502);
          const choice = packet.choices?.[0];
          const delta = choice?.delta?.content;
          if (choice?.finish_reason === "content_filter") throw new RequestError("模型未能完成回复。", 422);
          if (typeof delta === "string" && delta) yield delta;
          if (["stop", "length"].includes(choice?.finish_reason)) finished = true;
        }
      }
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  async function streamChat(data, signal) {
    const { service, actual } = findModel(data.model);
    const prompt = data.prompt?.trim();
    if (!prompt || prompt.length > 4000) throw new RequestError("请输入有效的任务内容。");
    const thread = data.thread_id ? read().threads[data.thread_id] : undefined;
    if (data.thread_id && !thread) throw new RequestError("找不到这段会话。", 404);

    const skill = (await skills).find((item) => item.id === data.skill);
    const instruction = "你是一个中文工作助手。直接回答问题，日常回复省略自我介绍。";
    const messages = [{ role: "system", content: skill ? instruction + "\n" + skill.instructions : instruction }];
    for (const entry of thread?.entries.slice(-12) ?? []) {
      messages.push({ role: "user", content: entry.prompt }, { role: "assistant", content: entry.reply });
    }
    messages.push({ role: "user", content: prompt });
    const response = await upstream(service, "/chat/completions", signal, {
      model: actual, messages, stream: true,
    });
    return new Response(new ReadableStream({
      async start(controller) {
        const parts = [];
        try {
          controller.enqueue(frame("meta", { model: actual, thread_id: data.thread_id }));
          for await (const delta of upstreamText(response)) {
            parts.push(delta);
            controller.enqueue(frame("delta", { text: delta }));
          }
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          const reply = parts.join("").trim();
          if (!reply) throw new RequestError("模型没有返回可显示的回复，请换一个对话模型重试。");
          const latest = read();
          const id = latest.nextId++;
          const threadId = data.thread_id || id;
          const current = latest.threads[threadId];
          if (thread && (!current || thread.entries.at(-1).id !== current.entries.at(-1).id)) {
            throw new RequestError("会话已在其他页面中修改，请重新打开会话。", 409);
          }
          const entry = { id, thread_id: threadId, prompt, reply };
          latest.threads[threadId] = { title: current?.title ?? null, updated_at: new Date().toISOString(),
            entries: [...(current?.entries ?? []), entry] };
          write(latest);
          controller.enqueue(frame("done", entry));
          controller.close();
        } catch (error) {
          if (signal?.aborted) controller.error(error);
          else {
            controller.enqueue(frame("error", { detail: error instanceof RequestError ? error.message : "模型回复中断，请重试。" }));
            controller.close();
          }
        }
      },
    }), { headers: { "Content-Type": "text/event-stream" } });
  }

  async function handle(path, init) {
    const method = init.method || "GET";
    const data = init.body ? JSON.parse(init.body) : {};
    if (path === "/api/config" && method === "GET") {
      return json({ model: null, model_options: options() });
    }
    if (path === "/api/skills" && method === "GET") return json(await skills);
    if (path === "/api/conversations" && method === "GET") {
      const list = Object.values(read().threads)
        .sort((a, b) => b.entries.at(-1).id - a.entries.at(-1).id)
        .map((item) => ({ thread_id: item.entries[0].thread_id, prompt: item.entries[0].prompt,
          title: item.title, updated_at: item.updated_at }));
      return json(list);
    }
    const threadRoute = /^\/api\/history\/([0-9]+)$/.exec(path);
    if (threadRoute) {
      const store = read();
      const id = threadRoute[1];
      const thread = store.threads[id];
      if (!thread) throw new RequestError("找不到这段会话。", 404);
      if (method === "GET") return json(thread.entries);
      if (method === "PATCH") {
        const title = data.title?.trim().replace(/\s+/g, " ");
        if (!title || title.length > 60) throw new RequestError("请输入 1 至 60 个字的会话名称。");
        thread.title = title;
        write(store);
        return json({ title });
      }
      if (method === "DELETE") {
        delete store.threads[id];
        write(store);
        return new Response(null, { status: 204 });
      }
    }
    if (path === "/api/providers/discover" && method === "POST") {
      const service = connection(data);
      const models = await discover(service, init.signal);
      pending.clear();
      pending.set(service.name, { ...service, models });
      return json({ models });
    }
    if (path === "/api/providers" && method === "POST") {
      const service = connection(data);
      const verified = pending.get(service.name);
      const chosen = [...new Set(data.models ?? [])];
      if (!verified || verified.base !== service.base || verified.key !== service.key ||
          !chosen.length || chosen.some((id) => !verified.models.includes(id))) {
        throw new RequestError("请先验证服务，再勾选要添加的模型。");
      }
      let existing = services.get(service.name);
      if (existing && (existing.base !== service.base || existing.key !== service.key)) {
        throw new RequestError("该名称已用于其他服务配置，请换一个名称。", 409);
      }
      if (!existing) {
        existing = { ...service, models: new Map() };
        services.set(service.name, existing);
      }
      for (const model of chosen) {
        if (![...existing.models.values()].includes(model)) existing.models.set("custom:" + crypto.randomUUID(), model);
      }
      pending.delete(service.name);
      return json({ name: service.name, model_options: options().filter((entry) => entry.provider === service.name) }, 201);
    }
    if (path === "/api/models" && method === "DELETE") {
      const { service } = findModel(data.model);
      service.models.delete(data.model);
      if (!service.models.size) services.delete(service.name);
      return new Response(null, { status: 204 });
    }
    if (path === "/api/chat/stream" && method === "POST") return streamChat(data, init.signal);
    throw new RequestError("接口不存在。", 404);
  }

  window.fanOnlineFetch = async (path, init = {}) => {
    try {
      return await handle(path, init);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      return json({ detail: error instanceof RequestError ? error.message : "在线请求失败，请稍后重试。" },
        error instanceof RequestError ? error.status : 500);
    }
  };
})();

