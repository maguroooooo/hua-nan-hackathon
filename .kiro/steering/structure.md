# 專案結構

```
server/main.py     API 路由與網頁（/api/...，/ 提供 web/）
server/ai.py       所有 AI 功能，共用 _call()（限速）與 _run()（失敗退回示範結果）
server/schemas.py  AI 回傳格式（Pydantic）
server/mockai.py   沒有 AI 時的規則版結果，函式名稱跟 ai.py 一一對應
server/store.py    交易狀態流程、保管規則 POLICY、警示帳戶比對
web/index.html, web/app.js, web/style.css   前端（hash 路由）
data/samples.json         範例對話（模擬）
data/alert_accounts.json  警示帳戶名單（模擬）
```

## AI 功能與對應函式
scan_chat（防詐檢查）、extract_deal（整理交易單）、draft_invite（邀請訊息）、read_receipt（讀寄件單）、check_received（收貨比對）、summarize_dispute（爭議整理）、ask_assistant（交易小幫手）。

## 交易狀態（store.py）
pending_seller 待賣家同意 → awaiting_payment 待買家付款 → funded 銀行保管中 → shipped 已出貨 → released 已撥款給賣家
有爭議：funded / shipped → disputed 爭議處理中 → released 或 refunded 已退款給買家。
狀態轉換只能透過 store.py 的函式（seller_accept、pay、ship、confirm、open_dispute、seller_reply、resolve、simulate_deadline），不合法的轉換丟 FlowError。

## 保管規則（依防詐風險）
低：3 天內出貨、3 天確認；中：5 天 / 5 天；高：5 天 / 7 天，且賣家要先做身分驗證。

## 前端路由
`#/` 防詐檢查、`#/new` 建立保管交易、`#/t/<交易編號>?as=buyer|seller` 交易頁（可切換買家／賣家視角）、`#/list` 交易列表、`#/ops` 銀行後台。

## 命名
API 路徑用小寫加連字號（`/api/trades/{tid}/check-received`）；Python 用 snake_case；畫面文字用繁體中文。
