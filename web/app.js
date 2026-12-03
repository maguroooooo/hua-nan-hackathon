// 價金轉繼站 前端（不需要打包工具，直接由後端提供）
const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => Number(n || 0).toLocaleString("zh-TW");
const levelClass = (l) => ({ 高: "high", 中: "mid", 低: "low" }[l] || "mid");

// 首頁的輸入與結果，切換頁面後回來還在
const state = { role: "buyer", text: "", account: "", images: [], scan: null, scanMeta: null, deal: null, dealMeta: null, listingImages: [] };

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

function uploadField(id, label, multiple = true) {
  return `<label class="upload">📎 ${label}<input type="file" id="${id}" accept="image/*" ${multiple ? "multiple" : ""}></label><div id="${id}-thumbs"></div>`;
}

function bindUpload(id, onChange, max = 3) {
  const input = $("#" + id);
  if (!input) return;
  input.addEventListener("change", async () => {
    const imgs = await readImages(input.files, max);
    $("#" + id + "-thumbs").innerHTML = thumbs(imgs);
    onChange(imgs);
  });
}

// ---------------- 首頁：防詐檢查 ----------------

async function renderHome() {
  const samples = await api("/samples").catch(() => []);
  view.innerHTML = `
    <h1>匯款前，先讓 AI 看一下</h1>
    <p class="sub">把 FB、LINE 上的交易對話貼上來或上傳截圖，AI 會告訴你哪裡有問題，並幫你改用銀行保管付款。</p>
    <div class="card">
      <div class="seg" id="role">
        <button data-role="buyer" class="${state.role === "buyer" ? "on" : ""}">我是買家</button>
        <button data-role="seller" class="${state.role === "seller" ? "on" : ""}">我是賣家</button>
      </div>
      <label for="chat">交易對話</label>
      <textarea id="chat" placeholder="例：賣家：你先匯款我今天就寄出…">${esc(state.text)}</textarea>
      ${uploadField("shots", "上傳對話截圖（最多 3 張）")}
      <label for="acct">對方要你匯款的帳號（選填）</label>
      <input id="acct" inputmode="numeric" placeholder="例：822-0123456789012" value="${esc(state.account)}">
      <button class="btn primary block" id="scan-btn">✦ AI 檢查這段對話</button>
      ${samples.length ? `<p class="small muted" style="margin-top:12px">沒有對話？試試範例：</p>
      <div class="chips">${samples.map((s) => `<button class="chip" data-sample="${s.key}">${esc(s.title)}</button>`).join("")}</div>` : ""}
    </div>
    <div id="result"></div>`;
  $("#shots-thumbs").innerHTML = thumbs(state.images);

  $("#role").addEventListener("click", (e) => {
    const r = e.target.dataset.role;
    if (!r) return;
    state.role = r;
    $("#role").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.role === r));
  });
  $("#chat").addEventListener("input", (e) => (state.text = e.target.value));
  $("#acct").addEventListener("input", (e) => (state.account = e.target.value));
  bindUpload("shots", (imgs) => (state.images = imgs));
  view.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => {
    const s = samples.find((x) => x.key === b.dataset.sample);
    state.text = s.text; state.account = s.account; state.role = s.role; state.images = []; state.scan = null;
    renderHome();
  }));
  $("#scan-btn").addEventListener("click", (e) => busy(e.currentTarget, "AI 正在讀對話…", async () => {
    if (!state.text.trim() && !state.images.length) throw new Error("請貼上對話或上傳截圖");
    const r = await api("/scan", { text: state.text, images: state.images, account: state.account, role: state.role });
    state.scan = r.scan; state.scanMeta = r; state.deal = null;
    renderScanResult();
    $("#result").scrollIntoView({ behavior: "smooth" });
  }));
  if (state.scan) renderScanResult();
}

function renderScanResult() {
  const s = state.scan, m = state.scanMeta, lc = levelClass(s.risk_level);
  const acct = m.account_check;
  $("#result").innerHTML = `
    <div class="risk ${lc}">
      <div class="row"><span class="small">風險等級</span><span class="spacer"></span>${aiTag(m)}</div>
      <div class="level">${esc(s.risk_level)}風險</div>
      <div class="meter"><i style="width:${Math.max(4, s.risk_score)}%"></i></div>
      <p><b>${esc(s.summary)}</b></p>
      ${acct?.checked ? `<div class="alert-box ${acct.alert ? "bad" : "ok"}">🏦 銀行警示帳戶比對：${esc(acct.message)}</div>` : ""}
    </div>
    ${s.scam_patterns.length ? `<div class="card"><h2>符合的詐騙手法</h2><div class="chips">${s.scam_patterns.map((p) => `<span class="chip high">${esc(p)}</span>`).join("")}</div></div>` : ""}
    ${s.flagged.length ? `<div class="card"><h2>有問題的句子</h2>${s.flagged.map((f) => `<div class="quote"><b>「${esc(f.quote)}」</b><span>${esc(f.reason)}</span></div>`).join("")}</div>` : ""}
    ${s.link_warnings.length ? `<div class="card"><h2>⚠️ 連結檢查</h2><ul class="clean">${s.link_warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></div>` : ""}
    <div class="card">
      <h2>價格</h2><p>${esc(s.price_note)}</p>
      <h3>建議你這樣做</h3><ul class="clean">${s.advice.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
    </div>
    <div class="card" style="background:var(--brand-soft)">
      <h2>改用「匯款到銀行保管，收到貨才撥款」</h2>
      <p class="small">一樣用轉帳付款，但錢先放在華南銀行，${state.role === "buyer" ? "你收到貨確認沒問題才會撥給賣家。" : "買家付款後你就能確認錢已經進來，再出貨。"}</p>
      <button class="btn primary block" id="to-escrow">建立保管交易 →</button>
    </div>`;
  $("#to-escrow").addEventListener("click", (e) => busy(e.currentTarget, "AI 正在整理交易單…", async () => {
    const r = await api("/extract", { text: state.text, images: state.images });
    state.deal = r.deal; state.dealMeta = r;
    location.hash = "#/new";
  }));
}

// ---------------- 建立交易 ----------------

const POLICY = { 低: [3, 3, false], 中: [5, 5, false], 高: [5, 7, true] };

function renderNew() {
  if (!state.deal) { location.hash = "#/"; return; }
  const d = state.deal, risk = state.scan?.risk_level || "中";
  const [ship, confirm, idv] = POLICY[risk];
  view.innerHTML = `
    <h1>確認交易內容</h1>
    <p class="sub">AI 已經從對話整理出交易單，有錯可以直接改。</p>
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
      ${uploadField("listing", "上傳刊登照片（收貨時給 AI 比對，選填）")}
    </div>
    <div class="card">
      <div class="row"><h2 style="margin:0">這筆交易的保管規則</h2><span class="spacer"></span><span class="badge ${levelClass(risk)}">AI 判斷：${risk}風險</span></div>
      <ul class="clean">
        <li>賣家要在付款後 <b>${ship} 天</b>內出貨，沒出貨自動退款</li>
        <li>買家收到後有 <b>${confirm} 天</b>確認期，期限內沒提出問題自動撥款</li>
        ${idv ? "<li>風險較高：賣家要先完成<b>身分驗證</b>才能開始交易</li>" : ""}
        <li>收款帳戶會先比對銀行警示帳戶名單</li>
      </ul>
      <button class="btn primary block" id="create">建立保管交易</button>
    </div>`;
  bindUpload("listing", (imgs) => (state.listingImages = imgs), 2);
  $("#listing-thumbs").innerHTML = thumbs(state.listingImages);
  $("#create").addEventListener("click", (e) => busy(e.currentTarget, "建立中…", async () => {
    const deal = {
      item: $("#f-item").value.trim(), price: Number($("#f-price").value || 0), delivery: $("#f-delivery").value,
      seller_name: $("#f-seller").value.trim(), buyer_name: $("#f-buyer").value.trim(),
      condition: $("#f-cond").value.trim(), notes: $("#f-notes").value.trim(),
    };
    if (!deal.item || deal.price <= 0) throw new Error("請填寫品項和金額");
    const t = await api("/trades", { deal, scan: state.scan, listing_images: state.listingImages });
    location.hash = `#/t/${t.id}?as=${state.role}`;
  }));
}

// ---------------- 交易頁 ----------------

const STEPS = [
  ["pending_seller", "賣家同意"], ["awaiting_payment", "買家付款"], ["funded", "賣家出貨"],
  ["shipped", "確認收貨"], ["released", "撥款"],
];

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
    <div class="row" style="margin-bottom:8px">
      <span class="small muted">Demo：切換視角</span><span class="spacer"></span>
      <div class="seg" style="width:180px">
        <button class="${role === "buyer" ? "on" : ""}" data-as="buyer">買家</button>
        <button class="${role === "seller" ? "on" : ""}" data-as="seller">賣家</button>
      </div>
    </div>
    <div class="card">
      <div class="row"><span class="badge status">${esc(t.status_label)}</span><span class="spacer"></span><span class="small muted">交易編號 ${t.id}</span></div>
      <h1 style="margin-top:10px">${esc(t.item)}</h1>
      <div class="row"><span class="price">$${money(t.price)}</span><span class="spacer"></span><span class="badge ${levelClass(t.risk_level)}">${t.risk_level}風險</span></div>
      <p class="small muted">${esc(t.delivery)}${t.condition ? "｜" + esc(t.condition) : ""}</p>
      ${stepper(t.status)}
    </div>
    <div id="action"></div>
    <div class="card ai-card">
      <div class="row"><h2 style="margin:0">✦ 交易小幫手</h2></div>
      <div class="chips" style="margin:8px 0">${["錢現在在哪裡？", "對方一直沒出貨怎麼辦？", "什麼時候會撥款？"].map((q) => `<button class="chip" data-q="${q}">${q}</button>`).join("")}</div>
      <div class="row"><input id="ask-q" placeholder="問任何跟這筆交易有關的問題"><button class="btn" id="ask-btn">問</button></div>
      <div id="ask-a"></div>
    </div>
    <div class="card"><h2>交易紀錄</h2><ul class="timeline">${t.events.slice().reverse().map((e) =>
      `<li><span class="who">${esc(e.who)}</span>${esc(e.text)}<br><span class="time">${esc(e.time)}</span></li>`).join("")}</ul></div>`;

  view.querySelectorAll("[data-as]").forEach((b) => b.addEventListener("click", () => (location.hash = `#/t/${t.id}?as=${b.dataset.as}`)));
  const ask = async (q, btn) => busy(btn, "", async () => {
    const r = await api(`/trades/${t.id}/ask`, { role, question: q });
    $("#ask-a").innerHTML = `<div class="msg" style="margin-top:10px">${esc(r.answer)}</div><div style="margin-top:6px">${aiTag(r)}</div>`;
  });
  $("#ask-btn").addEventListener("click", (e) => { const q = $("#ask-q").value.trim(); if (q) ask(q, e.currentTarget); });
  view.querySelectorAll("[data-q]").forEach((b) => b.addEventListener("click", (e) => { $("#ask-q").value = b.dataset.q; ask(b.dataset.q, e.currentTarget); }));

  renderAction(t, role, link);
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

  if (S === "pending_seller" && isBuyer) {
    box.innerHTML = `<div class="card">
      <h2>等賣家同意用保管交易</h2>
      <p class="small">把交易連結傳給賣家。AI 可以幫你寫一段不會讓對方覺得被懷疑的邀請訊息。</p>
      <button class="btn block" id="invite">✦ AI 幫我寫邀請訊息</button>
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
      <h2>同意用價金保管交易</h2>
      <p class="small">買家付款後，錢會先放在華南銀行。你出貨、買家確認收貨後，錢會撥到你的帳戶。</p>
      <label>你的收款帳戶（銀行代號-帳號）</label>
      <input id="payout" inputmode="numeric" placeholder="例：008-123456789012">
      ${t.policy.id_verify ? `<label style="display:flex;gap:8px;align-items:center;color:var(--ink)"><input type="checkbox" id="idv" style="width:auto"> 我已完成身分驗證（Demo 模擬）</label>
      <p class="small" style="color:var(--high)">這筆交易 AI 判斷風險較高，需要先完成身分驗證。</p>` : ""}
      <button class="btn primary block" id="accept">同意並送出</button>
      <div id="accept-err"></div></div>`;
    $("#accept").addEventListener("click", (e) => busy(e.currentTarget, "比對警示帳戶中…", async () => {
      try {
        await api(`/trades/${t.id}/accept`, { payout_account: $("#payout").value, id_verified: !!$("#idv")?.checked });
        reload(t, role);
      } catch (err) {
        $("#accept-err").innerHTML = `<div class="alert-box bad">${esc(err.message)}</div>`;
      }
    }));
    return;
  }
  if (S === "awaiting_payment" && isBuyer) {
    box.innerHTML = `<div class="card">
      <h2>請轉帳到這筆交易的保管帳戶</h2>
      <p class="small">用任何銀行的 ATM 或網銀轉帳都可以，不用另外裝 App。這個帳號只用在這筆交易。</p>
      <div class="vacct" style="margin-top:10px">
        <small>華南銀行 價金保管帳戶（模擬）</small>
        <div class="num">${esc(t.virtual_account)}</div>
        <div class="row"><small>應付金額</small><span class="spacer"></span><b style="font-size:20px">$${money(t.price)}</b></div>
      </div>
      <p class="small muted" style="margin-top:10px">錢會一直放在銀行，直到你確認收貨；賣家 ${t.policy.ship_days} 天內沒出貨就自動退回。</p>
    </div>
    <div class="card demo"><h2>Demo 用</h2><button class="btn ghost small" id="pay">模擬：轉帳完成</button></div>`;
    $("#pay").addEventListener("click", (e) => busy(e.currentTarget, "", async () => { await api(`/trades/${t.id}/pay`, {}); reload(t, role); }));
    return;
  }
  if (S === "awaiting_payment") {
    box.innerHTML = `<div class="card"><h2>等買家付款</h2><p class="small">買家付款後你會看到「銀行保管中」，看到之後再出貨就好，不用看對方傳的轉帳截圖。</p></div>`;
    return;
  }
  if (S === "funded" && !isBuyer) {
    const meetup = t.delivery === "面交";
    box.innerHTML = `<div class="card">
      <div class="alert-box ok" style="margin-top:0">🏦 銀行已確認收到 $${money(t.price)}，款項保管中，可以安心${meetup ? "面交" : "出貨"}。</div>
      <h2 style="margin-top:14px">${meetup ? "面交完成後按下方按鈕" : `請在 ${esc(t.ship_deadline)} 前出貨`}</h2>
      ${meetup ? "" : `
        ${uploadField("receipt", "拍寄件單據，AI 自動讀出寄件編號", false)}
        <div id="receipt-out"></div>
        <label>物流業者</label><input id="carrier" placeholder="例：黑貓宅急便">
        <label>寄件編號</label><input id="tracking" placeholder="例：9071-2345-6789">`}
      <button class="btn primary block" id="ship">${meetup ? "已面交" : "送出出貨資料"}</button>
    </div>`;
    bindUpload("receipt", async (imgs) => {
      if (!imgs.length) return;
      $("#receipt-out").innerHTML = `<p class="small"><span class="loading"></span> AI 正在讀寄件單…</p>`;
      try {
        const r = await api(`/trades/${t.id}/read-receipt`, { receipt_image: imgs[0] });
        $("#carrier").value = r.receipt.carrier;
        $("#tracking").value = r.receipt.tracking_no;
        $("#receipt-out").innerHTML = `<div class="msg" style="margin-top:8px">${r.receipt.readable ? "已讀出寄件資料，請確認下方欄位。" : "看不出這是寄件單據，請重拍或手動填寫。"}${r.receipt.note ? "<br>" + esc(r.receipt.note) : ""}</div>
          ${r.receipt.suspicious ? `<div class="alert-box warn">這張單據有些地方需要確認。送出後會由銀行人員再確認，撥款可能會比較慢。</div>` : ""}
          <div style="margin-top:4px">${aiTag(r)}</div>`;
      } catch (err) { $("#receipt-out").innerHTML = `<p class="small" style="color:var(--high)">${esc(err.message)}</p>`; }
    }, 1);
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
        收到商品前先不要確認收貨。期限到了也<b>不會自動撥款</b>，會交給銀行人員確認。</div>`
      : `<p class="small">請在 <b>${esc(t.confirm_deadline)}</b> 前確認，期限內沒提出問題會自動撥款給賣家。</p>`}
      <h3>✦ 讓 AI 比對收到的商品</h3>
      <p class="small muted">拍下收到的商品，AI 會跟刊登時的描述${t.listing_images.length ? "和照片" : ""}比對。</p>
      ${uploadField("recv", "上傳收貨照片", true)}
      <input id="recv-note" placeholder="想補充的狀況（選填），例：盒子有壓痕" style="margin-top:8px">
      <button class="btn block" id="recv-check">✦ AI 比對</button>
      <div id="recv-out"></div>
      <div class="row" style="margin-top:12px">
        <button class="btn danger" style="flex:1" id="dispute-open">提出問題</button>
        <button class="btn primary" style="flex:1" id="confirm">確認收貨，撥款</button>
      </div>
      <div id="dispute-form"></div>
    </div>${demo("模擬：確認期限到了")}`;
    let recvImgs = [];
    bindUpload("recv", (imgs) => (recvImgs = imgs), 2);
    $("#recv-check").addEventListener("click", (e) => busy(e.currentTarget, "AI 比對中…", async () => {
      const r = await api(`/trades/${t.id}/check-received`, { images: recvImgs, note: $("#recv-note").value });
      const c = r.check, cls = { 符合: "low", 部分不符: "mid", 明顯不符: "high" }[c.verdict] || "mid";
      $("#recv-out").innerHTML = `<div class="risk ${cls}"><div class="row"><b>比對結果：${esc(c.verdict)}</b><span class="spacer"></span>${aiTag(r)}</div>
        <ul class="clean">${c.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul><p class="small">${esc(c.suggestion)}</p></div>`;
    }));
    $("#confirm").addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
      await api(`/trades/${t.id}/confirm`, {}); reload(t, role);
    }));
    bindDispute(t, role);
    bindDemo();
    return;
  }
  if (S === "shipped") {
    box.innerHTML = `<div class="card"><h2>已出貨，等買家確認</h2>
      ${t.shipping?.suspicious
        ? `<p class="small">寄件資料需要銀行人員確認。買家確認收貨後就會撥款；如果買家到 <b>${esc(t.confirm_deadline)}</b> 都沒確認，會由銀行人員確認後再處理。</p>`
        : `<p class="small">買家確認收貨、或 <b>${esc(t.confirm_deadline)}</b> 前沒提出問題，錢會自動撥到你的帳戶。</p>`}</div>`;
    return;
  }
  if (S === "disputed") {
    const d = t.dispute;
    box.innerHTML = `<div class="card">
      <h2>爭議處理中</h2>
      <p class="small">錢繼續由銀行保管，雙方都拿不到，直到銀行人員看完雙方說法後處理。</p>
      <div class="msg"><b>${esc(d.by || "買家")}：</b>${esc(d.reason)}。${esc(d.buyer_text)}${d.seller_text ? `\n<b>賣家：</b>${esc(d.seller_text)}` : ""}</div>
      ${!isBuyer && !d.seller_text ? `<label>你的說明</label><textarea id="reply" style="min-height:80px" placeholder="例：寄出前有拍照，商品是完整的"></textarea>
        <button class="btn primary block" id="reply-btn">送出說明</button>` : ""}
    </div>`;
    $("#reply-btn")?.addEventListener("click", (e) => busy(e.currentTarget, "送出並更新 AI 整理…", async () => {
      const text = $("#reply").value.trim();
      if (!text) throw new Error("請填寫說明");
      await api(`/trades/${t.id}/seller-reply`, { text }); reload(t, role);
    }));
    return;
  }
  if (S === "released") {
    box.innerHTML = `<div class="card center"><div style="font-size:40px">✅</div><h2>交易完成</h2><p class="small">$${money(t.price)} 已撥到賣家帳戶。</p></div>`;
    return;
  }
  if (S === "refunded") {
    box.innerHTML = `<div class="card center"><div style="font-size:40px">↩️</div><h2>已退款給買家</h2><p class="small">$${money(t.price)} 已退回買家。</p></div>`;
  }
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
      ${uploadField("d-img", "附上照片（選填）")}
      <button class="btn danger block" id="d-send">送出，暫停撥款</button>`;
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
}

// ---------------- 銀行後台 ----------------

async function renderOps(openId) {
  const list = await api("/trades");
  const holding = list.filter((t) => ["funded", "shipped", "disputed"].includes(t.status)).reduce((s, t) => s + t.price, 0);
  const disputes = list.filter((t) => t.status === "disputed");
  view.innerHTML = `
    <h1>銀行後台</h1>
    <p class="sub">華南銀行人員看到的畫面：保管中的款項、高風險交易，以及 AI 整理好的爭議案件。</p>
    <div class="stats">
      <div class="stat"><b>$${money(holding)}</b><span>保管中金額</span></div>
      <div class="stat"><b>${list.length}</b><span>交易數</span></div>
      <div class="stat"><b style="color:var(--high)">${disputes.length}</b><span>待處理爭議</span></div>
    </div>
    ${disputes.map((t) => disputeCard(t)).join("")}
    <div class="card"><h2>所有交易</h2>${list.length ? list.map((t) => `
      <a class="list-item" href="#/t/${t.id}?as=buyer">
        <div style="flex:1"><b>${esc(t.item)}</b><div class="small muted">$${money(t.price)}｜${t.id}</div></div>
        <span class="badge ${levelClass(t.risk_level)}">${t.risk_level}</span>${t.shipping?.suspicious && t.status === "shipped" ? `<span class="badge mid">單據疑點</span>` : ""}<span class="badge status">${esc(t.status_label)}</span></a>`).join("") : `<p class="muted">還沒有交易</p>`}</div>`;
  view.querySelectorAll("[data-resolve]").forEach((b) => b.addEventListener("click", (e) => busy(e.currentTarget, "", async () => {
    const [id, outcome] = b.dataset.resolve.split(":");
    const note = $(`#note-${id}`).value;
    await api(`/trades/${id}/resolve`, { outcome, note });
    toast(outcome === "release" ? "已撥款給賣家" : "已退款給買家");
    renderOps();
  })));
}

function disputeCard(t) {
  const d = t.dispute, s = d.ai_summary;
  return `<div class="card ai-card">
    <div class="row"><span class="badge high">${d.by === "系統" ? "寄件單疑點" : "爭議"}</span><b>${esc(t.item)}</b><span class="spacer"></span><b>$${money(t.price)}</b></div>
    ${shipFlags(t) ? `<div class="alert-box warn"><b>寄件單據疑點</b>${shipFlags(t)}</div>` : ""}
    ${s ? `
      <div class="row" style="margin-top:10px"><h2 style="margin:0">✦ AI 爭議整理</h2><span class="spacer"></span>${aiTag(s)}</div>
      <h3>事件經過</h3><ul class="clean">${s.timeline.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <h3>買家說法</h3><p>${esc(s.buyer_claim)}</p>
      <h3>賣家說法</h3><p>${esc(s.seller_claim)}</p>
      <h3>已有證據</h3><ul class="clean">${s.evidence.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>無</li>"}</ul>
      <h3>還缺的證據</h3><ul class="clean">${s.missing_evidence.map((x) => `<li>${esc(x)}</li>`).join("") || "<li>無</li>"}</ul>
      <div class="alert-box" style="background:var(--ai-soft);color:var(--ai)"><b>AI 建議：${esc(s.suggested_outcome)}</b><br>${esc(s.rationale)}</div>` : ""}
    <label>處理備註</label><input id="note-${t.id}" placeholder="例：賣家提供寄出前照片，判定撥款">
    <div class="row" style="margin-top:10px">
      <button class="btn" style="flex:1" data-resolve="${t.id}:refund">退款給買家</button>
      <button class="btn primary" style="flex:1" data-resolve="${t.id}:release">撥款給賣家</button>
    </div>
    <p class="small muted" style="margin-top:6px">AI 只負責整理，最後由人員決定。</p>
  </div>`;
}

// ---------------- 路由 ----------------

async function route() {
  const [path, query] = location.hash.slice(1).split("?");
  const params = new URLSearchParams(query || "");
  const tab = path.startsWith("/list") || path.startsWith("/t/") ? "list" : path.startsWith("/ops") ? "ops" : "home";
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  window.scrollTo(0, 0);
  if (path.startsWith("/t/")) return renderTrade(path.slice(3), params.get("as") || "buyer");
  if (path === "/new") return renderNew();
  if (path === "/list") return renderList();
  if (path === "/ops") return renderOps();
  return renderHome();
}

window.addEventListener("hashchange", route);
api("/status").then((s) => {
  $("#ai-badge").textContent = s.ai ? "✦ AI 已連線" : "示範模式";
}).catch(() => {});
route();
