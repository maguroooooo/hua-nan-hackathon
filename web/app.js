// 價金轉繼站 前端（不需要打包工具，直接由後端提供）
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => Number(n || 0).toLocaleString("zh-TW");
const levelClass = (l) => ({ 高: "high", 中: "mid", 低: "low" }[l] || "mid");

// 首頁的輸入與結果，切換頁面後回來還在
const state = { role: "buyer", text: "", account: "", images: [], basic: { item: "", price: "", delivery: "超商寄件", condition: "", account: "" }, basicSrc: {}, basicChecked: false, extracted: null, extractKey: "", scan: null, scanMeta: null, deal: null, dealMeta: null, listingImages: [] };

async function api(path, body) {
  const res = await fetch("/api" + path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || "發生錯誤，請再試一次");
  return data;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 2600);
}

// 按鈕按下後顯示轉圈，做完恢復；錯誤用提示框顯示
async function busy(btn, label, fn) {
  const old = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="loading"></span> ${label}`;
  try { return await fn(); }
  catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.innerHTML = old; }
}

function aiTag(meta) {
  if (!meta) return "";
  const tag = meta.ai_used ? `<span class="ai-tag">✦ AI 分析</span>` : `<span class="ai-tag mock">示範結果</span>`;
  return tag + (meta.ai_error ? `<div class="ai-warn">${esc(meta.ai_error)}</div>` : "");
}

// 照片先在瀏覽器縮小再送出，省流量也省 AI 額度
function readImages(files, max = 3) {
  return Promise.all([...files].slice(0, max).map((f) => new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(f);
    img.onload = () => {
      const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => resolve(null);
    img.src = url;
  }))).then((a) => a.filter(Boolean));
}

const thumbs = (imgs) => imgs.length ? `<div class="thumbs">${imgs.map((s) => `<img src="${s}" alt="">`).join("")}</div>` : "";

// 圖片上傳：可以一次選多張、分次加選、刪掉其中一張，也可以拖曳到 .drop 區塊
function bindUpload(id, onChange, max = 3, initial = []) {
  const input = $("#" + id);
  if (!input) return;
  const box = $("#" + id + "-thumbs");
  const zone = input.closest(".drop");
  let list = initial.slice(0, max);
  const render = () => {
    if (zone) zone.hidden = list.length > 0;
    const tile = !zone || !list.length ? ""
      : list.length < max ? `<label class="add-tile" for="${id}" title="再加照片"><span>＋</span></label>`
      : max === 1 ? `<label class="add-tile" for="${id}" title="換一張"><span class="small">更換</span></label>` : "";
    box.innerHTML = list.length ? `<div class="thumbs ${zone ? "grid" : ""}">${list.map((s, i) => `<span class="thumb"><img src="${s}" alt="已選的第 ${i + 1} 張圖片">
      <button type="button" class="rm" data-rm="${i}" aria-label="移除第 ${i + 1} 張">×</button></span>`).join("")}${tile}</div>
      ${max > 1 ? `<p class="small muted" style="margin-top:6px">已選 ${list.length}／${max} 張</p>` : ""}` : "";
    box.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => {
      list.splice(Number(b.dataset.rm), 1); render(); onChange(list);
    }));
  };
  const add = async (files) => {
    files = [...files].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    if (max > 1 && list.length + files.length > max) toast(`最多 ${max} 張，多的沒有加進來`);
    const imgs = await readImages(files, max > 1 ? max - list.length : 1);
    list = max > 1 ? list.concat(imgs).slice(0, max) : imgs;
    render(); onChange(list);
  };
  input.addEventListener("change", async () => { await add(input.files); input.value = ""; });
  for (const el of zone ? [zone, box] : []) {  // 大框收起來後，拖到照片格子上也可以
    el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("over"); });
    el.addEventListener("dragleave", () => el.classList.remove("over"));
    el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("over"); add(e.dataTransfer.files); });
  }
  render();
  // Demo 按鈕用：直接放進照片（會照常觸發 onChange）
  return { set: (imgs) => { list = imgs.slice(0, max); render(); onChange(list); } };
}

function dropField(id, title, hint, multiple = true) {
  return `<label class="drop" for="${id}">
      <span class="drop-icon" aria-hidden="true">📷</span>
      <b>${title}</b>
      <span class="small muted">${hint}</span>
      <input type="file" id="${id}" accept="image/*" ${multiple ? "multiple" : ""}>
    </label>
    <div id="${id}-thumbs"></div>`;
}

// ---------------- 首頁：防詐檢查 ----------------

// ---------------- 收款帳戶：像網銀轉帳一樣，從自己的帳戶下拉選 ----------------
// 示範：假設使用者已在華南銀行 App 裡，先帶入幾個示範帳戶；新增的帳號只存在這台瀏覽器

const HN_KEY = "hn-demo-accounts";
const HN_SEED = [
  { label: "活期儲蓄存款", account: "008-1180-2233-4455", default: true },
  { label: "數位存款", account: "008-1180-6677-8899", default: false },
];

function hnLoad() {
  try {
    const saved = JSON.parse(localStorage.getItem(HN_KEY));
    if (saved?.accounts?.length) return { loggedIn: true, accounts: saved.accounts };
  } catch { /* 存不了就用示範帳戶 */ }
  return { loggedIn: true, accounts: HN_SEED.map((x) => ({ ...x })) };
}
function hnSave(h) {
  try { localStorage.setItem(HN_KEY, JSON.stringify({ accounts: h.accounts })); } catch { /* 無痕模式存不了也沒關係 */ }
}
state.hn = hnLoad();
let hnHook = null;

function payoutField(id) {
  const h = state.hn;
  const def = Math.max(0, h.accounts.findIndex((a) => a.default));
  return `<div id="${id}-wrap">
    <label for="${id}">收款帳戶</label>
    <div class="select-wrap">
      <select id="${id}">
        ${h.accounts.map((a, i) => `<option value="${i}" ${i === def ? "selected" : ""}>${esc(a.label)}　${esc(a.account)}${a.default ? "（預設）" : ""}</option>`).join("")}
        <option value="new">＋ 使用其他帳戶…</option>
      </select>
    </div>
    <div id="${id}-new" class="acct-new" hidden>
      <div class="row">
        <div style="flex:0 0 110px"><label for="${id}-bank">銀行代碼</label><input id="${id}-bank" inputmode="numeric" placeholder="例：700"></div>
        <div style="flex:1"><label for="${id}-acct">帳號</label><input id="${id}-acct" inputmode="numeric" placeholder="例：0001112223334"></div>
      </div>
      <label class="check"><input type="checkbox" id="${id}-keep" checked> 存成常用帳戶</label>
      <label class="check"><input type="checkbox" id="${id}-def"> 設為預設</label>
    </div>
    <p class="small muted" style="margin-top:6px">示範：已在華南銀行 App 登入，帳戶是編的。</p>
  </div>`;
}

function bindPayout(id) {
  const sel = $(`#${id}`);
  if (!sel) return;
  sel.addEventListener("change", () => ($(`#${id}-new`).hidden = sel.value !== "new"));
}

// 高風險交易要身分驗證：在華南銀行 App 裡已登入，就算完成
function idvField(need, id) {
  if (!need) return "";
  return `<p class="small" style="color:var(--low);margin-top:8px">✓ 已用華南銀行帳號登入，視為完成身分驗證</p>`;
}

// 讀出選到的收款帳戶；「使用其他帳戶」照勾選存成常用帳戶
function readPayout(id) {
  const h = state.hn;
  const pick = $(`#${id}`)?.value;
  if (pick === undefined) return "";
  if (pick !== "new") return h.accounts[Number(pick)]?.account || "";
  const bank = $(`#${id}-bank`).value.trim(), no = $(`#${id}-acct`).value.trim();
  if (!bank || !no) return "";
  const account = `${bank}-${no}`;
  if ($(`#${id}-keep`).checked) {
    const def = $(`#${id}-def`).checked;
    if (def) h.accounts.forEach((a) => (a.default = false));
    h.accounts.push({ label: `常用帳戶（${bank}）`, account, default: def });
    hnSave(h);
  }
  return account;
}

// ---------------- 上傳對話後自動填基本資料（請使用者自己檢查） ----------------

const convKey = () => `${state.text.trim()}|${state.images.length}|${state.images.map((x) => x.length).join(",")}`;

function paintBasic() {
  view.querySelectorAll("[data-basic]").forEach((el) => {
    const k = el.dataset.basic;
    if (state.basic[k] !== undefined) el.value = state.basic[k];
    el.classList.toggle("ai-filled", state.basicSrc[k] === "ai");
  });
  const cb = $("#b-check");
  if (cb) cb.checked = state.basicChecked;
}

async function autofill(force = false) {
  const st = $("#af-status");
  if (!state.text.trim() && !state.images.length) {
    if (force && st) st.textContent = "請先上傳對話截圖或貼上文字。";
    return;
  }
  const key = convKey();
  if (!force && key === state.extractKey) return;
  state.extractKey = key;
  if (st) st.innerHTML = `<span class="loading"></span> AI 正在從對話填入基本資料…`;
  try {
    const r = await api("/extract", { text: state.text, images: state.images });
    if (key !== convKey()) return;  // 等待中對話又改了，交給下一次
    state.extracted = r.deal; state.dealMeta = r;
    const d = r.deal;
    const vals = {
      item: d.item && !d.item.startsWith("（") ? d.item : "",
      price: d.price > 0 ? String(d.price) : "",
      delivery: ["超商寄件", "宅配/郵寄", "面交"].includes(d.delivery) ? d.delivery : "",
      condition: d.condition || "",
      account: d.account || "",
    };
    let n = 0;
    for (const [k, v] of Object.entries(vals)) {
      if (!v || (!force && state.basicSrc[k] === "user" && state.basic[k])) continue;
      state.basic[k] = v; state.basicSrc[k] = "ai"; n++;
    }
    if (n) state.basicChecked = false;
    paintBasic();
    if (st) st.innerHTML = n ? `✦ AI 已從對話填入 ${n} 項（虛線框的欄位），<b>請逐項檢查</b>，有錯直接改。${r.ai_used ? "" : "（示範結果）"}`
      : "AI 沒有從對話找到基本資料，請自己填寫。";
  } catch (e) {
    if (st) st.textContent = "AI 自動填入失敗，請自己填寫。";
  }
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "晚安" : h < 11 ? "早安" : h < 18 ? "午安" : "晚安";
}

async function renderHome() {
  const samples = await api("/samples").catch(() => []);
  view.innerHTML = `
    <div class="home">
    <div class="home-main">
    <p class="greet">${greeting()}</p>
    <h1>網購有疑慮，先讓 AI 看一下</h1>
    <p class="sub">二手交易、網拍、社群上的賣場都能用。對話、對方傳的連結、付款頁面、匯款帳號、寄件單…覺得怪怪的都丟進來。AI 會告訴你哪裡有問題，需要的話幫你轉給華南銀行防詐專員或 165。</p>
    <div class="card">
      ${flowSteps(0, "上傳對話、填基本資料")}
      <h2 style="margin-top:16px">上傳對話</h2>
      <div class="seg" id="role">
        <button data-role="buyer" class="${state.role === "buyer" ? "on" : ""}">我是買家</button>
        <button data-role="seller" class="${state.role === "seller" ? "on" : ""}">我是賣家</button>
      </div>
      <p class="field-title">上傳截圖或照片</p>
      ${dropField("shots", "選擇圖片，或拖曳到這裡", "可以一次選多張（最多 8 張）：對話截圖、賣場頁面、付款頁面、匯款帳號、寄件單都可以")}
      <details class="fold" ${state.text.trim() ? "open" : ""}>
        <summary>補充說明或貼上文字（選填）</summary>
        <textarea id="chat" aria-label="補充說明或貼上文字" style="min-height:96px" placeholder="例：對方說很多人在問，要我先匯款才出貨…（也可以貼連結或對話文字）">${esc(state.text)}</textarea>
      </details>
      <div class="row" style="margin-top:20px"><h2 style="margin:0">填基本資料</h2><span class="spacer"></span>
        <button type="button" class="btn small" id="af-btn">✦ 從對話自動填入</button></div>
      <p class="small" id="af-status" style="color:var(--ai)">${Object.values(state.basicSrc).includes("ai")
        ? "✦ AI 已從對話填入（虛線框的欄位），<b>請逐項檢查</b>，有錯直接改。" : "上傳對話後，AI 會自動填入，你再檢查一次。"}</p>
      <label for="b-item">品項</label>
      <input id="b-item" data-basic="item" placeholder="例：Switch OLED 白色" value="${esc(state.basic.item)}">
      <div class="row">
        <div style="flex:1"><label for="b-price">金額（元）</label><input id="b-price" data-basic="price" type="number" inputmode="numeric" placeholder="例：2500" value="${esc(state.basic.price)}"></div>
        <div style="flex:1"><label for="b-delivery">交貨方式</label><select id="b-delivery" data-basic="delivery">${["超商寄件", "宅配/郵寄", "面交"].map((o) => `<option ${o === state.basic.delivery ? "selected" : ""}>${o}</option>`).join("")}</select></div>
      </div>
      <label for="b-cond">商品狀況（選填）</label>
      <input id="b-cond" data-basic="condition" placeholder="例：九成新，盒裝配件都在" value="${esc(state.basic.condition)}">
      <label for="acct">對方的帳號（選填）</label>
      <input id="acct" data-basic="account" inputmode="numeric" placeholder="AI 會從對話找出來，例：822-0123456789012" value="${esc(state.basic.account || "")}">
      <label class="check"><input type="checkbox" id="b-check" ${state.basicChecked ? "checked" : ""}> 我已檢查過基本資料，內容正確</label>
      <button class="btn primary block" id="scan-btn">✦ 下一步：AI 檢查</button>
      <p class="small muted" style="margin-top:6px">AI 會檢查有沒有詐騙手法，也會比對你填的資料和對話是否一致。</p>
      ${samples.length ? `<p class="small muted" style="margin-top:12px">沒有對話？試試範例：</p>
      <div class="chips">${samples.map((s) => `<button class="chip" data-sample="${s.key}">${esc(s.title)}</button>`).join("")}</div>` : ""}
    </div>
    </div>
    <div class="home-side">${trustCard()}</div>
    </div>`;

  $("#role").addEventListener("click", (e) => {
    const r = e.target.dataset.role;
    if (!r) return;
    state.role = r;
    $("#role").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.role === r));
  });
  $("#chat").addEventListener("input", (e) => (state.text = e.target.value));
  view.querySelectorAll("[data-basic]").forEach((el) => el.addEventListener("input", () => {
    state.basic[el.dataset.basic] = el.value;
    state.basicSrc[el.dataset.basic] = "user";
    el.classList.remove("ai-filled");
  }));
  $("#b-check").addEventListener("change", (e) => (state.basicChecked = e.target.checked));
  $("#af-btn").addEventListener("click", () => autofill(true));
  $("#chat").addEventListener("change", () => autofill());
  paintBasic();
  bindUpload("shots", (imgs) => { state.images = imgs; autofill(); }, 8, state.images);
  view.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => {
    const s = samples.find((x) => x.key === b.dataset.sample);
    state.text = s.text; state.role = s.role; state.images = []; state.scan = null;
    const sd = { ...(s.deal || {}), account: s.account || "" };
    state.basic = { item: "", price: "", delivery: "超商寄件", condition: "", ...sd };
    state.basicSrc = Object.fromEntries(Object.entries(sd).filter(([, v]) => v).map(([k]) => [k, "ai"]));
    state.basicChecked = false; state.extracted = null;
    renderHome();
  }));
  $("#scan-btn").addEventListener("click", (e) => busy(e.currentTarget, "AI 正在看…", async () => {
    if (!state.text.trim() && !state.images.length) throw new Error("請上傳對話截圖，或貼上文字");
    if (!state.basic.item.trim() || !(Number(state.basic.price) > 0)) throw new Error("請填寫品項和金額");
    if (!state.basicChecked) throw new Error("請先檢查基本資料，確認後勾選「我已檢查過基本資料」");
    const r = await api("/scan", { text: state.text, images: state.images, account: state.basic.account || "", role: state.role,
      deal: { ...state.basic, price: Number(state.basic.price) } });
    state.scan = r.scan; state.scanMeta = r; state.deal = null;
    location.hash = "#/check";
  }));
}

// ---------------- 第二步：AI 檢查結果（獨立一頁） ----------------

function renderCheck() {
  if (!state.scan) { location.hash = "#/"; return; }
  const b = state.basic;
  const conv = [state.images.length ? `截圖 ${state.images.length} 張` : "", state.text.trim() ? "文字" : ""].filter(Boolean).join("＋");
  view.innerHTML = `
    <div class="card">${flowSteps(0, "看 AI 安檢結果，決定下一步")}</div>
    <div class="row" style="margin:4px 0 8px"><a href="#/" class="btn small">← 回上一步</a></div>
    <h1>AI 檢查結果</h1>
    <div class="card">
          <h2>你送出的資料</h2>
          <table class="kv">
            <tr><th>品項</th><td>${esc(b.item)}</td></tr>
            <tr><th>金額</th><td>$${money(Number(b.price) || 0)}</td></tr>
            <tr><th>交貨方式</th><td>${esc(b.delivery)}</td></tr>
            ${b.condition ? `<tr><th>商品狀況</th><td>${esc(b.condition)}</td></tr>` : ""}
            ${b.account ? `<tr><th>對方的帳號</th><td>${esc(b.account)}</td></tr>` : ""}
            <tr><th>對話</th><td>${esc(conv)}</td></tr>
          </table>
          ${thumbs(state.images)}
    </div>
    <div id="result"></div>`;
  renderScanResult();
}

function renderScanResult() {
  const s = state.scan, m = state.scanMeta, lc = levelClass(s.risk_level);
  const acct = m.account_check;
  const low = s.risk_level === "低";
  const fast = low && !(s.info_mismatch || []).length;
  const seller = state.role === "seller";
  const nextCard = `
    ${low ? `<details class="card next-fold"><summary><h2>還是有疑慮？</h2></summary>` : `<div class="card"><h2>接下來怎麼辦？</h2>`}
      <div class="seg" id="paid">
        <button data-paid="0">還沒交易</button>
        <button data-paid="1">已交易／交易中</button>
      </div>
      <div id="help-steps"></div>
      <div id="hn-box">
        <button class="btn soft block" id="to-hn" style="margin-top:10px">🏦 交給華南銀行防詐專員</button>
        <p class="small muted" style="margin-top:6px">專員會看 AI 的檢查結果，在「我的交易」回覆你。銀行不會在 LINE、電話裡跟你要密碼或驗證碼。</p>
      </div>
      <div id="case-out"></div>
    ${low ? "</details>" : "</div>"}
  `;
  // 中、高風險：先講清楚風險，再給「如果還是要交易」的保護做法
  const high = s.risk_level === "高";
  const warnTips = seller ? [
    "買家如果拒絕用保管付款，或一直要你加「客服」、操作網銀，很可能就是詐騙，請直接停止交易。",
    "不要點對方傳的連結，也不要去 ATM 或網銀「認證」。",
    "看到交易狀態變成「銀行保管中」再出貨，不要相信對方傳的轉帳截圖。",
  ] : [
    "賣家如果拒絕用保管付款、堅持要你先匯款到個人帳戶，很可能就是詐騙，請直接停止交易。",
    "不要私下匯款到對方給的帳號，也不要點對方傳的連結。",
    "錢放在華南銀行，你確認收到貨之前，對方都拿不到。",
  ];
  const escrowCard = fast ? "" : `
    <div class="card ${high ? "escrow-high" : ""}" id="escrow-card" style="background:var(--brand-soft)">
      ${high ? `<div class="alert-box bad" style="margin-top:0">⚠️ AI 判斷這筆交易<b>風險很高</b>，最安全的做法是不要交易。</div>` : ""}
      <h2 style="${high ? "margin-top:14px" : ""}">${high ? (seller ? "還是想賣？" : "還是想交易？") : "建議改用價金保管，保護自己"}</h2>
      <p>改用「匯款到銀行保管，收到貨才撥款」，保護自己：${seller ? "買家先把錢付到華南銀行，你看到錢進來再出貨。" : "錢先放在華南銀行，你收到貨確認沒問題才撥給賣家。"}</p>
      <ul class="clean">${(high ? warnTips : warnTips.slice(0, 1)).map((x) => `<li>${x}</li>`).join("")}</ul>
      <button class="btn primary block" id="to-escrow">${seller ? "用價金保管交易，產生付款連結 →" : "用價金保管交易 →"}</button>
    </div>`;
  $("#result").innerHTML = `
    <div class="risk ${lc}">
      <div class="row"><span class="small">風險等級${s.content_type ? "｜AI 判斷這是：" + esc(s.content_type) : ""}</span><span class="spacer"></span>${aiTag(m)}</div>
      <div class="level">${esc(s.risk_level)}風險</div>
      <div class="meter"><i style="width:${Math.max(4, s.risk_score)}%"></i></div>
      <p><b>${esc(s.summary)}</b></p>
      ${acct?.checked ? `<div class="alert-box ${acct.alert ? "bad" : "ok"}">🏦 銀行警示帳戶比對：${esc(acct.message)}</div>` : ""}
      ${fast ? `<button class="btn go block" id="to-escrow">${seller ? "產生付款連結 →" : "建立保管交易 →"}</button>
        <p class="small" style="margin-top:8px">錢先放在華南銀行，${seller ? "買家付款後你就能確認錢已經進來，再出貨。" : "你收到貨確認沒問題才會撥給賣家。"}</p>` : ""}
    </div>
    ${s.info_mismatch?.length ? `<div class="card"><h2>⚠️ 你填的資料和對話對不上</h2><ul class="clean">${s.info_mismatch.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <p class="small muted">請先跟對方確認，或回上面修改資料再檢查一次。</p></div>` : ""}
    ${s.scam_patterns.length ? `<div class="card"><h2>符合的詐騙手法</h2><div class="chips">${s.scam_patterns.map((p) => `<span class="chip high">${esc(p)}</span>`).join("")}</div></div>` : ""}
    ${s.flagged.length ? `<div class="card"><h2>有問題的句子</h2>${s.flagged.map((f) => `<div class="quote"><b>「${esc(f.quote)}」</b><span>${esc(f.reason)}</span></div>`).join("")}</div>` : ""}
    ${s.link_warnings.length ? `<div class="card"><h2>⚠️ 連結檢查</h2><ul class="clean">${s.link_warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
    ${fast ? "" : `<div class="card">
      <h2>價格</h2><p>${esc(s.price_note)}</p>
      <h3>建議你這樣做</h3><ul class="clean">${s.advice.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
    </div>`}
    ${fast ? nextCard : low ? escrowCard + nextCard : nextCard + escrowCard}`;
  let paid = false;  // 預設「還沒交易」
  const showSteps = () => {
    $("#help-steps").innerHTML = helpSteps(paid, state.role);
    const ec = $("#escrow-card");
    if (ec) ec.style.display = paid ? "none" : "";
    $("#hn-box").style.display = paid ? "" : "none";
    $("#paid").querySelectorAll("button").forEach((b) => b.classList.toggle("on", (b.dataset.paid === "1") === paid));
    // 還沒交易：專員只是「不確定時」的選項，用文字連結
    view.querySelectorAll("[data-hn]").forEach((x) => x.addEventListener("click", () => $("#to-hn").click()));
  };
  $("#paid").addEventListener("click", (e) => { if (e.target.dataset.paid) { paid = e.target.dataset.paid === "1"; showSteps(); } });
  showSteps();
  $("#to-hn").addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    const c = await api("/cases", { paid: !!paid, risk_level: s.risk_level, content_type: s.content_type || "", summary: s.summary,
      scam_patterns: s.scam_patterns, text: state.text });
    $("#case-out").innerHTML = `<div class="alert-box ok" style="margin-top:10px">已轉給華南銀行防詐專員，案件編號 <b>${esc(c.id)}</b>。
      ${paid ? "這類案件會優先處理，但<b>請先打 165 報案</b>，警察通報後銀行才能暫停對方帳戶。" : "專員回覆會出現在「我的交易」。"}</div>`;
    $("#to-hn").disabled = true;
    $("#hn-box").style.display = "";
  }));
  $("#to-escrow").addEventListener("click", (e) => busy(e.currentTarget, "AI 正在整理交易單…", async () => {
    const r = state.extracted && state.extractKey === convKey() ? { deal: state.extracted, ...state.dealMeta }
      : await api("/extract", { text: state.text, images: state.images });
    const b = state.basic;
    state.deal = { ...r.deal, item: b.item || r.deal.item, price: Number(b.price) || r.deal.price,
      delivery: b.delivery || r.deal.delivery, condition: b.condition || r.deal.condition,
      missing: r.deal.missing.filter((x) => !/金額|品項|寄送|交貨/.test(x)) };
    state.dealMeta = r;
    location.hash = "#/new";
  }));
}

// 後續怎麼處理：轉介公開的專線（165、1950）和華南銀行防詐專員（模擬）
function helpSteps(paid, role = "buyer") {
  const call165 = `<b>立刻打 <a href="tel:165">165 反詐騙專線</a></b>，或到 <a href="https://165.npa.gov.tw" target="_blank" rel="noopener">165 全民防騙網</a> 報案。警察通報後，銀行會把對方帳戶列為警示帳戶、暫停交易。`;
  if (role === "seller") {
    const s = paid ? [
      call165,
      "馬上聯絡你的銀行，說明遭到詐騙的情況。如果給過網銀密碼或驗證碼，請銀行協助暫停網銀、改密碼。",
      "保留對話截圖、轉帳紀錄、對方傳的連結和帳號，不要刪掉對話。",
    ] : [
      "不要點對方傳的連結，也不要加對方給的 LINE「客服」。",
      "賣貨便不需要「簽署金流」或「實名認證」，真的客服也不會要你去 ATM 或網銀操作。",
      "請買家改用價金保管：買家先把錢付到華南銀行，你看到「銀行保管中」再出貨。",
      `還是不確定，可以打 <a href="tel:165">165 反詐騙專線</a> 問，或<button type="button" class="linklike" data-hn>交給華南銀行防詐專員看</button>。`,
    ];
    return `<ol class="clean" style="margin-top:10px">${s.map((x) => `<li>${x}</li>`).join("")}</ol>`;
  }
  const steps = paid ? [
    call165,
    "聯絡你匯款的銀行，說明遭到詐騙的情況，請銀行協助。",
    "保留對話截圖、匯款紀錄、對方的帳號和個人頁面，不要刪掉對話。",
    `如果不是詐騙，而是商品跟描述不符、不退貨：賣家是經常在賣的商家，可以打 <a href="tel:1950">1950 消費者服務專線</a>；個人賣家可以到公所調解委員會免費調解。`,
  ] : [
    "先不要匯款，也不要點對方傳的連結、不要去 ATM 或網銀「操作認證」。",
    "改用下面的價金保管：錢先放在華南銀行，收到貨才撥給賣家。",
    `還是不確定，可以打 <a href="tel:165">165 反詐騙專線</a> 問，或<button type="button" class="linklike" data-hn>交給華南銀行防詐專員看</button>。`,
  ];
  return `<ol class="clean" style="margin-top:10px">${steps.map((x) => `<li>${x}</li>`).join("")}</ol>`;
}

// 讓使用者知道錢在哪裡、誰在把關
function trustCard() {
  return `<details class="card trust">
    <summary><h2>為什麼可以放心用華南？</h2></summary>
    <ul class="clean">
      <li>🏛 <b>百年公股銀行</b>：華南銀行 1919 年成立，是國內八大公股行庫之一，不是來路不明的第三方平台。</li>
      <li>🏦 <b>錢放在華南銀行</b>的交易專用帳號，不經過任何人的個人帳戶，賣家的帳戶也不會被詐團拿去收贓款。</li>
      <li>👩‍💼 <b>專員把關</b>：有爭議時先讓雙方在 App 裡協商，談不攏由華南銀行協調專員處理，AI 只負責整理。</li>
      <li>🔒 <b>銀行不會私訊你</b>：不會要你改匯其他帳號、另外付解凍費，也不會要密碼或驗證碼。保管帳號只會出現在交易頁面上。</li>
      <li>🤝 <b>後續有人接手</b>：如果不幸遭到詐騙，可以轉給華南銀行防詐專員協助，並引導你撥打 165 報案。</li>
    </ul>
  </details>`;
}

// ---------------- 建立交易 ----------------

const POLICY = { 低: [3, 3, false], 中: [5, 5, false], 高: [5, 7, true] };

function renderNew() {
  if (!state.deal) { location.hash = "#/"; return; }
  const d = state.deal, risk = state.scan?.risk_level || "中";
  const [ship, confirm, idv] = POLICY[risk];
  view.innerHTML = `
    <div class="card">${flowSteps(1, "確認交易單，產生付款連結")}</div>
    <h1>確認交易單</h1>
    <p class="sub">品項、金額、交貨方式用你填的資料，其他欄位由 AI 從對話整理，有錯可以直接改。對方同意後，銀行才會開立保管帳號。</p>
    <div class="card ai-card">
      <div class="row"><h2 style="margin:0">交易單</h2><span class="spacer"></span>${aiTag(state.dealMeta)}</div>
      ${d.missing.length ? `<div class="alert-box" style="background:var(--mid-soft);color:var(--mid)">AI 提醒：還需要確認 ${d.missing.map(esc).join("、")}</div>` : ""}
      <label>品項</label><input id="f-item" value="${esc(d.item)}">
      <div class="row">
        <div style="flex:1"><label>金額（元）</label><input id="f-price" type="number" value="${d.price || ""}"></div>
        <div style="flex:1"><label>交貨方式</label><select id="f-delivery">${["宅配/郵寄", "超商寄件", "面交", "未提到"].map((o) => `<option ${o === d.delivery ? "selected" : ""}>${o}</option>`).join("")}</select></div>
      </div>
      <div class="row">
        <div style="flex:1"><label>賣家暱稱</label><input id="f-seller" value="${esc(d.seller_name)}"></div>
        <div style="flex:1"><label>買家暱稱</label><input id="f-buyer" value="${esc(d.buyer_name)}"></div>
      </div>
      <label>商品狀況</label><input id="f-cond" value="${esc(d.condition)}" placeholder="例：九成新，盒裝配件都在">
      <label>其他約定</label><input id="f-notes" value="${esc(d.notes)}">
      <p class="field-title">刊登照片（選填）</p>
      ${dropField("listing", "選擇圖片，或拖曳到這裡", "收貨時給 AI 比對，最多 2 張")}
    </div>
    <div class="card">
      <div class="row"><h2 style="margin:0">這筆交易的保管規則</h2><span class="spacer"></span><span class="badge ${levelClass(risk)}">AI 判斷：${risk}風險</span></div>
      <ul class="clean">
        <li>賣家要在付款後 <b>${ship} 天</b>內出貨，沒出貨自動退款</li>
        <li>買家收到後有 <b>${confirm} 天</b>確認期，期限內沒提出問題自動撥款</li>
        ${idv ? "<li>風險較高：賣家要先完成<b>身分驗證</b>才能開始交易</li>" : ""}
        <li>收款帳戶會先比對銀行警示帳戶名單</li>
      </ul>
      ${state.role === "seller" ? `
        ${payoutField("f-payout")}
        <div id="f-idv-wrap">${idvField(idv, "f-idv")}</div>
        <p class="small muted" style="margin-top:6px">建立後就會產生付款連結，傳給買家就能付款。</p>` : ""}
      <button class="btn primary block" id="create">${state.role === "seller" ? "建立交易，產生付款連結" : "建立保管交易"}</button>
    </div>`;
  bindUpload("listing", (imgs) => (state.listingImages = imgs), 2, state.listingImages);
  bindPayout("f-payout");
  hnHook = () => { const w = $("#f-idv-wrap"); if (w) w.innerHTML = idvField(idv, "f-idv"); };
  $("#create").addEventListener("click", (e) => busy(e.currentTarget, "建立中…", async () => {
    const deal = {
      item: $("#f-item").value.trim(), price: Number($("#f-price").value || 0), delivery: $("#f-delivery").value,
      seller_name: $("#f-seller").value.trim(), buyer_name: $("#f-buyer").value.trim(),
      condition: $("#f-cond").value.trim(), notes: $("#f-notes").value.trim(),
    };
    if (!deal.item || deal.price <= 0) throw new Error("請填寫品項和金額");
    const payout = state.role === "seller" ? readPayout("f-payout") : "";
    if (state.role === "seller" && !payout) throw new Error("請填寫你的收款帳戶");
    const t = await api("/trades", { deal, scan: state.scan, listing_images: state.listingImages,
      chat_text: state.text, chat_images: state.images });
    if (state.role === "seller") {
      try {
        await api(`/trades/${t.id}/accept`, { payout_account: payout, id_verified: state.hn.loggedIn || !!$("#f-idv")?.checked });
      } catch (err) {
        toast(err.message);  // 例如收款帳戶在警示名單上：停在交易頁讓賣家處理
      }
    }
    location.hash = `#/t/${t.id}?as=${state.role}`;
  }));
}

// ---------------- 交易頁 ----------------

const STEPS = [
  ["pending_seller", "賣家同意"], ["awaiting_payment", "買家付款"], ["funded", "賣家出貨"],
  ["shipped", "確認收貨"], ["released", "撥款"],
];

// 五個步驟：AI 安檢 → 安心付款（付款連結，錢進華南保管）→ 寄件 → 收貨驗收 → 完成／爭議處理
const FLOW = ["AI 安檢", "安心付款", "寄件", "收貨驗收", "完成／爭議處理"];
const FLOW_AT = {
  pending_seller: [1, "等對方確認交易單"], awaiting_payment: [1, "等買家付款"],
  funded: [2, "等賣家寄件"], shipped: [3, "等買家收貨驗收"],
  disputed: [4, "爭議處理"], released: [5, "交易完成"], refunded: [5, "已退款給買家"],
};

function flowSteps(stage, note = "") {
  return `<div class="steps">${FLOW.map((label, i) => {
    const cls = i < stage ? "done" : i === stage ? "now" : "";
    const text = i === FLOW.length - 1 && note.startsWith("爭議") ? "爭議處理" : label;
    return `<div class="step ${cls}"><i>${i < stage ? "✓" : i + 1}</i>${text}</div>`;
  }).join("")}</div>${note ? `<p class="small center" style="margin:6px 0 0">目前：<b>${esc(note)}</b></p>` : ""}`;
}

function stepper(status) {
  const order = STEPS.map((s) => s[0]);
  let idx = order.indexOf(status);
  if (status === "disputed") idx = 3;
  if (status === "refunded") idx = 5;
  return `<div class="steps">${STEPS.map(([, label], i) => {
    const cls = i < idx || status === "released" ? "done" : i === idx ? "now" : "";
    return `<div class="step ${cls}"><i>${i < idx || status === "released" ? "✓" : i + 1}</i>${label}</div>`;
  }).join("")}</div>`;
}

async function renderTrade(id, role) {
  let t;
  try { t = await api(`/trades/${id}`); } catch (e) { view.innerHTML = `<div class="card">${esc(e.message)}</div>`; return; }
  const link = `${location.origin}/#/t/${t.id}?as=${role === "buyer" ? "seller" : "buyer"}`;
  view.innerHTML = `
    <div class="cols">
    <div class="col-main">
    <div class="row" style="margin-bottom:8px">
      <span class="small muted">Demo：切換視角</span><span class="spacer"></span>
      <div class="seg" style="width:180px">
        <button class="${role === "buyer" ? "on" : ""}" data-as="buyer">買家</button>
        <button class="${role === "seller" ? "on" : ""}" data-as="seller">賣家</button>
      </div>
    </div>
    <div class="card">
      <div class="row"><span class="small muted">交易編號 ${t.id}</span></div>
      <h1 style="margin-top:10px">${esc(t.item)}</h1>
      <div class="row"><span class="price">$${money(t.price)}</span><span class="spacer"></span><span class="badge ${levelClass(t.risk_level)}">${t.risk_level}風險</span></div>
      <p class="small muted">${esc(t.delivery)}${t.condition ? "｜" + esc(t.condition) : ""}</p>
      ${flowSteps(...(t.status === "disputed" ? [4, `爭議處理：${t.status_label}`] : (FLOW_AT[t.status] || [1, ""])))}
    </div>
    <div id="action"></div>
    ${concernCard(t, role)}
    ${evidenceCard(t)}
    </div>
    <div class="col-side">
    <div class="card"><h2>交易紀錄</h2><ul class="timeline">${t.events.slice().reverse().map((e) =>
      `<li><span class="who">${esc(e.who)}</span>${esc(e.text)}<br><span class="time">${esc(e.time)}</span></li>`).join("")}</ul></div>
    </div>
    </div>`;

  view.querySelectorAll("[data-as]").forEach((b) => b.addEventListener("click", () => (location.hash = `#/t/${t.id}?as=${b.dataset.as}`)));

  bindConcern(t, role);
  renderAction(t, role, link);
  // 等對方動作時的「更新狀態」
  $("#action [data-refresh]")?.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    const now = await api(`/trades/${t.id}`);
    if (now.status === t.status) toast(`還沒有變化：${now.status_label}`);
    else { toast(`狀態更新：${now.status_label}`); renderTrade(t.id, role); }
  }));
}

// 建立交易時存下的原始對話：當證據，不是交易依據（依據是雙方同意的交易單）
function evidenceCard(t, open = false) {
  const ev = t.evidence;
  if (!ev) return "";
  return `<details class="card evidence" ${open ? "open" : ""}>
    <summary><b>📎 當初的對話（存證）</b><span class="small muted">　${esc(ev.time)} 存下</span></summary>
    ${ev.text ? `<div class="msg" style="margin-top:8px;white-space:pre-wrap">${esc(ev.text)}</div>` : ""}
    ${thumbs(ev.images)}
    <p class="small muted" style="margin-top:6px">建立交易時自動存下，雙方都改不了。指紋 ${esc(ev.fingerprint)}：內容只要被改過，指紋就會不一樣。有爭議時，協調專員會一起看這段對話和雙方同意的交易單。</p>
  </details>`;
}

// ---------------- 有疑慮就傳上來（交易中） ----------------

const CONCERN_SAMPLE = {
  buyer: "【華南銀行 價金保管通知】您的交易款項因系統升級需重新驗證，請於今日內改匯至新保管帳號 (008) 9876 5432 1098 76，並加入官方 LINE 客服 @hn-escrow 完成驗證，逾時交易將自動取消。",
  seller: "買家：我已經付款到保管帳戶了，銀行說要你先付 300 元解凍費才能撥款給你，請匯到 700-1234567890123，匯完截圖給我",
};

// 交易小幫手：像聊天一樣，可以打字問問題，也可以附上截圖或貼上可疑訊息請 AI 檢查
state.chats = state.chats || {};
state.chatImgs = [];

function concernCard(t, role) {
  return `<div class="card ai-card chatbox">
    <h2>✦ 交易小幫手</h2>
    <div class="chat-log" id="chat-log"></div>
    <p class="quick-title">常見問題</p>
    <div class="chips chat-quick">${["錢現在在哪裡？", "什麼時候會撥款？", "對方一直沒出貨怎麼辦？"].map((q) => `<button class="chip" data-q="${q}">${q}</button>`).join("")}
      <button class="chip" id="c-sample">範例：${role === "seller" ? "要賣家付解凍費" : "假的保管通知"}</button></div>
    <div id="chat-img-thumbs"></div>
    <div class="chat-input">
      <label class="attach" for="chat-img" title="附上截圖">📎<input type="file" id="chat-img" accept="image/*" multiple></label>
      <textarea id="chat-text" rows="1" aria-label="訊息" placeholder="問問題，或貼上怪怪的訊息、附上截圖…"></textarea>
      <button class="btn primary send" id="chat-send" aria-label="送出">↑</button>
    </div>
    <p class="small muted" style="margin-top:6px">附上截圖或貼上可疑訊息，AI 會跟這筆交易的保管帳號比對，華南銀行專員也看得到；判斷高風險時，期限到了不會自動撥款。</p>
  </div>`;
}

function chatLog(t, role) {
  const key = `${t.id}:${role}`;
  if (!state.chats[key]) {
    const by = role === "seller" ? "賣家" : "買家";
    const past = (t.concerns || []).filter((c) => c.by === by).map((c) => ({
      from: "ai", time: (c.time || "").split(" ").pop(), html: `<div class="small muted">${esc(c.time)} 檢查過</div><b>${esc(c.risk_level)}風險｜${esc(c.content_type || "")}</b><br>${esc(c.summary)}` }));
    state.chats[key] = [{ from: "ai", time: hhmm(), html: "有問題直接問我。收到怪怪的訊息、連結或截圖，也可以傳給我檢查。" }, ...past];
  }
  return state.chats[key];
}

const hhmm = () => new Date().toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });

function paintChat(t, role) {
  const log = $("#chat-log");
  if (!log) return;
  const msgs = chatLog(t, role);
  log.innerHTML = msgs.map((m, i) => {
    const time = m.pending ? "" : esc(m.time || "");
    if (m.from === "me") {
      return `<div class="msg-row me"><span class="msg-time">${m.pending ? "" : "已讀"}<br>${time}</span><div class="bubble me">${m.html}</div></div>`;
    }
    const first = i === 0 || msgs[i - 1].from !== "ai";  // 連續訊息只在第一則放頭像和名字
    return `<div class="msg-row ai ${first ? "" : "cont"}">${first ? `<div class="avatar" aria-hidden="true">✦</div>` : `<div class="avatar-gap"></div>`}
      <div class="msg-body">${first ? `<div class="msg-name">交易小幫手</div>` : ""}
        <div class="msg-line"><div class="bubble ai">${m.html}</div><span class="msg-time">${time}</span></div></div></div>`;
  }).join("");
  log.scrollTop = log.scrollHeight;
}

function paintChatImgs() {
  const box = $("#chat-img-thumbs");
  if (!box) return;
  box.innerHTML = state.chatImgs.length ? `<div class="thumbs">${state.chatImgs.map((x, i) => `<span class="thumb"><img src="${x}" alt="附上的第 ${i + 1} 張截圖">
    <button type="button" class="rm" data-crm="${i}" aria-label="移除第 ${i + 1} 張">×</button></span>`).join("")}</div>` : "";
  box.querySelectorAll("[data-crm]").forEach((b) => b.addEventListener("click", () => { state.chatImgs.splice(Number(b.dataset.crm), 1); paintChatImgs(); }));
}

async function addChatImgs(files) {
  files = [...files].filter((f) => f.type.startsWith("image/"));
  if (!files.length) return;
  const room = 8 - state.chatImgs.length;
  if (files.length > room) toast("最多 8 張，多的沒有加進來");
  state.chatImgs = state.chatImgs.concat(await readImages(files, room));
  paintChatImgs();
}

function bindConcern(t, role) {
  const log = chatLog(t, role);
  paintChat(t, role);
  paintChatImgs();
  const input = $("#chat-text");
  const grow = () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 160) + "px"; };
  input.addEventListener("input", grow);
  $("#chat-img").addEventListener("change", async (e) => { await addChatImgs(e.target.files); e.target.value = ""; });
  // 可以直接貼上截圖（⌘V）或拖曳到聊天框
  input.addEventListener("paste", (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); addChatImgs(f); } });
  const box = input.closest(".chatbox");
  box.addEventListener("dragover", (e) => { e.preventDefault(); box.classList.add("over"); });
  box.addEventListener("dragleave", () => box.classList.remove("over"));
  box.addEventListener("drop", (e) => { e.preventDefault(); box.classList.remove("over"); addChatImgs(e.dataTransfer.files); });

  const send = async (text) => {
    const imgs = state.chatImgs.slice();
    if (!text.trim() && !imgs.length) return;
    log.push({ from: "me", time: hhmm(), html: `${text.trim() ? esc(text).replace(/\n/g, "<br>") : ""}${imgs.length ? thumbs(imgs) : ""}` });
    log.push({ from: "ai", html: `<span class="loading"></span> ${imgs.length ? "AI 正在看截圖…" : "AI 正在想…"}`, pending: true });
    state.chatImgs = []; input.value = ""; grow(); paintChatImgs(); paintChat(t, role);
    $("#chat-send").disabled = true;
    try {
      const r = await api(`/trades/${t.id}/chat`, { role, text, images: imgs });
      log.pop();
      log.push({ from: "ai", time: hhmm(), html: r.kind === "check" ? concernResult(r) : `${esc(r.answer)}<div style="margin-top:6px">${aiTag(r)}</div>` });
      if (r.kind === "check") { await renderTrade(t.id, role); $("#chat-log")?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    } catch (err) {
      log.pop();
      log.push({ from: "ai", time: hhmm(), html: `抱歉，${esc(err.message)}` });
    }
    $("#chat-send").disabled = false;
    paintChat(t, role);
  };
  $("#chat-send").addEventListener("click", () => send(input.value));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); } });
  box.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", () => send(b.dataset.q)));
  $("#c-sample").addEventListener("click", () => send(CONCERN_SAMPLE[role] || CONCERN_SAMPLE.buyer));
}

function concernResult(r) {
  const s = r.scan, box = { 高: "bad", 中: "warn", 低: "ok" }[s.risk_level] || "warn";
  return `<div class="alert-box ${box}" style="margin-top:0"><b>${esc(s.risk_level)}風險｜${esc(s.content_type || "")}</b><br>${esc(s.summary)}</div>
    ${r.bank_checks.map((c) => `<div class="alert-box ${c.bad ? "bad" : "ok"}">🏦 銀行比對：${esc(c.message)}</div>`).join("")}
    ${s.scam_patterns.length ? `<div class="chips" style="margin:8px 0">${s.scam_patterns.map((p) => `<span class="chip high">${esc(p)}</span>`).join("")}</div>` : ""}
    ${s.flagged.map((f) => `<div class="quote"><b>「${esc(f.quote)}」</b><span>${esc(f.reason)}</span></div>`).join("")}
    ${s.link_warnings.length ? `<ul class="clean">${s.link_warnings.map((w) => `<li>⚠️ ${esc(w)}</li>`).join("")}</ul>` : ""}
    <h3>建議你這樣做</h3><ul class="clean">${s.advice.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
    <div style="margin-top:4px">${aiTag(r)}</div>`;
}

const reload = (t, role) => renderTrade(t.id, role);

function renderAction(t, role, link) {
  const box = $("#action");
  const S = t.status;
  const isBuyer = role === "buyer";
  const demo = (label) => `<div class="card demo"><h2>Demo 用</h2><button class="btn ghost small" id="deadline">${label}</button></div>`;
  const bindDemo = () => $("#deadline")?.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    await api(`/trades/${t.id}/simulate-deadline`, {}); reload(t, role);
  }));
  // 等對方動作時，標題右邊的「更新狀態」
  const waitHead = (title) => `<div class="row"><h2 style="margin:0">${title}</h2><span class="spacer"></span>
    <button type="button" class="btn soft small" data-refresh>↻ 更新狀態</button></div>`;

  if (S === "pending_seller" && isBuyer) {
    box.innerHTML = `<div class="card">
      ${waitHead("等賣家同意用保管交易")}
      <p class="small">把交易連結傳給賣家。AI 可以幫你寫一段不會讓對方覺得被懷疑的邀請訊息。</p>
      <button class="btn primary block" id="invite">✦ AI 幫我寫邀請訊息</button>
      <div id="invite-out"></div></div>`;
    $("#invite").addEventListener("click", (e) => busy(e.currentTarget, "AI 正在寫…", async () => {
      const r = await api(`/trades/${t.id}/invite`, { role: "buyer" });
      const msg = r.message.replace("{連結}", link);
      $("#invite-out").innerHTML = `<div class="msg" style="margin-top:12px">${esc(msg)}</div>
        <div class="row" style="margin-top:8px">${aiTag(r)}<span class="spacer"></span><button class="btn small" id="copy">複製</button></div>`;
      $("#copy").addEventListener("click", () => navigator.clipboard.writeText(msg).then(() => toast("已複製，可以貼給賣家")));
    }));
    return;
  }
  if (S === "pending_seller") {
    box.innerHTML = `<div class="card">
      <h2>確認交易單，同意用價金保管</h2>
      <div class="msg">
        <b>${esc(t.item)}</b>｜$${money(t.price)}｜${esc(t.delivery)}
        ${t.condition ? `<br>商品狀況：${esc(t.condition)}` : ""}${t.notes ? `<br>其他約定：${esc(t.notes)}` : ""}
      </div>
      <p class="small" style="margin-top:8px">交易單是 AI 從你們的對話整理、買家確認過的。<b>內容不對請先跟買家說，不要按同意</b>。雙方都同意後，銀行才會開立這筆交易專屬的虛擬帳號；之後有爭議，就以這張交易單和存下來的對話為準。</p>
      <p class="small">買家付款後，錢會先放在華南銀行。你出貨、買家確認收貨後，錢會撥到你的帳戶。</p>
      ${payoutField("payout")}
      <div id="idv-wrap">${idvField(t.policy.id_verify, "idv")}</div>
      <button class="btn primary block" id="accept">同意並送出</button>
      <div id="accept-err"></div></div>`;
    bindPayout("payout");
    hnHook = () => { const w = $("#idv-wrap"); if (w) w.innerHTML = idvField(t.policy.id_verify, "idv"); };
    $("#accept").addEventListener("click", (e) => busy(e.currentTarget, "比對警示帳戶中…", async () => {
      try {
        const payout = readPayout("payout");
        if (!payout) throw new Error("請選擇或填寫收款帳戶");
        await api(`/trades/${t.id}/accept`, { payout_account: payout, id_verified: state.hn.loggedIn || !!$("#idv")?.checked });
        reload(t, role);
      } catch (err) {
        $("#accept-err").innerHTML = `<div class="alert-box bad">${esc(err.message)}</div>`;
      }
    }));
    return;
  }
  if (S === "awaiting_payment" && isBuyer) {
    box.innerHTML = `<div class="card">
      <h2>付款</h2>
      <div class="alert-box ok" style="margin-top:0">✓ 賣家已同意交易單</div>
      <p class="small" style="margin-top:10px">轉帳、掃碼、超商都可以付。錢會先放在華南銀行，<b>你付款後賣家才會寄件</b>，收到貨確認沒問題才撥給賣家。</p>
      <a class="btn primary block" href="#/pay/${t.id}">前往付款 →</a>
      <div class="alert-box ok">🔒 付款頁只會從這裡打開。有人私訊說帳號換了、要另外付費，都是詐騙，請把訊息傳給下面的「交易小幫手」檢查。</div>
    </div>`;
    return;
  }
  if (S === "awaiting_payment") {
    const payLink = `${location.origin}/#/pay/${t.id}`;
    box.innerHTML = `<div class="card">
      ${waitHead("付款連結已產生，傳給買家")}
      <p class="small">交易單已確認，銀行已經開好這筆交易的付款頁。把連結傳給買家，買家可以用轉帳、掃碼或超商付款，錢會先進到華南銀行保管。</p>
      <div class="msg" style="margin-top:8px;word-break:break-all">${esc(payLink)}</div>
      <button class="btn primary block" style="margin-top:10px" id="copy-pay">複製付款連結</button>
      <h3>接下來你要做的事</h3>
      <ol class="clean">
        <li>等交易狀態變成「<b>銀行保管中</b>」，代表錢已經在銀行。<b>不用看買家傳的轉帳截圖</b>，截圖可能是假的。</li>
        <li>看到「銀行保管中」後 <b>${t.policy.ship_days} 天內</b>出貨，並在這裡上傳寄件單。</li>
        <li>買家取貨後 ${t.policy.confirm_days} 天內驗收；確認收貨或期限到了沒提出問題，錢就撥到你的帳戶。</li>
      </ol>
    </div>`;
    $("#copy-pay").addEventListener("click", () => navigator.clipboard.writeText(payLink).then(() => toast("已複製，可以貼給買家")).catch(() => toast("請手動複製上面的連結")));
    return;
  }
  if (S === "funded" && !isBuyer) {
    const meetup = t.delivery === "面交";
    box.innerHTML = `<div class="card">
      <div class="alert-box ok" style="margin-top:0">🏦 銀行已確認收到 $${money(t.price)}，款項保管中，可以安心${meetup ? "面交" : "出貨"}。</div>
      <h2 style="margin-top:14px">${meetup ? "面交完成後按下方按鈕" : `請在 ${esc(t.ship_deadline)} 前出貨`}</h2>
      ${meetup ? "" : `
        <p class="field-title">寄件單據</p>
        ${dropField("receipt", "拍照或選擇寄件單，或拖曳到這裡", "AI 會自動讀出物流業者和寄件編號", false)}
        <div id="receipt-out"></div>
        <label>物流業者</label><input id="carrier" placeholder="例：黑貓宅急便">
        <label>寄件編號</label><input id="tracking" placeholder="例：9071-2345-6789">`}
      <button class="btn primary block" id="ship">${meetup ? "已面交" : "送出出貨資料"}</button>
    </div>
    ${meetup ? "" : `<div class="card demo"><h2>Demo 用</h2>
      <button class="btn ghost small" id="demo-slip">模擬：上傳示範寄件單</button>
      <p class="small muted" style="margin-top:6px">帶入 docs/demo-images/05_寄件單.png，讓 AI 讀出寄件編號。</p></div>`}`;
    const readSlip = async (imgs) => {
      if (!imgs.length) return;
      $("#receipt-out").innerHTML = `<p class="small"><span class="loading"></span> AI 正在讀寄件單…</p>`;
      try {
        const r = await api(`/trades/${t.id}/read-receipt`, { receipt_image: imgs[0] });
        $("#carrier").value = r.receipt.carrier;
        $("#tracking").value = r.receipt.tracking_no;
        $("#receipt-out").innerHTML = `<div class="msg" style="margin-top:8px">${r.receipt.readable ? "已讀出寄件資料，請確認下方欄位。" : "看不出這是寄件單據，請重拍或手動填寫。"}${r.receipt.note ? "<br>" + esc(r.receipt.note) : ""}</div>
          ${r.receipt.suspicious ? `<div class="alert-box warn">這張單據有些地方需要確認。送出後會由協調專員再確認，撥款可能會比較慢。</div>` : ""}
          <div style="margin-top:4px">${aiTag(r)}</div>`;
      } catch (err) { $("#receipt-out").innerHTML = `<p class="small" style="color:var(--high)">${esc(err.message)}</p>`; }
    };
    const slipUp = bindUpload("receipt", readSlip, 1);
    $("#demo-slip")?.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
      const blob = await fetch(`/demo-images/${encodeURIComponent("05_寄件單.png")}`).then((r) => { if (!r.ok) throw new Error("找不到示範寄件單"); return r.blob(); });
      const imgs = await readImages([new File([blob], "05_寄件單.png", { type: blob.type || "image/png" })], 1);
      slipUp?.set(imgs);
      $("#receipt-out").scrollIntoView({ behavior: "smooth", block: "center" });
    }));
    $("#ship").addEventListener("click", (e) => busy(e.currentTarget, "送出中…", async () => {
      await api(`/trades/${t.id}/ship`, { tracking_no: $("#tracking")?.value || "", carrier: $("#carrier")?.value || "" });
      reload(t, role);
    }));
    return;
  }
  if (S === "funded") {
    box.innerHTML = `<div class="card">
      <div class="alert-box ok" style="margin-top:0">🏦 你的 $${money(t.price)} 在華南銀行保管中，賣家拿不到。</div>
      <p class="small" style="margin-top:10px">賣家要在 <b>${esc(t.ship_deadline)}</b> 前出貨，沒出貨會自動退款給你。</p>
      <button class="btn danger block" id="dispute-open">聯絡不到賣家／有問題</button>
      <div id="dispute-form"></div>
    </div>${demo("模擬：出貨期限到了，賣家沒出貨")}`;
    bindDispute(t, role);
    bindDemo();
    return;
  }
  if (S === "shipped" && isBuyer) {
    box.innerHTML = `<div class="card">
      <h2>收到商品了嗎？</h2>
      ${t.shipping?.tracking_no ? `<p class="small">${esc(t.shipping.carrier)} ${esc(t.shipping.tracking_no)}</p>` : ""}
      ${shipFlags(t) ? `<div class="alert-box warn"><b>⚠️ 寄件單據有疑點</b>${shipFlags(t)}
        收到商品前先不要確認收貨。期限到了也<b>不會自動撥款</b>，會交給協調專員確認。</div>` : ""}
      ${!t.confirm_deadline
        ? `<div class="alert-box ok">📦 還沒取貨。<b>物流顯示你已取貨後</b>，才開始算 ${t.policy.confirm_days} 天的確認期，不用擔心還沒拿到貨錢就被撥走。</div>`
        : shipFlags(t) ? "" : `<p class="small">請在 <b>${esc(t.confirm_deadline)}</b> 前確認，期限內沒提出問題會自動撥款給賣家。</p>`}
      <p class="small">商品沒問題就直接確認，不用拍照；有問題再回報。</p>
      <button class="btn primary block" id="confirm">沒問題，確認收貨並撥款</button>
      <button class="btn block" style="margin-top:10px" id="problem-open">商品有問題</button>
      <div id="problem" hidden>
        <div class="sep"></div>
        <h3 style="margin-top:0">回報問題</h3>
        <label for="d-reason">問題類型</label>
        <div class="select-wrap"><select id="d-reason">${["商品與描述不符", "商品有損壞", "少了配件", "收到的是空包或其他東西", "其他"].map((r) => `<option>${r}</option>`).join("")}</select></div>
        <p class="field-title">收到商品的照片</p>
        ${dropField("recv", "拍照或選擇收貨照片，或拖曳到這裡", "最多 2 張：商品正面、瑕疵、配件")}
        <label for="recv-note">說明</label>
        <textarea id="recv-note" style="min-height:80px" placeholder="例：收到的顏色跟刊登的不一樣，也沒有充電線"></textarea>
        <button class="btn block" id="recv-check">✦ 請 AI 對照刊登描述（選填）</button>
        <p class="small muted" style="margin-top:6px">AI 只幫你把差異整理成證據，不會替你判定；送出後先跟賣家協商，談不攏再由協調專員看雙方證據處理。</p>
        <div id="recv-out"></div>
        <button class="btn danger block" id="d-send">送出問題，暫停撥款</button>
      </div>
    </div>
    <div class="card demo"><h2>Demo 用</h2>
      <div class="row wrap">
        ${t.confirm_deadline ? `<button class="btn ghost small" id="deadline">模擬：確認期限到了</button>`
          : `<button class="btn ghost small" id="pickup">模擬：物流顯示買家已取貨</button>`}
        <button class="btn ghost small" id="demo-recv">模擬：上傳示範收貨照片</button>
      </div>
      <p class="small muted" style="margin-top:6px">${t.confirm_deadline ? "" : "正式上線時，用寄件編號向物流業者查詢取貨狀態。"}收貨照片會打開「商品有問題」，帶入 docs/demo-images/07（灰色主機、沒有充電線）並請 AI 對照。</p>
    </div>`;
    $("#pickup")?.addEventListener("click", (e) => busy(e.currentTarget, "", async () => { await api(`/trades/${t.id}/pickup`, {}); reload(t, role); }));
    let recvImgs = [];
    const recvUp = bindUpload("recv", (imgs) => (recvImgs = imgs), 2);
    const openProblem = () => { $("#problem").hidden = false; $("#problem-open").hidden = true; };
    $("#problem-open").addEventListener("click", () => { openProblem(); $("#problem").scrollIntoView({ behavior: "smooth", block: "start" }); });
    $("#d-send").addEventListener("click", (e) => busy(e.currentTarget, "送出並請 AI 整理…", async () => {
      if (!recvImgs.length && !$("#recv-note").value.trim()) throw new Error("請附上照片或寫一下狀況");
      await api(`/trades/${t.id}/dispute`, { reason: $("#d-reason").value, text: $("#recv-note").value, images: recvImgs });
      reload(t, role);
    }));
    $("#demo-recv").addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
      openProblem();
      const name = "07_收貨照片_灰色主機沒有充電線.png";
      const blob = await fetch(`/demo-images/${encodeURIComponent(name)}`).then((r) => { if (!r.ok) throw new Error("找不到示範收貨照片"); return r.blob(); });
      recvUp?.set(await readImages([new File([blob], name, { type: blob.type || "image/png" })], 2));
      if (!$("#recv-note").value) $("#recv-note").value = "收到的顏色跟刊登的不一樣，盒子裡也沒有充電線";
      $("#recv-check").click();
      $("#recv-check").scrollIntoView({ behavior: "smooth", block: "center" });
    }));
    $("#recv-check").addEventListener("click", (e) => busy(e.currentTarget, "AI 比對中…", async () => {
      const r = await api(`/trades/${t.id}/check-received`, { images: recvImgs, note: $("#recv-note").value });
      const c = r.check, cls = { 符合: "low", 部分不符: "mid", 明顯不符: "high" }[c.verdict] || "mid";
      $("#recv-out").innerHTML = `<div class="risk ${cls}"><div class="row"><b>比對結果：${esc(c.verdict)}</b><span class="spacer"></span>${aiTag(r)}</div>
        <ul class="clean">${c.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
        <p class="small muted">AI 對照結果會附在問題裡當證據，不是最後判定。</p></div>`;
    }));
    $("#confirm").addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
      await api(`/trades/${t.id}/confirm`, {}); reload(t, role);
    }));
    bindDemo();
    return;
  }
  if (S === "shipped") {
    box.innerHTML = `<div class="card">${waitHead("已出貨，等買家確認")}
      ${!t.confirm_deadline
        ? `<p class="small">物流顯示買家取貨後，買家有 ${t.policy.confirm_days} 天可以確認收貨；期限內沒提出問題，錢會自動撥到你的帳戶。</p>`
        : t.shipping?.suspicious
        ? `<p class="small">寄件資料需要協調專員確認。買家確認收貨後就會撥款；如果買家到 <b>${esc(t.confirm_deadline)}</b> 都沒確認，會由協調專員確認後再處理。</p>`
        : `<p class="small">買家確認收貨、或 <b>${esc(t.confirm_deadline)}</b> 前沒提出問題，錢會自動撥到你的帳戶。</p>`}</div>`;
    return;
  }
  if (S === "disputed") {
    const d = t.dispute, stg = d.stage || "mediate";
    const pending = (d.proposals || []).find((p) => p.status === "pending");
    const history = (d.proposals || []).filter((p) => p.status !== "pending");
    const issue = `<div class="msg"><b>${esc(d.by || "買家")}提出：</b>${esc(d.reason)}。${esc(d.buyer_text)}${d.seller_text ? `\n<b>賣家說明：</b>${esc(d.seller_text)}` : ""}</div>
      ${thumbs(d.images || [])}
      ${history.length ? `<ul class="clean small" style="margin-top:8px">${history.map((p) => `<li>賣家提議「${esc(p.label)}」：買家${p.status === "accepted" ? "接受" : "不接受"}</li>`).join("")}</ul>` : ""}`;
    const stages = `<div class="d-stages">
      <span class="${stg === "negotiate" || stg === "returning" ? "on" : "done"}">① 雙方協商</span><span>›</span>
      <span class="${stg === "mediate" ? "on" : ""}">② 協調專員</span><span>›</span>
      <span>③ 外部管道</span></div>`;
    let body = "";
    if (stg === "negotiate" && isBuyer) {
      body = `
        <p class="small">錢暫停撥出，繼續由華南銀行保管。先跟賣家在這裡談，<b>${esc(d.negotiate_until || "")}</b> 前沒談成，會自動交給協調專員。</p>
        ${pending ? `<div class="offer"><b>賣家提議：${esc(pending.label)}</b>${pending.text ? `<p class="small" style="margin:4px 0 0">${esc(pending.text)}</p>` : ""}
          <div class="row" style="margin-top:10px"><button class="btn" style="flex:1" data-respond="0">不接受</button>
          <button class="btn primary" style="flex:1" data-respond="1">接受</button></div></div>`
        : `<div class="alert-box ok">等賣家回覆處理方式…</div>`}
        <div class="row wrap" style="margin-top:12px">
          <button class="btn" style="flex:1" id="esc-btn">請協調專員介入</button>
          <button class="btn" style="flex:1" id="withdraw-btn">問題解決了，確認收貨</button>
        </div>`;
    } else if (stg === "negotiate") {
      body = `
        <p class="small">買家回報了問題，錢暫停撥出。可以先跟買家在這裡談，<b>${esc(d.negotiate_until || "")}</b> 前沒談成，會交給協調專員。</p>
        ${pending ? `<div class="alert-box ok">已提議「${esc(pending.label)}」，等買家回覆…</div>` : `
          <label for="p-kind">你想怎麼處理？</label>
          <div class="select-wrap"><select id="p-kind">
            <option value="partial">提議部分退款</option>
            <option value="return">退貨後全額退款</option>
            <option value="full_refund">直接全額退款</option>
            <option value="explain">我沒有問題，寫說明請協調專員判斷</option>
          </select></div>
          <div id="p-amount-wrap"><label for="p-amount">退給買家多少（元）</label>
            <input id="p-amount" type="number" inputmode="numeric" min="1" max="${t.price - 1}" placeholder="例：300（剩下的撥給你）"></div>
          <label for="p-text">說明（選填）</label>
          <textarea id="p-text" style="min-height:70px" placeholder="例：充電線我補寄，或退你 300 元"></textarea>
          <button class="btn primary block" id="p-send">送出</button>`}
        <button class="btn block" style="margin-top:10px" id="esc-btn">請協調專員介入</button>`;
    } else if (stg === "returning") {
      body = isBuyer
        ? `<div class="alert-box ok" style="margin-top:0">雙方同意退貨後全額退款。請把商品寄回給賣家，賣家確認收到後，銀行就把 $${money(t.price)} 退給你。</div>`
        : `<div class="alert-box ok" style="margin-top:0">雙方同意退貨後全額退款。收到買家寄回的商品後按確認，銀行會把 $${money(t.price)} 退給買家。</div>
           <button class="btn primary block" id="ret-btn">已收到退貨</button>`;
    } else {
      body = `<p class="small">錢繼續由華南銀行保管。<b>協調專員</b>會看交易單、存證的對話、照片和雙方說法後處理，有需要會在這裡聯絡你。</p>
        ${contactBox(t, role)}
        ${!isBuyer && !d.seller_text ? `<label for="reply">你的說明</label><textarea id="reply" style="min-height:80px" placeholder="例：寄出前有拍照，商品是完整的"></textarea>
          <button class="btn primary block" id="reply-btn">送出說明</button>` : ""}`;
    }
    box.innerHTML = `<div class="card">
      <h2>${{ negotiate: "雙方協商中", returning: "退貨中" }[stg] || "協調專員處理中"}</h2>
      ${stages}
      ${issue}
      ${body}
    </div>
    ${stg === "mediate" ? `<div class="card"><h2>如果還是談不攏</h2>${outsideRoutes()}${reportLink(t, role)}</div>` : ""}
    ${stg === "negotiate" ? `<div class="card demo"><h2>Demo 用</h2><button class="btn ghost small" id="deadline">模擬：協商期限到了</button></div>` : ""}`;
    const act = (path, body, label) => async (e) => busy(e.currentTarget, label || "", async () => { await api(`/trades/${t.id}/${path}`, body || {}); reload(t, role); });
    box.querySelectorAll("[data-respond]").forEach((b) => b.addEventListener("click", act("respond", { accept: b.dataset.respond === "1" })));
    $("#esc-btn")?.addEventListener("click", act("escalate", { role }, "交給協調專員…"));
    $("#withdraw-btn")?.addEventListener("click", act("withdraw"));
    $("#ret-btn")?.addEventListener("click", act("return-received"));
    const kind = $("#p-kind");
    kind?.addEventListener("change", () => ($("#p-amount-wrap").hidden = kind.value !== "partial"));
    $("#p-send")?.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
      const text = $("#p-text").value.trim();
      if (kind.value === "explain") {
        if (!text) throw new Error("請寫一下說明");
        await api(`/trades/${t.id}/seller-reply`, { text });
        await api(`/trades/${t.id}/escalate`, { role });
      } else {
        await api(`/trades/${t.id}/propose`, { kind: kind.value, amount: Number($("#p-amount")?.value || 0), text });
      }
      reload(t, role);
    }));
    $("#cr-btn")?.addEventListener("click", (e) => busy(e.currentTarget, "送出中…", async () => {
      await api(`/trades/${t.id}/contact-reply`, { role, text: $("#cr-text").value }); reload(t, role);
    }));
    $("#reply-btn")?.addEventListener("click", (e) => busy(e.currentTarget, "送出並更新 AI 整理…", async () => {
      const text = $("#reply").value.trim();
      if (!text) throw new Error("請填寫說明");
      await api(`/trades/${t.id}/seller-reply`, { text }); reload(t, role);
    }));
    bindDemo();
    return;
  }
  const after = t.dispute ? `<div class="card"><h2>對處理結果有異議？</h2>${outsideRoutes()}${reportLink(t, role)}</div>` : "";
  const st = t.settlement;
  if (S === "released" && st?.refund) {
    box.innerHTML = `<div class="card center"><div style="font-size:40px">🤝</div><h2>雙方談成，已結案</h2>
      <p class="small">退給買家 $${money(st.refund)}，撥給賣家 $${money(st.release)}。</p></div>${after}`;
    return;
  }
  if (S === "released") {
    box.innerHTML = `<div class="card center"><div style="font-size:40px">✅</div><h2>交易完成</h2><p class="small">$${money(t.price)} 已撥到賣家帳戶。</p></div>${after}`;
    return;
  }
  if (S === "refunded") {
    box.innerHTML = `<div class="card center"><div style="font-size:40px">↩️</div><h2>已退款給買家</h2><p class="small">$${money(t.price)} 已退回買家。</p></div>${after}`;
  }
}

// 外部管道：依糾紛性質轉介。個人偶爾賣二手通常不算消保法的「企業經營者」，所以消保管道只適用商家
function outsideRoutes() {
  return `<ul class="clean">
    <li>🚨 <b>疑似詐騙</b>（空包、假貨、賣家失聯）：打 <a href="tel:165">165</a> 或到警察局報案。</li>
    <li>🤝 <b>個人賣家的買賣糾紛</b>：到住所地的<b>公所調解委員會</b>申請調解，免費；調解成立、經法院核定後，跟確定判決效力一樣。</li>
    <li>🏪 <b>賣家是經常在賣的商家</b>：打 <a href="tel:1950">1950 消費者服務專線</a> 申訴，或找消基會。</li>
  </ul>
  <p class="small muted">個人偶爾賣二手東西，通常不適用消保法，所以一般二手糾紛走調解比較適合。</p>`;
}

function reportLink(t, role) {
  return `<a class="btn block" style="margin-top:10px" href="#/t/${t.id}/report?as=${role}">📄 下載爭議資料包（可存成 PDF）</a>
    <p class="small muted" style="margin-top:6px">交易單、存證對話、出貨與收貨紀錄、雙方說法整理成一份，帶去調解、報案或申訴時直接用。</p>`;
}

// ---------------- 爭議資料包（給調解委員會、警察、消保單位） ----------------

async function renderReport(id, role) {
  let t;
  try { t = await api(`/trades/${id}`); } catch (e) { view.innerHTML = `<div class="card">${esc(e.message)}</div>`; return; }
  const isBank = role === "ops", isBuyer = role === "buyer";
  const d = t.dispute, s = d?.ai_summary, ev = t.evidence, sh = t.shipping;
  // 賣家版不含寄件單疑點細節和買家回報的內容（避免騙子拿來調整手法）
  const flags = (isBank || isBuyer) ? (sh?.flags || []) : [];
  const concerns = (t.concerns || []).filter((c) => isBank || c.by === (isBuyer ? "買家" : "賣家"));
  const row = (k, v) => v ? `<tr><th>${k}</th><td>${v}</td></tr>` : "";
  view.innerHTML = `
    <div class="no-print row" style="margin-bottom:10px">
      <a href="#/t/${t.id}?as=${isBank ? "buyer" : role}">← 回交易</a><span class="spacer"></span>
      <button class="btn primary small" onclick="window.print()">列印／存成 PDF</button>
    </div>
    <div class="report">
      <h1>爭議資料包</h1>
      <p class="small muted">交易編號 ${esc(t.id)}｜產生時間 ${new Date().toLocaleString("zh-TW")}｜價金轉繼站（款項由華南銀行保管）</p>
      <h2>一、雙方同意的交易單</h2>
      <table class="kv">${row("品項", esc(t.item))}${row("金額", "$" + money(t.price))}${row("寄送方式", esc(t.delivery))}
        ${row("商品狀況", esc(t.condition))}${row("其他約定", esc(t.notes))}${row("賣家同意時間", esc(t.agreed_at || ""))}</table>
      <h2>二、建立交易時的原始對話（存證）</h2>
      ${ev ? `<p class="small">存證時間 ${esc(ev.time)}｜指紋 ${esc(ev.fingerprint)}（內容被改過，指紋就會不一樣）</p>
        ${ev.text ? `<div class="msg" style="white-space:pre-wrap">${esc(ev.text)}</div>` : ""}${thumbs(ev.images)}` : `<p class="small">建立交易時沒有提供對話。</p>`}
      <h2>三、付款與出貨</h2>
      <table class="kv">${row("保管帳號", esc(t.virtual_account || ""))}${row("買家付款", esc(t.funded_at || ""))}
        ${row("物流", sh ? esc(`${sh.carrier || ""} ${sh.tracking_no || ""}`) : "")}${row("AI 讀寄件單", esc(sh?.receipt_ai?.note || ""))}
        ${row("物流顯示取貨", esc(t.picked_up_at || ""))}</table>
      ${flags.length ? `<div class="alert-box warn"><b>寄件單據疑點</b><ul class="clean">${flags.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}
      <h2>四、收貨比對</h2>
      ${t.received_check ? `<p><b>AI 比對結果：${esc(t.received_check.verdict)}</b></p><ul class="clean">${t.received_check.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="small">沒有做收貨比對。</p>`}
      ${d ? `<h2>五、爭議內容</h2>
        <table class="kv">${row("提出", esc(d.by || "買家"))}${row("原因", esc(d.reason))}${row("買家說法", esc(d.buyer_text))}${row("賣家說法", esc(d.seller_text || "賣家尚未回應"))}
          ${row("處理結果", d.resolution === "agreed" && t.settlement ? `雙方談成：退給買家 $${money(t.settlement.refund)}、撥給賣家 $${money(t.settlement.release)}` : d.resolution ? `協調專員判定${d.resolution === "release" ? "撥款給賣家" : "退款給買家"}` : "處理中")}
          ${row("處置理由", esc([...(d.resolution_reasons || []), d.resolution_note || ""].filter(Boolean).join("；")))}</table>
        ${(d.contacts || []).length ? `<h3>協調專員與雙方的聯絡紀錄</h3><ul class="clean">${d.contacts.map((c) => `<li>${esc(c.time)}｜${esc(c.from)} → ${esc(c.to)}：${esc(c.text)}</li>`).join("")}</ul>` : ""}
        ${thumbs(d.images || [])}
        ${s ? `<h3>AI 整理（僅供參考，由人員決定）</h3><ul class="clean">${s.timeline.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <p class="small">已有證據：${s.evidence.map(esc).join("；") || "無"}</p>` : ""}` : ""}
      ${concerns.length ? `<h2>六、回報的可疑內容</h2><ul class="clean">${concerns.map((c) => `<li>${esc(c.time)}｜${esc(c.by)}｜${esc(c.risk_level)}風險｜${esc(c.summary)}</li>`).join("")}</ul>` : ""}
      <h2>交易紀錄</h2>
      <ul class="timeline">${t.events.map((e) => `<li><span class="who">${esc(e.who)}</span>${esc(e.text)}<br><span class="time">${esc(e.time)}</span></li>`).join("")}</ul>
      <p class="small muted" style="margin-top:16px">這份資料含有交易雙方的對話與交易內容，只交給處理的機構（調解委員會、警察、消保單位），不要公開張貼。</p>
    </div>`;
}

// ---------------- 付款頁（賣家傳給買家的付款連結） ----------------

const PAY_METHODS = [
  ["transfer", "轉帳"], ["qr", "掃碼付款"], ["store", "超商繳費"],
];

async function renderPay(id, method = "transfer") {
  let t;
  try { t = await api(`/trades/${id}`); } catch (e) { view.innerHTML = `<div class="card">${esc(e.message)}</div>`; return; }
  const head = `
    <div class="card pay-head">
      <p class="small" style="margin:0;color:var(--brand);font-weight:700">華南銀行 價金保管付款（模擬）</p>
      <h1 style="margin:6px 0 2px">${esc(t.item)}</h1>
      <div class="row"><span class="price">$${money(t.price)}</span><span class="spacer"></span><span class="small muted">交易編號 ${esc(t.id)}</span></div>
      <p class="small muted">${esc(t.delivery)}${t.seller_name ? "｜賣家 " + esc(t.seller_name) : ""}${t.condition ? "｜" + esc(t.condition) : ""}</p>
    </div>`;
  const after = `
    <div class="card">
      <h2>付款之後會發生什麼？</h2>
      <ol class="clean">
        <li><b>錢先放在華南銀行</b>：賣家會看到「銀行保管中」，但還拿不到錢。</li>
        <li><b>賣家 ${t.policy.ship_days} 天內寄出</b>並上傳寄件單；沒寄出，錢<b>自動退給你</b>。</li>
        <li><b>你取貨後 ${t.policy.confirm_days} 天內驗收</b>：沒問題按「確認收貨」，錢才撥給賣家；有問題按「商品有問題」，錢繼續保管，先跟賣家協商，談不攏由協調專員處理。</li>
      </ol>
    </div>`;
  if (t.status === "pending_seller") {
    view.innerHTML = head + `<div class="card"><h2>還不能付款</h2><p>賣家還沒確認交易單。賣家同意後，銀行才會開立付款方式。</p></div>`;
    return;
  }
  if (t.status !== "awaiting_payment") {
    view.innerHTML = head + `<div class="card center"><div style="font-size:40px">✅</div><h2>已經付款</h2>
      <p class="small">錢在華南銀行保管中（目前狀態：${esc(t.status_label)}）。</p>
      <a class="btn primary block" href="#/t/${t.id}?as=buyer">回到交易頁</a></div>` + after;
    return;
  }
  const body = {
    transfer: `
      <div class="vacct">
        <div class="row"><small>華南銀行 價金保管帳戶（模擬）</small><span class="spacer"></span>
          <button type="button" class="copy-btn" id="copy-acct">複製帳號</button></div>
        <div class="num">${esc(t.virtual_account)}</div>
        <div class="row"><small>應付金額</small><span class="spacer"></span><b style="font-size:20px">$${money(t.price)}</b></div>
      </div>
      ${inHnApp() ? `
        <label for="pay-from">從你的華南銀行帳戶付款</label>
        <div class="select-wrap"><select id="pay-from">${state.hn.accounts.map((a, i) =>
          `<option value="${i}" ${a.default ? "selected" : ""}>${esc(a.label)}　${esc(a.account)}</option>`).join("")}</select></div>
        <button class="btn dark block" id="hn-pay">確認付款 $${money(t.price)}</button>
        <p class="small muted" style="margin-top:6px">在華南銀行 App 裡打開付款連結，就能直接選帳戶付款；實際付款會走 App 的安全驗證（例如臉部辨識）。用其他銀行的話，複製上面的帳號轉帳就好。</p>`
      : `<p class="small" style="margin-top:10px">複製上面的帳號，用任何銀行的 App、網銀或 ATM 轉帳都可以。這個帳號只用在這筆交易，金額要剛好 $${money(t.price)}。</p>`}`,
    qr: `
      <p class="small">用手機上支援 TWQR 的銀行 App 掃描，金額已經帶好。</p>
      <div class="qr" role="img" aria-label="付款 QR Code 示意">${qrSvg(t.id)}</div>
      <p class="small muted center">示意圖，比賽期間沒有接真的收款系統</p>`,
    store: `
      <p class="small">到超商櫃台或機台，用下面的繳費代碼付款。</p>
      <div class="vacct" style="margin-top:10px">
        <small>超商繳費代碼（模擬）</small>
        <div class="num">HN${esc(t.id)}${esc(t.virtual_account.replace(/\D/g, "").slice(-6))}</div>
        <div class="row"><small>應付金額</small><span class="spacer"></span><b style="font-size:20px">$${money(t.price)}</b></div>
      </div>
      <p class="small muted">繳費後約需要一段時間入帳，入帳後賣家才會看到「銀行保管中」。</p>`,
  }[method] || "";
  view.innerHTML = head + `
    <div class="card">
      <h2>選擇付款方式</h2>
      <div class="seg" id="pay-method">${PAY_METHODS.map(([k, label]) => `<button data-m="${k}" class="${k === method ? "on" : ""}">${label}</button>`).join("")}</div>
      <div style="margin-top:12px">${body}</div>
      <div class="alert-box ok">🏦 不管用哪一種方式，錢都會進到<b>華南銀行這筆交易的保管帳戶</b>，不會直接給賣家。</div>
    </div>
    ${after}
    <div class="card demo"><h2>Demo 用</h2><button class="btn ghost small" id="pay-done">模擬：付款完成</button></div>`;
  $("#pay-method").addEventListener("click", (e) => { if (e.target.dataset.m) renderPay(id, e.target.dataset.m); });
  $("#copy-acct")?.addEventListener("click", () => navigator.clipboard.writeText(t.virtual_account.replace(/\D/g, "")).then(() => toast("已複製帳號")).catch(() => toast("請手動抄寫帳號")));
  $("#hn-pay")?.addEventListener("click", (e) => busy(e.currentTarget, "付款中…", async () => {
    await api(`/trades/${t.id}/pay`, {});
    toast("付款完成，錢已在華南銀行保管");
    renderPay(id);
  }));
  $("#pay-done").addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    await api(`/trades/${t.id}/pay`, {});
    toast("付款完成，錢已在華南銀行保管");
    renderPay(id);
  }));
}

// 是不是在華南銀行 App 裡打開（示範：網址加 ?app=0 可以看「不是在華南 App 裡」的樣子）
function inHnApp() {
  return !/[?&]app=0\b/.test(location.search + location.hash);
}

// 付款 QR 的示意圖（不是真的 QR Code）
function qrSvg(seed) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const n = 21, cells = [];
  const finder = (x, y) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([a, b]) => x >= a && x < a + 7 && y >= b && y < b + 7);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (finder(x, y)) continue;
    h = (h * 1103515245 + 12345) >>> 0;
    if (h & 0x10000) cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
  }
  const box = (a, b) => `<rect x="${a}" y="${b}" width="7" height="7"/><rect x="${a + 1}" y="${b + 1}" width="5" height="5" fill="#fff"/><rect x="${a + 2}" y="${b + 2}" width="3" height="3"/>`;
  return `<svg viewBox="-1 -1 ${n + 2} ${n + 2}" width="180" height="180" shape-rendering="crispEdges"><rect x="-1" y="-1" width="${n + 2}" height="${n + 2}" fill="#fff"/><g fill="#1f2328">${box(0, 0)}${box(n - 7, 0)}${box(0, n - 7)}${cells.join("")}</g></svg>`;
}

// 寄件單據的疑點清單（AI 判斷＋銀行比對），只給買家和銀行看
function shipFlags(t) {
  const f = t.shipping?.flags || [];
  return f.length ? `<ul class="clean">${f.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
}

function bindDispute(t, role) {
  $("#dispute-open")?.addEventListener("click", () => {
    $("#dispute-form").innerHTML = `
      <label>問題類型</label>
      <select id="d-reason">${["賣家沒有出貨或聯絡不到", "商品與描述不符", "商品有損壞", "收到的是空包或其他東西", "其他"].map((r) => `<option>${r}</option>`).join("")}</select>
      <label>說明</label><textarea id="d-text" style="min-height:80px"></textarea>
      <p class="field-title">附上照片（選填）</p>
      ${dropField("d-img", "選擇圖片，或拖曳到這裡", "最多 2 張")}
      <button class="btn danger block" id="d-send">送出，暫停撥款</button>`;
    if (/不符/.test($("#recv-out")?.innerText || "")) $("#d-reason").value = "商品與描述不符";
    let imgs = [];
    bindUpload("d-img", (x) => (imgs = x), 2);
    $("#d-send").addEventListener("click", (e) => busy(e.currentTarget, "送出並請 AI 整理…", async () => {
      await api(`/trades/${t.id}/dispute`, { reason: $("#d-reason").value, text: $("#d-text").value, images: imgs });
      reload(t, role);
    }));
  });
}

// ---------------- 我的交易 ----------------

async function renderList() {
  const list = await api("/trades");
  view.innerHTML = `<h1>我的交易</h1><div class="card">${list.length ? list.map((t) => `
    <a class="list-item" href="#/t/${t.id}?as=buyer">
      <div style="flex:1"><b>${esc(t.item)}</b><div class="small muted">$${money(t.price)}｜${t.created_at}</div></div>
      <span class="badge status">${esc(t.status_label)}</span></a>`).join("") : `<p class="muted">還沒有交易。先到「防詐檢查」貼一段對話試試看。</p>`}</div>`;
  const cases = await api("/cases").catch(() => []);
  if (cases.length) view.insertAdjacentHTML("beforeend", `<h2>我的防詐諮詢</h2><div class="card">${cases.map((c) => `
    <div class="list-item" style="display:block">
      <div class="row"><b>${esc(c.id)}</b><span class="small muted" style="margin-left:6px">${esc(c.time)}</span><span class="spacer"></span><span class="badge ${c.status === "已回覆" ? "status" : "mid"}">${esc(c.status)}</span></div>
      <div class="small">${esc(c.content_type)}｜${esc(c.summary)}</div>
      ${c.reply ? `<div class="msg" style="margin-top:6px"><b>華南銀行防詐專員：</b>${esc(c.reply)}</div>` : ""}
    </div>`).join("")}</div>`);
}

// ---------------- 銀行後台 ----------------

async function renderOps(openId) {
  const list = await api("/trades");
  const holding = list.filter((t) => ["funded", "shipped", "disputed"].includes(t.status)).reduce((s, t) => s + t.price, 0);
  const disputes = list.filter((t) => t.status === "disputed" && (t.dispute?.stage || "mediate") === "mediate");
  const talking = list.filter((t) => t.status === "disputed" && (t.dispute?.stage || "mediate") !== "mediate");
  const cases = (await api("/cases").catch(() => [])).filter((c) => c.status === "待聯繫");
  view.innerHTML = `
    <h1>銀行後台</h1>
    <p class="sub">華南銀行專員看到的畫面：保管中的款項、民眾轉來的防詐諮詢、高風險交易，以及 AI 整理好的爭議案件。</p>
    <div class="stats">
      <div class="stat"><b>$${money(holding)}</b><span>保管中金額</span></div>
      <div class="stat"><b>${list.length}</b><span>交易數</span></div>
      <div class="stat"><b style="color:var(--high)">${disputes.length}</b><span>待處理爭議</span></div>
    </div>
    <div class="cols">
    <div class="col-main">
    ${!cases.length && !disputes.length ? `<div class="card center"><p class="muted">目前沒有待處理的爭議或防詐諮詢</p></div>` : ""}
    ${cases.length ? `<div class="card"><h2>防詐諮詢案件（${cases.length}）</h2>${cases.map((c) => `
      <div class="list-item" style="display:block">
        <div class="row">${c.paid ? `<span class="badge high">已交易・急件</span>` : ""}<span class="badge ${levelClass(c.risk_level)}">${esc(c.risk_level)}</span><b>${esc(c.id)}</b><span class="spacer"></span><span class="small muted">${esc(c.time)}</span></div>
        <div class="small" style="margin-top:4px">${esc(c.content_type)}｜AI：${esc(c.summary)}</div>
        ${c.scam_patterns.length ? `<div class="chips" style="margin:6px 0">${c.scam_patterns.map((p) => `<span class="chip high">${esc(p)}</span>`).join("")}</div>` : ""}
        ${c.text ? `<div class="msg small">${esc(c.text)}</div>` : ""}
        <div class="row" style="margin-top:6px"><input id="reply-${c.id}" value="${c.paid ? "已協助通報，請盡快撥打 165 報案並保留匯款紀錄。" : "確認是常見詐騙手法，請不要匯款，建議改用價金保管。"}"><button class="btn" style="flex:none;white-space:nowrap" data-case="${c.id}">回覆</button></div>
      </div>`).join("")}</div>` : ""}
    ${disputes.length ? `<h2 style="margin-top:8px">待處理爭議（${disputes.length}）</h2>` : ""}
    ${disputes.map((t) => disputeBrief(t)).join("")}
    ${talking.length ? `<h2 style="margin-top:16px">雙方協商中（${talking.length}）</h2>
      <p class="small muted">先讓買賣雙方自己談，談不攏或期限到了才會轉給協調專員。</p>
      ${talking.map((t) => disputeBrief(t)).join("")}` : ""}
    </div>
    <div class="col-side">
    <div class="card"><h2>所有交易</h2>${list.length ? list.map((t) => `
      <a class="list-item" href="#/t/${t.id}?as=buyer">
        <div style="flex:1"><b>${esc(t.item)}</b><div class="small muted">$${money(t.price)}｜${t.id}</div></div>
        <span class="badge ${levelClass(t.risk_level)}">${t.risk_level}</span>${t.shipping?.suspicious && t.status === "shipped" ? `<span class="badge mid">單據疑點</span>` : ""}${(t.concerns || []).some((c) => c.risk_level !== "低") ? `<span class="badge ${t.hold ? "high" : "mid"}">使用者回報</span>` : ""}<span class="badge status">${esc(t.status_label)}</span></a>`).join("") : `<p class="muted">還沒有交易</p>`}</div>
    </div>
    </div>`;
  view.querySelectorAll("[data-case]").forEach((b) => b.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    await api(`/cases/${b.dataset.case}/reply`, { text: $(`#reply-${b.dataset.case}`).value });
    toast("已回覆");
    renderOps();
  })));
}

// 雙方回報的可疑內容（只有銀行後台看得到全部）
function concernList(t) {
  const c = (t.concerns || []).filter((x) => x.risk_level !== "低");
  return c.length ? `<div class="alert-box warn"><b>使用者回報的可疑內容</b><ul class="clean">${c.map((x) =>
    `<li>${esc(x.by)}｜${esc(x.risk_level)}風險｜${esc(x.content_type || "")}：${esc(x.summary)}${x.bank_checks?.length ? "（" + x.bank_checks.map(esc).join("；") + "）" : ""}</li>`).join("")}</ul></div>` : "";
}

// 後台列表：只放事件簡介，點進去才處理
function disputeBrief(t) {
  const d = t.dispute, s = d.ai_summary;
  const flags = [
    t.shipping?.suspicious ? `<span class="badge mid">單據疑點</span>` : "",
    (t.concerns || []).some((c) => c.risk_level !== "低") ? `<span class="badge mid">使用者回報</span>` : "",
    d.seller_text ? `<span class="badge status">賣家已回應</span>` : `<span class="badge">賣家未回應</span>`,
    s ? `<span class="badge" style="background:var(--ai-soft);color:var(--ai)">AI 建議：${esc(s.suggested_outcome)}</span>` : "",
  ].join("");
  return `<a class="card brief" href="#/ops/${t.id}">
    <div class="row">${(d.stage || "mediate") === "mediate" ? `<span class="badge high">${d.by === "系統" ? "系統轉專員" : "待協調"}</span>`
      : `<span class="badge mid">${d.stage === "returning" ? "退貨中" : "協商中"}</span>`}<b>${esc(t.item)}</b><span class="spacer"></span><b>$${money(t.price)}</b></div>
    <p style="margin:8px 0 6px">${esc(d.by || "買家")}提出：${esc(d.reason)}${d.buyer_text ? `｜${esc(d.buyer_text.slice(0, 40))}${d.buyer_text.length > 40 ? "…" : ""}` : ""}</p>
    <div class="chips">${flags}</div>
    <div class="row" style="margin-top:8px"><span class="small muted">交易編號 ${t.id}</span><span class="spacer"></span><span class="small" style="color:var(--brand);font-weight:700">查看並處理 ›</span></div>
  </a>`;
}

const RESOLVE_REASONS = [
  "賣家提供了出貨前的商品照片或影片",
  "寄件單據查核無誤，物流顯示已取貨",
  "收到的商品與雙方同意的交易單不符",
  "寄件單據有疑點，無法證明已出貨",
  "賣家在期限內沒有回應",
  "買家沒有提供收貨照片或證據",
  "雙方已協商同意這個結果",
];

// 後台爭議案件：① 綜整 → ② 聯絡買家／賣家 → ③ 行員處理
async function renderOpsCase(id) {
  let t;
  try { t = await api(`/trades/${id}`); } catch (e) { view.innerHTML = `<div class="card">${esc(e.message)}</div>`; return; }
  const d = t.dispute;
  if (!d) { view.innerHTML = `<a class="btn small" href="#/ops">← 回後台</a><div class="card">這筆交易沒有爭議。</div>`; return; }
  const s = d.ai_summary, open = t.status === "disputed" && (d.stage || "mediate") === "mediate";
  const talking = t.status === "disputed" && !open;
  const contacts = d.contacts || [];
  view.innerHTML = `
    <div class="row" style="margin-bottom:8px"><a class="btn small" href="#/ops">← 回後台</a><span class="spacer"></span><a class="small" href="#/t/${t.id}/report?as=ops">完整資料包 ›</a></div>
    <div class="card">
      <div class="row"><span class="badge high">${d.by === "系統" ? "系統轉人工" : "爭議"}</span><span class="badge status">${esc(t.status_label)}</span><span class="spacer"></span><span class="small muted">交易編號 ${t.id}</span></div>
      <h1 style="margin-top:10px">${esc(t.item)}</h1>
      <div class="row"><span class="price">$${money(t.price)}</span><span class="spacer"></span><span class="small muted">${esc(t.delivery)}</span></div>
      <p class="small">${esc(d.by || "買家")}提出：<b>${esc(d.reason)}</b></p>
    </div>
    <div class="cols">
    <div class="col-main">
      <div class="card ai-card">
        <h2>① 綜整</h2>
        ${shipFlags(t) ? `<div class="alert-box warn"><b>寄件單據疑點</b>${shipFlags(t)}</div>` : ""}
        ${concernList(t)}
        <h3>雙方說法</h3>
        <div class="msg"><b>買家：</b>${esc(d.buyer_text || "（未填寫）")}${d.seller_text ? `\n<b>賣家：</b>${esc(d.seller_text)}` : "\n<b>賣家：</b>尚未回應"}</div>
        ${s ? `
          <div class="row" style="margin-top:12px"><h3 style="margin:0">✦ AI 爭議整理</h3><span class="spacer"></span>${aiTag(s)}</div>
          <h3>事件經過</h3><ul class="clean">${s.timeline.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
          <h3>已有證據</h3><ul class="clean">${s.evidence.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>無</li>"}</ul>
          <h3>還缺的證據</h3><ul class="clean">${s.missing_evidence.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>無</li>"}</ul>
          <div class="alert-box" style="background:var(--ai-soft);color:var(--ai)"><b>AI 建議：${esc(s.suggested_outcome)}</b><br>${esc(s.rationale)}</div>` : ""}
        ${thumbs(d.images || [])}
      </div>
      ${evidenceCard(t)}
    </div>
    <div class="col-side">
      <div class="card">
        ${talking ? `<div class="alert-box warn" style="margin-top:0">雙方還在協商${d.negotiate_until ? `（${esc(d.negotiate_until)} 前）` : ""}，談不攏或期限到了才會轉給你處理。</div>` : ""}
        <h2>② 聯絡買家／賣家</h2>
        ${contacts.length ? `<ul class="timeline">${contacts.map((c) => `<li><span class="who">${esc(c.from)} → ${esc(c.to)}</span>${esc(c.text)}<br><span class="time">${esc(c.time)}</span></li>`).join("")}</ul>` : `<p class="small muted">還沒有聯絡紀錄。</p>`}
        ${open ? `
          <div class="seg" id="c-to" style="margin-top:10px"><button data-to="buyer" class="on">聯絡買家</button><button data-to="seller">聯絡賣家</button></div>
          <div class="chips" style="margin:10px 0">${(s?.missing_evidence?.length ? s.missing_evidence.map((x) => `請提供：${x}`) : ["請提供出貨前的商品照片或影片", "請提供收到商品的開箱照片或影片", "請提供完整的對話紀錄"]).slice(0, 3)
            .map((x) => `<button class="chip" data-tpl="${esc(x)}">${esc(x)}</button>`).join("")}</div>
          <textarea id="c-msg" style="min-height:80px" placeholder="要請對方補充什麼？"></textarea>
          <button class="btn block" id="c-send">傳送給買家</button>
          <p class="small muted" style="margin-top:6px">訊息會出現在對方的交易頁，對方可以直接回覆。</p>` : ""}
      </div>
      <div class="card">
        <h2>③ 專員處理</h2>
        ${open ? `
          <p class="small muted">勾選理由，或寫下處置說明（至少一項），處理結果會留在交易紀錄和資料包裡。</p>
          ${RESOLVE_REASONS.map((r, i) => `<label class="check" style="margin-top:8px;font-weight:400"><input type="checkbox" data-reason="${i}"> ${esc(r)}</label>`).join("")}
          <label for="r-note">處置說明</label>
          <textarea id="r-note" style="min-height:80px" placeholder="例：賣家提供寄出前影片，商品與交易單相符，判定撥款"></textarea>
          <div class="row" style="margin-top:12px">
            <button class="btn" style="flex:1" data-resolve="refund">退款給買家</button>
            <button class="btn primary" style="flex:1" data-resolve="release">撥款給賣家</button>
          </div>
          <p class="small muted" style="margin-top:6px">AI 只負責整理，最後由協調專員決定。</p>`
        : talking ? `<p class="small muted">協商中，還不需要處理。</p>`
        : d.resolution === "agreed" ? `<div class="alert-box ok" style="margin-top:0"><b>雙方談成，已結案</b>（${esc(d.resolved_at || "")}）<br>
            退給買家 $${money(t.settlement?.refund || 0)}、撥給賣家 $${money(t.settlement?.release || 0)}</div>`
        : `<div class="alert-box ok" style="margin-top:0"><b>已處理：${d.resolution === "release" ? "撥款給賣家" : "退款給買家"}</b>（${esc(d.resolved_at || "")}）<br>
            理由：${esc([...(d.resolution_reasons || []), d.resolution_note || ""].filter(Boolean).join("；") || "未記錄")}</div>`}
      </div>
    </div>
    </div>`;
  if (!open) return;
  let to = "buyer";
  $("#c-to").addEventListener("click", (e) => {
    if (!e.target.dataset.to) return;
    to = e.target.dataset.to;
    $("#c-to").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.to === to));
    $("#c-send").textContent = to === "buyer" ? "傳送給買家" : "傳送給賣家";
  });
  view.querySelectorAll("[data-tpl]").forEach((b) => b.addEventListener("click", () => ($("#c-msg").value = b.dataset.tpl)));
  $("#c-send").addEventListener("click", (e) => busy(e.currentTarget, "傳送中…", async () => {
    await api(`/trades/${t.id}/contact`, { to, text: $("#c-msg").value });
    toast(to === "buyer" ? "已傳送給買家" : "已傳送給賣家");
    renderOpsCase(id);
  }));
  view.querySelectorAll("[data-resolve]").forEach((b) => b.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    const reasons = [...view.querySelectorAll("[data-reason]:checked")].map((x) => RESOLVE_REASONS[Number(x.dataset.reason)]);
    const note = $("#r-note").value.trim();
    if (!reasons.length && !note) throw new Error("請勾選處置理由，或輸入處置說明");
    await api(`/trades/${t.id}/resolve`, { outcome: b.dataset.resolve, note, reasons });
    toast(b.dataset.resolve === "release" ? "已撥款給賣家" : "已退款給買家");
    renderOpsCase(id);
  })));
}

// 買賣雙方：協調專員傳來的訊息，可以直接回覆
function contactBox(t, role) {
  const who = role === "seller" ? "賣家" : "買家";
  const mine = (t.dispute?.contacts || []).filter((c) => c.to === who || c.from === who);
  if (!mine.some((c) => c.to === who)) return "";
  return `<div class="alert-box" style="background:var(--brand-soft);color:var(--ink)">
    <b>🏦 協調專員的訊息</b>
    <ul class="clean">${mine.map((c) => `<li><b>${c.from === "銀行" ? "協調專員" : "你"}：</b>${esc(c.text)} <span class="small muted">${esc(c.time)}</span></li>`).join("")}</ul>
    <textarea id="cr-text" style="min-height:70px;margin-top:6px" placeholder="回覆協調專員，例：我有寄出前的影片，已上傳到雲端"></textarea>
    <button class="btn small" id="cr-btn" style="margin-top:6px">回覆</button>
  </div>`;
}

// ---------------- 路由 ----------------

async function route() {
  const [path, query] = location.hash.slice(1).split("?");
  const params = new URLSearchParams(query || "");
  const tab = path.startsWith("/list") || path.startsWith("/t/") || path.startsWith("/pay/") ? "list" : path.startsWith("/ops") ? "ops" : "home";
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  window.scrollTo(0, 0);
  const rep = path.match(/^\/t\/([^/]+)\/report$/);
  if (rep) return renderReport(rep[1], params.get("as") || "buyer");
  if (path.startsWith("/pay/")) return renderPay(path.slice(5));
  if (path.startsWith("/t/")) return renderTrade(path.slice(3), params.get("as") || "buyer");
  if (path === "/new") return renderNew();
  if (path === "/check") return renderCheck();
  if (path === "/list") return renderList();
  if (path === "/ops") return renderOps();
  if (path.startsWith("/ops/")) return renderOpsCase(path.slice(5));
  return renderHome();
}

window.addEventListener("hashchange", route);
api("/status").then((s) => {
  $("#ai-badge").textContent = s.ai ? "✦ AI 已連線" : "示範模式";
}).catch(() => {});
route();
