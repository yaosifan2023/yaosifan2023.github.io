const byId = (id) => document.getElementById(id);
const form = byId("composer");
const input = byId("prompt");
const send = form.querySelector(".send");
const status = byId("form-status");
const sidebar = byId("sidebar");
const menu = byId("menu");
const picker = byId("model-picker");
const conversation = byId("conversation");
const jumpLatest = byId("jump-latest");
const deleteDialog = byId("delete-dialog");
const confirmDelete = byId("confirm-delete");
const cancelDelete = byId("cancel-delete");
const renameDialog = byId("rename-dialog");
const titleInput = byId("conversation-title");
const saveTitle = byId("confirm-rename");
const cancelRename = byId("cancel-rename");
const recentList = byId("recent-list");
const fullHistory = byId("history-list");
const moreHistory = byId("more-history");
const recentLimit = 3;
const relativeTime = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
let threads = [];
let historyRequest = 0;
let pendingRename = null;
let pendingDelete = null;
let selectedSkill = null;
let selectedModel = null;
let threadId = null;
let navigation = 0;
let pendingReply = null;

async function fetchJson(url, options) {
  const response = await window.fanOnlineFetch(url, options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "请求失败，请重试。");
  }
  return data;
}

function jsonRequest(method, body) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

function show(view, title) {
  if (pendingReply) {
    pendingReply.controller.abort();
    pendingReply.bubbles.forEach((bubble) => bubble.remove());
    conversation.removeAttribute("aria-busy");
    setConversation(threadId);
  }
  navigation += 1;
  for (const id of ["dashboard", "history-view", "skills-view"]) byId(id).hidden = id !== view;
  byId("crumb").textContent = title;
  updateActiveThread();
  for (const [id, target] of [["home", "dashboard"], ["history", "history-view"], ["skills", "skills-view"]]) {
    byId(id).classList.toggle("active", view === target);
    if (view === target) byId(id).setAttribute("aria-current", "page");
    else byId(id).removeAttribute("aria-current");
  }
  sidebar.classList.remove("open");
  menu.setAttribute("aria-expanded", "false");
  picker.open = false;
  status.hidden = true;
  const target = view === "dashboard" && threadId ? "#task-" + threadId : location.pathname;
  window.history.replaceState(null, "", target);
}

function setConversation(id, generating = false) {
  threadId = id;
  const chatting = id !== null || generating;
  conversation.hidden = !chatting;
  document.querySelector(".hero").hidden = chatting;
  document.querySelector(".quick").hidden = chatting;
  input.placeholder = chatting ? "继续提问…" : "今天想完成什么？";
  updateScrollControls();
}

function nearLatest() {
  return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 90;
}

function updateScrollControls() {
  jumpLatest.hidden = conversation.hidden || nearLatest();
}

function scrollToLatest() {
  conversation.scrollTop = conversation.scrollHeight;
  updateScrollControls();
}

conversation.addEventListener("scroll", updateScrollControls, { passive: true });
jumpLatest.addEventListener("click", scrollToLatest);

function setGenerating(generating) {
  send.type = generating ? "button" : "submit";
  send.classList.toggle("stop", generating);
  send.textContent = generating ? "■" : "↑";
  send.setAttribute("aria-label", generating ? "停止生成" : "发送任务");
  send.title = generating ? "停止生成" : "发送任务";
}

send.addEventListener("click", () => {
  pendingReply?.controller.abort();
});

function addCopyAction(bubble) {
  const copy = document.createElement("button");
  const icon = document.createElement("span");
  copy.type = "button";
  copy.className = "copy-reply";
  icon.className = "copy-icon";
  icon.setAttribute("aria-hidden", "true");
  copy.append(icon);
  let feedbackTimer;

  function setCopyState(state, label) {
    copy.dataset.state = state;
    copy.title = label;
    copy.setAttribute("aria-label", label);
  }

  setCopyState("idle", "复制回复");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(bubble.querySelector("p").textContent);
      setCopyState("success", "已复制");
    } catch {
      setCopyState("error", "复制失败，请重试");
    }
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => setCopyState("idle", "复制回复"), 1800);
  });
  bubble.append(copy);
}

function appendTurn(entry) {
  return [[true, entry.prompt], [false, entry.reply]].map(([isUser, text]) => {
    const bubble = document.createElement("article");
    bubble.className = isUser ? "chat-bubble chat-user" : "chat-bubble";
    const content = document.createElement("p");
    content.textContent = text;
    bubble.append(content);
    if (!isUser && text) addCopyAction(bubble);
    conversation.append(bubble);
    return bubble;
  });
}

async function readReply(body, signal, onText) {
  const response = await window.fanOnlineFetch("/api/chat/stream", { ...jsonRequest("POST", body), signal });
  if (!response.ok) {
    const error = await response.json();
    throw new Error(typeof error.detail === "string" ? error.detail : "请求失败，请重试。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("回复中途断开，请重试。");
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const [event, data] = frame.split("\n", 2);
        const payload = JSON.parse(data.slice("data: ".length));
        if (event === "event: delta") onText(payload.text);
        if (event === "event: done") return payload;
        if (event === "event: error") throw new Error(payload.detail);
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function resetConversation() {
  setConversation(null);
  selectSkill(null);
  conversation.replaceChildren();
  input.value = "";
  show("dashboard", "工作台");
}

menu.addEventListener("click", () => {
  menu.setAttribute("aria-expanded", String(sidebar.classList.toggle("open")));
});
byId("home").addEventListener("click", () => show("dashboard", threadId ? "对话" : "工作台"));
byId("new-task").addEventListener("click", () => {
  resetConversation();
  input.focus();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!pendingReply) form.requestSubmit();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = input.value.trim();
  if (!prompt || pendingReply) return;
  const submittedValue = input.value;
  const currentNavigation = navigation;
  const currentThread = threadId;
  const controller = new AbortController();
  setConversation(currentThread, true);
  conversation.setAttribute("aria-busy", "true");
  const bubbles = appendTurn({ prompt, reply: "" });
  const reply = bubbles[1].querySelector("p");
  bubbles[1].hidden = true;
  pendingReply = { controller, bubbles };
  status.textContent = "正在生成回复…";
  status.hidden = false;
  setGenerating(true);
  scrollToLatest();

  let saved = false;
  try {
    const entry = await readReply({
      prompt, model: selectedModel, thread_id: currentThread, skill: selectedSkill?.id ?? null,
    }, controller.signal, (text) => {
      if (navigation !== currentNavigation) return;
      const shouldFollow = nearLatest();
      bubbles[1].hidden = false;
      reply.append(text);
      if (shouldFollow) scrollToLatest();
      else updateScrollControls();
    });
    if (navigation !== currentNavigation) return;
    saved = true;
    pendingReply = null;
    if (input.value === submittedValue) input.value = "";
    reply.textContent = entry.reply;
    reply.parentElement.hidden = false;
    const shouldFollow = nearLatest();
    addCopyAction(bubbles[1]);
    setConversation(entry.thread_id);
    show("dashboard", "对话");
    void refreshHistory();
    if (shouldFollow) scrollToLatest();
    if (window.matchMedia("(pointer: fine)").matches) input.focus({ preventScroll: true });
  } catch (error) {
    if (navigation !== currentNavigation) return;
    if (controller.signal.aborted) {
      status.textContent = "已停止生成，输入已保留。";
    } else {
      status.textContent = error instanceof TypeError ? "连接失败，请确认本地服务正在运行。" : error.message;
    }
    status.hidden = false;
  } finally {
    if (!saved) {
      bubbles.forEach((bubble) => bubble.remove());
      if (navigation === currentNavigation) setConversation(currentThread);
    }
    pendingReply = null;
    conversation.removeAttribute("aria-busy");
    setGenerating(false);
  }
});

async function openThread(id) {
  const currentNavigation = ++navigation;
  try {
    const entries = await fetchJson("/api/history/" + id);
    if (navigation !== currentNavigation) return;
    conversation.replaceChildren();
    entries.forEach(appendTurn);
    selectSkill(null);
    input.value = "";
    setConversation(id);
    show("dashboard", "对话");
    scrollToLatest();
  } catch (error) {
    if (navigation !== currentNavigation) return;
    const notice = byId("history-notice");
    notice.textContent = error.message;
    show("history-view", "历史任务");
  }
}

function threadTitle(entry) {
  const title = entry.title || entry.prompt.trim().replace(/\s+/g, " ");
  return title.length > 110 ? title.slice(0, 110) + "…" : title;
}

function updateActiveThread() {
  for (const row of document.querySelectorAll(".history-row")) {
    const active = threadId !== null && row.dataset.thread === String(threadId);
    const button = row.querySelector(".history-entry");
    if (active) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
  const active = threads.find((entry) => entry.thread_id === threadId);
  if (active && !byId("dashboard").hidden) byId("crumb").textContent = threadTitle(active);
}

function formatThreadTime(timestamp) {
  const date = new Date(timestamp);
  const elapsed = Math.max(0, Date.now() - date.getTime());
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return relativeTime.format(-minutes, "minute");
  if (minutes < 1440) return relativeTime.format(-Math.floor(minutes / 60), "hour");
  if (minutes < 10080) return relativeTime.format(-Math.floor(minutes / 1440), "day");
  return new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(date);
}

function historyRow(entry) {
  const row = document.createElement("div");
  const open = document.createElement("button");
  const label = document.createElement("span");
  const actions = document.createElement("details");
  const toggle = document.createElement("summary");
  const options = document.createElement("div");
  const rename = document.createElement("button");
  const remove = document.createElement("button");
  const title = threadTitle(entry);
  row.className = "history-row";
  row.dataset.thread = entry.thread_id;
  open.className = "history-entry";
  open.title = title;
  label.textContent = title;
  open.append(label);
  if (entry.updated_at) {
    const time = document.createElement("time");
    time.dateTime = entry.updated_at;
    time.textContent = formatThreadTime(entry.updated_at);
    open.append(time);
  }
  open.addEventListener("click", () => openThread(entry.thread_id));
  actions.className = "history-actions";
  options.className = "history-action-options";
  toggle.textContent = "⋯";
  toggle.setAttribute("aria-label", "会话操作：" + title);

  rename.textContent = "重命名";
  rename.addEventListener("click", () => {
    actions.open = false;
    pendingRename = { id: entry.thread_id, list: row.parentElement };
    titleInput.value = title.slice(0, titleInput.maxLength);
    byId("rename-error").hidden = true;
    toggle.focus();
    renameDialog.showModal();
    titleInput.select();
  });

  remove.className = "history-delete";
  remove.textContent = "删除会话";
  remove.addEventListener("click", () => {
    actions.open = false;
    pendingDelete = { id: entry.thread_id, row };
    byId("delete-preview").textContent = title;
    byId("delete-error").hidden = true;
    toggle.focus();
    deleteDialog.showModal();
  });
  options.append(rename, remove);
  actions.append(toggle, options);
  row.append(open, actions);
  return row;
}

function renderHistory() {
  recentList.textContent = threads.length ? "" : "还没有会话";
  recentList.append(...threads.slice(0, recentLimit).map(historyRow));
  fullHistory.textContent = threads.length ? "" : "还没有任务记录。";
  fullHistory.append(...threads.map(historyRow));
  moreHistory.hidden = threads.length <= recentLimit;
  moreHistory.textContent = "查看更多（" + threads.length + "）";
  updateActiveThread();
}

async function refreshHistory() {
  const request = ++historyRequest;
  try {
    const entries = await fetchJson("/api/conversations");
    if (request === historyRequest) {
      threads = entries;
      renderHistory();
    }
  } catch {
    if (request !== historyRequest || threads.length) return;
    recentList.textContent = "暂时无法加载会话";
    fullHistory.textContent = "加载失败，请重新打开历史任务。";
  }
}

renameDialog.addEventListener("close", () => { pendingRename = null; });
cancelRename.addEventListener("click", () => renameDialog.close());
renameDialog.addEventListener("cancel", (event) => {
  if (saveTitle.disabled) event.preventDefault();
});
byId("rename-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingRename || saveTitle.disabled) return;
  const { id, list } = pendingRename;
  const title = titleInput.value.trim();
  const error = byId("rename-error");
  if (!title) {
    error.textContent = "请输入会话名称。";
    error.hidden = false;
    titleInput.focus();
    return;
  }
  saveTitle.disabled = true;
  cancelRename.disabled = true;
  titleInput.readOnly = true;
  error.hidden = true;
  try {
    const result = await fetchJson("/api/history/" + id, jsonRequest("PATCH", { title }));
    historyRequest += 1;
    threads = threads.map((entry) => entry.thread_id === id ? { ...entry, title: result.title } : entry);
    renameDialog.close();
    renderHistory();
    list.querySelector('[data-thread="' + id + '"] .history-entry')?.focus();
  } catch (problem) {
    error.textContent = problem instanceof TypeError ? "保存失败，请重试。" : problem.message;
    error.hidden = false;
  } finally {
    saveTitle.disabled = false;
    cancelRename.disabled = false;
    titleInput.readOnly = false;
  }
});

deleteDialog.addEventListener("close", () => { pendingDelete = null; });
cancelDelete.addEventListener("click", () => deleteDialog.close());
deleteDialog.addEventListener("cancel", (event) => {
  if (confirmDelete.disabled) event.preventDefault();
});
byId("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingDelete || confirmDelete.disabled) return;
  const { id, row } = pendingDelete;
  confirmDelete.disabled = true;
  cancelDelete.disabled = true;
  byId("delete-error").hidden = true;
  try {
    const response = await window.fanOnlineFetch("/api/history/" + id, { method: "DELETE" });
    if (!response.ok && response.status !== 404) throw new Error();
    if (threadId === id) {
      pendingReply?.controller.abort();
      setConversation(null);
      conversation.replaceChildren();
      input.value = "";
      selectSkill(null);
      if (!byId("dashboard").hidden) show("dashboard", "工作台");
    }
    const list = row.parentElement;
    const neighbor = row.nextElementSibling || row.previousElementSibling;
    const neighborId = neighbor?.dataset.thread;
    historyRequest += 1;
    threads = threads.filter((entry) => entry.thread_id !== id);
    deleteDialog.close();
    renderHistory();
    const next = neighborId && list?.querySelector('[data-thread="' + neighborId + '"] .history-entry');
    (next || byId("history")).focus();
    byId("history-notice").textContent = "会话已删除。";
  } catch {
    byId("delete-error").textContent = "删除失败，请重试。";
    byId("delete-error").hidden = false;
  } finally {
    confirmDelete.disabled = false;
    cancelDelete.disabled = false;
    if (deleteDialog.open) confirmDelete.focus();
  }
});

document.addEventListener("click", (event) => {
  for (const actions of document.querySelectorAll(".history-actions[open]")) {
    if (!actions.contains(event.target)) actions.open = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || deleteDialog.open || renameDialog.open) return;
  for (const actions of document.querySelectorAll(".history-actions[open]")) {
    actions.open = false;
    actions.querySelector("summary").focus();
  }
});

function showHistory() {
  show("history-view", "历史任务");
  byId("history-notice").textContent = "";
  void refreshHistory();
}

byId("history").addEventListener("click", showHistory);
moreHistory.addEventListener("click", showHistory);
void refreshHistory();

function selectSkill(skill) {
  selectedSkill = skill;
  byId("active-skill").textContent = skill?.name ?? "";
  byId("clear-skill").hidden = !skill;
  for (const button of byId("skill-chips").children) {
    button.setAttribute("aria-pressed", String(button.dataset.skill === skill?.id));
  }
}

function useSkill(skill) {
  selectSkill(skill);
  show("dashboard", threadId ? "对话" : "工作台");
  input.focus();
}

async function showSkills() {
  show("skills-view", "技能库");
  const currentNavigation = navigation;
  const library = byId("skill-library");
  library.textContent = "加载中…";
  try {
    const skills = await fetchJson("/api/skills");
    if (navigation !== currentNavigation) return;
    library.replaceChildren();
    for (const skill of skills) {
      const card = document.createElement("article");
      const heading = document.createElement("h2");
      const description = document.createElement("p");
      const actions = document.createElement("div");
      const use = document.createElement("button");
      const download = document.createElement("a");
      card.className = "skill-card";
      actions.className = "skill-actions";
      heading.textContent = skill.name;
      description.textContent = skill.description;
      use.textContent = "使用技能";
      use.addEventListener("click", () => useSkill(skill));
      download.href = "./skills/" + encodeURIComponent(skill.id) + ".zip";
      download.textContent = "下载 ZIP";
      download.setAttribute("aria-label", "下载 " + skill.name + " 技能包");
      actions.append(use, download);
      card.append(heading, description, actions);
      library.append(card);
    }
  } catch {
    if (navigation === currentNavigation) library.textContent = "技能加载失败，请重试。";
  }
}

byId("skills").addEventListener("click", showSkills);
byId("composer-skill").addEventListener("click", showSkills);
byId("clear-skill").addEventListener("click", () => {
  selectSkill(null);
  input.focus();
});
fetchJson("/api/skills").then((skills) => {
  for (const skill of skills) {
    const chip = document.createElement("button");
    chip.dataset.skill = skill.id;
    chip.type = "button";
    chip.textContent = skill.name;
    chip.setAttribute("aria-pressed", "false");
    chip.addEventListener("click", () => useSkill(skill));
    byId("skill-chips").append(chip);
  }
}).catch(() => {});

const providerDialog = byId("provider-dialog");
const providerForm = byId("provider-form");
const providerStatus = byId("provider-status");
const verifyProvider = byId("verify-provider");
const saveProvider = byId("save-provider");
const cancelProvider = byId("cancel-provider");
const presetPicker = byId("provider-preset");
const providerName = byId("provider-name");
const providerUrl = byId("provider-url");
const providerKey = byId("provider-key");
const discovered = byId("discovered-models");
const discoveredOptions = byId("discovered-options");
const modelFilter = byId("model-filter");
const modelFilterEmpty = byId("model-filter-empty");
const modelChoices = byId("model-options");
const modelOptions = new Map();

const removeModelDialog = byId("remove-model-dialog");
const confirmRemoveModel = byId("confirm-remove-model");
const cancelRemoveModel = byId("cancel-remove-model");
let pendingModelRemoval = null;

function selectModel(model) {
  selectedModel = model;
  const label = modelOptions.get(model)?.name || "选择模型";
  byId("current-model").textContent = label;
  picker.querySelector("summary").setAttribute("aria-label", model ? "切换模型，当前为 " + label : label);
  for (const button of modelChoices.querySelectorAll("[data-model]")) {
    button.setAttribute("aria-pressed", String(button.dataset.model === model));
  }
}

function addModelOptions(options) {
  for (const model of options) {
    if (modelOptions.has(model.id)) continue;
    modelOptions.set(model.id, model);
    const row = document.createElement("div");
    const option = document.createElement("button");
    const name = document.createElement("span");
    const provider = document.createElement("small");
    row.className = "model-row";
    option.type = "button";
    option.className = "model-choice";
    option.dataset.model = model.id;
    name.textContent = model.name;
    provider.textContent = model.provider;
    option.title = model.name + " · " + model.provider;
    option.append(name, provider);
    option.addEventListener("click", () => {
      selectModel(model.id);
      picker.open = false;
      picker.querySelector("summary").focus();
    });
    row.append(option);
    if (model.id.startsWith("custom:")) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "model-remove";
      remove.textContent = "×";
      remove.title = "删除模型";
      remove.setAttribute("aria-label", "删除模型 " + model.name);
      remove.addEventListener("click", () => {
        pendingModelRemoval = { model, row };
        byId("remove-model-name").textContent = model.name + " · " + model.provider;
        byId("remove-model-error").hidden = true;
        removeModelDialog.showModal();
      });
      row.append(remove);
    }
    if (model.built_in) modelChoices.prepend(row);
    else modelChoices.append(row);
  }
  selectModel(selectedModel);
}

fetchJson("/api/config").then((config) => {
  const options = config.model_options ?? config.models.map((id) => ({ id, name: id.toUpperCase(), provider: "智谱", built_in: true }));
  addModelOptions(options);
  if (selectedModel === null) selectModel(config.model ?? options[0]?.id ?? null);
}).catch(() => {});

removeModelDialog.addEventListener("close", () => { pendingModelRemoval = null; });
removeModelDialog.addEventListener("cancel", (event) => {
  if (confirmRemoveModel.disabled) event.preventDefault();
});
cancelRemoveModel.addEventListener("click", () => removeModelDialog.close());
byId("remove-model-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingModelRemoval || confirmRemoveModel.disabled) return;
  const { model, row } = pendingModelRemoval;
  confirmRemoveModel.disabled = true;
  cancelRemoveModel.disabled = true;
  const error = byId("remove-model-error");
  error.hidden = true;
  try {
    const response = await window.fanOnlineFetch("/api/models", jsonRequest("DELETE", { model: model.id }));
    if (!response.ok && response.status !== 404) {
      const data = await response.json();
      throw new Error(typeof data.detail === "string" ? data.detail : "删除失败，请重试。");
    }
    row.remove();
    modelOptions.delete(model.id);
    if (selectedModel === model.id) {
      const fallback = Array.from(modelOptions.values()).find((option) => option.built_in);
      selectModel(fallback?.id ?? modelOptions.keys().next().value ?? null);
    }
    removeModelDialog.close();
    picker.querySelector("summary").focus();
  } catch (failure) {
    error.textContent = failure instanceof TypeError ? "无法连接本地服务，请重试。" : failure.message;
    error.hidden = false;
  } finally {
    confirmRemoveModel.disabled = false;
    cancelRemoveModel.disabled = false;
  }
});

function clearDiscovery() {
  discovered.hidden = true;
  saveProvider.hidden = true;
  discoveredOptions.replaceChildren();
  modelFilter.value = "";
  modelFilterEmpty.hidden = true;
  providerStatus.hidden = true;
}

function modelRequest() {
  return { name: providerName.value, base_url: providerUrl.value.trim(), api_key: providerKey.value };
}

function setProviderBusy(busy) {
  verifyProvider.disabled = busy;
  cancelProvider.disabled = busy;
  updateSelectedModels(busy);
  presetPicker.disabled = busy;
  for (const input of [providerName, providerUrl, providerKey]) input.readOnly = busy;
  discovered.disabled = busy;
}

function showProviderStatus(message) {
  providerStatus.textContent = message;
  providerStatus.hidden = false;
}

function updateSelectedModels(busy = false) {
  const count = discoveredOptions.querySelectorAll(":checked").length;
  saveProvider.disabled = busy || count === 0;
  saveProvider.textContent = count ? "添加所选模型（" + count + "）" : "添加所选模型";
}

presetPicker.addEventListener("change", () => {
  const preset = presetPicker.selectedOptions[0];
  const { url, hint } = preset.dataset;
  providerName.value = url ? preset.textContent : "";
  providerUrl.value = url ?? "";
  providerKey.value = "";
  byId("provider-hint").textContent = hint ?? "";
  byId("provider-hint").hidden = !hint;
  clearDiscovery();
});
for (const input of [providerName, providerUrl, providerKey]) input.addEventListener("input", clearDiscovery);
discoveredOptions.addEventListener("change", () => updateSelectedModels());
modelFilter.addEventListener("input", () => {
  const query = modelFilter.value.trim().toLowerCase();
  let visible = 0;
  for (const label of discoveredOptions.children) {
    label.hidden = !label.textContent.toLowerCase().includes(query);
    if (!label.hidden) visible += 1;
  }
  modelFilterEmpty.hidden = visible !== 0;
});

byId("add-provider").addEventListener("click", () => {
  picker.open = false;
  providerForm.reset();
  byId("provider-hint").hidden = true;
  clearDiscovery();
  picker.querySelector("summary").focus();
  providerDialog.showModal();
});
providerDialog.addEventListener("close", () => {
  providerForm.reset();
  clearDiscovery();
});
providerDialog.addEventListener("cancel", (event) => {
  if (verifyProvider.disabled) event.preventDefault();
});
cancelProvider.addEventListener("click", () => providerDialog.close());

providerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (verifyProvider.disabled) return;
  clearDiscovery();
  setProviderBusy(true);
  showProviderStatus("正在验证并获取模型…");
  try {
    const result = await fetchJson("/api/providers/discover", jsonRequest("POST", modelRequest()));
    for (const model of result.models) {
      const label = document.createElement("label");
      const check = document.createElement("input");
      const name = document.createElement("span");
      check.type = "checkbox";
      check.value = model;
      name.textContent = model;
      label.append(check, name);
      discoveredOptions.append(label);
    }
    discovered.hidden = false;
    saveProvider.hidden = false;
    showProviderStatus("已获取 " + result.models.length + " 个模型。");
  } catch (error) {
    showProviderStatus(error instanceof TypeError ? "无法连接本地服务，请重试。" : error.message);
  } finally {
    setProviderBusy(false);
    if (!discovered.hidden) modelFilter.focus();
  }
});

saveProvider.addEventListener("click", async () => {
  if (saveProvider.disabled) return;
  const models = Array.from(discoveredOptions.querySelectorAll(":checked"), (check) => check.value);
  if (!models.length || !providerForm.reportValidity()) return;
  setProviderBusy(true);
  showProviderStatus("正在保存所选模型…");
  try {
    const result = await fetchJson("/api/providers", jsonRequest("POST", { ...modelRequest(), models }));
    addModelOptions(result.model_options);
    providerDialog.close();
    picker.open = true;
    const first = Array.from(modelChoices.querySelectorAll("[data-model]")).find((option) => option.dataset.model === result.model_options[0]?.id);
    first?.focus();
    status.textContent = "已添加 " + result.model_options.length + " 个模型。";
    status.hidden = false;
  } catch (error) {
    showProviderStatus(error instanceof TypeError ? "无法连接本地服务，请重试。" : error.message);
  } finally {
    setProviderBusy(false);
  }
});


document.addEventListener("click", (event) => {
  if (!picker.contains(event.target)) picker.open = false;
});
picker.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !picker.open) return;
  picker.open = false;
  picker.querySelector("summary").focus();
});

const initialThread = /^#task-([0-9]+)$/.exec(location.hash);
if (initialThread) openThread(Number(initialThread[1]));


byId("online-connect").addEventListener("click", () => byId("add-provider").click());
