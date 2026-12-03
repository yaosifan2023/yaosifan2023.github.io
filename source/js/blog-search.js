const normalize = (value) => value.normalize("NFKC").toLowerCase();

export function rankPosts(posts, input) {
  const query = normalize(input.trim());
  const terms = [...new Set(query.split(/[\s,，、]+/).filter(Boolean))];
  if (!terms.length) return [];
  return posts.flatMap((post) => {
    const title = normalize(post.title);
    const tags = normalize(post.tags);
    const body = normalize(post.body);
    let score = title.includes(query) ? 10 : 0;
    for (const term of terms) {
      const weight = (title.includes(term) ? 5 : 0) + (tags.includes(term) ? 3 : 0) + (body.includes(term) ? 1 : 0);
      if (!weight) return [];
      score += weight;
    }
    if (body.includes(query)) score += 2;
    return [{ post, score }];
  }).sort((a, b) => b.score - a.score).map(({ post }) => post);
}

function excerpt(body, query) {
  const term = normalize(query).split(/[\s,，、]+/).find(Boolean);
  const match = term ? normalize(body).indexOf(term) : -1;
  const start = match < 0 ? 0 : Math.max(0, match - 24);
  return (start ? "…" : "") + body.slice(start, start + 108) + (body.length > start + 108 ? "…" : "");
}

function localPost(entry) {
  if (typeof entry?.title !== "string" || typeof entry.url !== "string") return null;
  let url;
  try { url = new URL(entry.url, location.origin); } catch { return null; }
  if (url.origin !== location.origin || !["https:", "http:"].includes(url.protocol)) return null;
  const template = document.createElement("template");
  template.innerHTML = typeof entry.content === "string" ? entry.content : "";
  template.content.querySelectorAll("script,style,template").forEach((element) => element.remove());
  const body = template.content.textContent.replace(/\s+/g, " ").trim();
  const tags = [...(Array.isArray(entry.categories) ? entry.categories : []), ...(Array.isArray(entry.tags) ? entry.tags : [])]
    .map((label) => typeof label === "string" ? label : label?.name ?? "").join(" ");
  return { title: entry.title, url: url.pathname + url.search + url.hash, body, tags };
}

function openBlogSearch() {
  const stylesheet = "/css/blog-search.css?v=1";
  if (!document.querySelector('link[href^="/css/blog-search.css"]')) {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = stylesheet;
    document.head.append(style);
  }

  const dialog = document.createElement("dialog");
  dialog.id = "blog-search-dialog";
  dialog.setAttribute("aria-labelledby", "blog-search-title");
  dialog.innerHTML = `
    <form class="blog-search-form" role="search">
      <header><h2 id="blog-search-title">搜索博客</h2><button type="button" data-close aria-label="关闭搜索">×</button></header>
      <label class="blog-search-sr" for="blog-search-input">文章关键词</label>
      <input id="blog-search-input" type="search" placeholder="搜索文章标题、标签或正文" autocomplete="off" maxlength="80">
      <div class="blog-search-topics" aria-label="搜索建议">
        <button type="button" data-topic="Java">Java</button>
        <button type="button" data-topic="MySQL">MySQL</button>
        <button type="button" data-topic="Python">Python</button>
        <button type="button" data-topic="Spring">Spring</button>
        <button type="button" data-topic="数据分析">数据分析</button>
      </div>
      <p class="blog-search-status" role="status"></p>
      <ol class="blog-search-results"></ol>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const input = dialog.querySelector("input");
  const status = dialog.querySelector(".blog-search-status");
  const results = dialog.querySelector(".blog-search-results");
  let index, inputTimer, revision = 0, opener;

  function articles() {
    if (!index) {
      index = fetch("/search.json").then((response) => {
        if (!response.ok) throw Error("Search index unavailable");
        return response.json();
      }).then((data) => {
        const entries = Array.isArray(data) ? data : data.posts;
        if (!Array.isArray(entries)) throw Error("Invalid blog index");
        return entries.map(localPost).filter(Boolean);
      }).catch((error) => {
        index = undefined;
        throw error;
      });
    }
    return index;
  }

  async function search() {
    const id = ++revision;
    const query = input.value.trim();
    results.replaceChildren();
    if (!query) {
      status.textContent = "";
      return;
    }
    status.textContent = "正在搜索文章…";
    try {
      const matches = rankPosts(await articles(), query);
      if (revision !== id) return;
      status.textContent = matches.length ? "找到 " + matches.length + " 篇文章" : "没有匹配的文章，试试其他关键词。";
      for (const post of matches.slice(0, 12)) {
        const item = document.createElement("li");
        const link = document.createElement("a");
        const title = document.createElement("strong");
        const preview = document.createElement("span");
        link.href = post.url;
        title.textContent = post.title;
        preview.textContent = excerpt(post.body, query);
        link.append(title, preview);
        item.append(link);
        results.append(item);
      }
    } catch {
      if (revision === id) status.textContent = "文章索引暂时无法加载，请稍后重试。";
    }
  }

  function open(trigger) {
    opener = trigger;
    if (!dialog.open) dialog.showModal();
    input.focus();
    input.select();
  }

  function ensureTrigger() {
    const menu = document.getElementById("menus");
    if (!menu || menu.querySelector("[data-blog-search]")) return;
    let wrapper = menu.querySelector("#search-button");
    if (!wrapper) {
      wrapper = document.createElement("div");
      wrapper.id = "search-button";
      menu.prepend(wrapper);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "site-page social-icon blog-search-trigger";
    button.dataset.blogSearch = "";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-controls", dialog.id);
    const icon = document.createElement("i");
    icon.className = "fas fa-search fa-fw";
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, " 搜索");
    wrapper.replaceChildren(button);
  }

  document.addEventListener("click", (event) => {
    const trigger = event.target.closest?.("[data-blog-search]");
    if (trigger) open(trigger);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !event.target.closest?.("input, textarea, select, [contenteditable]") && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      open(document.querySelector("[data-blog-search]"));
    }
  });
  input.addEventListener("input", () => {
    revision += 1;
    window.clearTimeout(inputTimer);
    inputTimer = window.setTimeout(search, 100);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const first = results.querySelector("a");
    if (first) first.click();
    else {
      window.clearTimeout(inputTimer);
      void search();
    }
  });
  dialog.addEventListener("click", (event) => {
    const topic = event.target.closest("[data-topic]");
    if (topic) {
      window.clearTimeout(inputTimer);
      input.value = topic.dataset.topic;
      input.focus();
      void search();
    }
    if (event.target === dialog || event.target.closest("[data-close], .blog-search-results a")) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (opener?.isConnected) opener.focus();
  });
  document.addEventListener("pjax:complete", ensureTrigger);
  ensureTrigger();
}

if (typeof document !== "undefined") openBlogSearch();
