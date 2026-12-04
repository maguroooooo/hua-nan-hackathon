"""價金轉繼站：網頁與 API。啟動方式見 README。"""
import json
import logging
import os
import re
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parent.parent


def _load_env() -> None:
    """讀取 .env（只放在自己電腦，不會上傳 GitHub）。"""
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text("utf-8").splitlines():
        line = line.strip()
        if line.startswith("export "):  # 可以直接貼 Workshop Studio 給的 export 那幾行
            line = line[len("export "):].strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            # 同一個名字出現兩次時，以後面的為準（貼新的金鑰在檔案最後就會蓋掉舊的）
            os.environ[k.strip()] = v.strip().strip('"').strip("'")


_load_env()
logging.basicConfig(level=logging.INFO)

from . import ai, store  # noqa: E402  要先讀 .env 再載入

app = FastAPI(title="價金轉繼站")


class ScanIn(BaseModel):
    text: str = ""
    images: list[str] = []
    account: str = ""
    role: str = "buyer"
    deal: dict | None = None  # 使用者在第一步填的基本資料：item、price、delivery、condition


class ExtractIn(BaseModel):
    text: str = ""
    images: list[str] = []


class CreateIn(BaseModel):
    deal: dict
    scan: dict | None = None
    listing_images: list[str] = []
    chat_text: str = ""  # 建立交易時的原始對話與截圖，存成證據
    chat_images: list[str] = []


class AcceptIn(BaseModel):
    payout_account: str
    id_verified: bool = False


class ShipIn(BaseModel):
    tracking_no: str = ""
    carrier: str = ""
    receipt_image: str = ""


class ReceivedIn(BaseModel):
    images: list[str] = []
    note: str = ""


class DisputeIn(BaseModel):
    reason: str
    text: str = ""
    images: list[str] = []


class TextIn(BaseModel):
    text: str


class ResolveIn(BaseModel):
    outcome: str  # release | refund
    note: str = ""
    reasons: list[str] = []


class ContactIn(BaseModel):
    to: str = "buyer"  # 銀行人員聯絡的對象：buyer | seller
    text: str


class ContactReplyIn(BaseModel):
    role: str = "buyer"
    text: str


class AskIn(BaseModel):
    role: str = "buyer"
    question: str


class ConcernIn(BaseModel):
    role: str = "buyer"
    text: str = ""
    images: list[str] = []


class CaseIn(BaseModel):
    paid: bool = False
    risk_level: str = ""
    content_type: str = ""
    summary: str = ""
    scam_patterns: list[str] = []
    text: str = ""


class RoleIn(BaseModel):
    role: str = "buyer"


def _trade(tid: str) -> dict:
    t = store.get(tid)
    if not t:
        raise HTTPException(404, "找不到這筆交易")
    return t


def _flow(tid: str, fn) -> dict:
    try:
        return store.update(tid, fn)
    except store.FlowError as e:
        raise HTTPException(400, str(e)) from e


@app.get("/api/status")
def status():
    return ai.status()


@app.get("/api/samples")
def samples():
    return json.loads((ROOT / "data" / "samples.json").read_text("utf-8"))


@app.post("/api/scan")
def scan(body: ScanIn):
    who = "賣家" if body.role == "seller" else "買家"
    context = f"使用者在這筆交易中是{who}。對話中的「我」就是使用者。"
    account_check = store.check_account(body.account)
    if account_check.get("checked"):
        context += f"\n對方要求匯款的帳戶：{body.account}（銀行比對結果：{account_check['message']}）"
    d = body.deal or {}
    if any(d.get(k) for k in ("item", "price", "delivery", "condition")):
        context += (f"\n使用者填的交易資料：品項 {d.get('item') or '未填'}、金額 {d.get('price') or '未填'} 元、"
                    f"交貨方式 {d.get('delivery') or '未填'}、商品狀況 {d.get('condition') or '未填'}。"
                    "請和截圖、對話比對，把對不上的地方列在 info_mismatch。")
    result, meta = ai.scan_chat(body.text, body.images, context, bool(account_check.get("alert")), d)
    if account_check.get("alert"):
        # 警示帳戶是銀行端的確定資料，直接拉到最高風險
        result["risk_level"] = "高"
        result["risk_score"] = max(result["risk_score"], 95)
        result["recommend_escrow"] = True
    return {"scan": result, "account_check": account_check, **meta}


@app.post("/api/extract")
def extract(body: ExtractIn):
    result, meta = ai.extract_deal(body.text, body.images)
    return {"deal": result, **meta}


@app.post("/api/trades")
def create_trade(body: CreateIn):
    return store.create(body.deal, body.scan, body.listing_images, body.chat_text, body.chat_images)


@app.get("/api/trades")
def list_trades():
    return store.all_trades()


@app.get("/api/trades/{tid}")
def get_trade(tid: str):
    return _trade(tid)


@app.post("/api/trades/{tid}/invite")
def invite(tid: str, body: RoleIn):
    result, meta = ai.draft_invite(_trade(tid), body.role)
    return {**result, **meta}


@app.post("/api/trades/{tid}/accept")
def accept(tid: str, body: AcceptIn):
    return _flow(tid, lambda t: store.seller_accept(t, body.payout_account, body.id_verified))


@app.post("/api/trades/{tid}/pay")
def pay(tid: str):
    return _flow(tid, store.pay)


@app.post("/api/trades/{tid}/read-receipt")
def read_receipt(tid: str, body: ShipIn):
    if not body.receipt_image:
        raise HTTPException(400, "請上傳寄件單據照片")
    if _trade(tid)["status"] != "funded":
        raise HTTPException(400, "現在不是出貨階段")
    result, meta = ai.read_receipt(body.receipt_image, _trade(tid))
    _flow(tid, lambda t: store.record_receipt(t, {**result, "ai_used": meta["ai_used"]}))
    # 可疑細節只給買家和銀行看，不回給賣家，避免騙子一直換單據試到過關
    seller_view = {k: v for k, v in result.items() if k != "red_flags"}
    return {"receipt": seller_view, **meta}


@app.post("/api/trades/{tid}/ship")
def ship(tid: str, body: ShipIn):
    t = _trade(tid)
    if t["delivery"] != "面交" and not body.tracking_no.strip():
        raise HTTPException(400, "請填寫寄件編號，或上傳寄件單據讓 AI 讀取")
    return _flow(tid, lambda t: store.ship(t, body.tracking_no.strip(), body.carrier.strip()))


@app.post("/api/trades/{tid}/check-received")
def check_received(tid: str, body: ReceivedIn):
    t = _trade(tid)
    result, meta = ai.check_received(t, body.images, body.note)

    def save(t):
        t["received_check"] = result
        store._event(t, "AI", f"收貨比對結果：{result['verdict']}")
    _flow(tid, save)
    return {"check": result, **meta}


@app.post("/api/trades/{tid}/confirm")
def confirm(tid: str):
    return _flow(tid, store.confirm)


@app.post("/api/trades/{tid}/dispute")
def dispute(tid: str, body: DisputeIn):
    _flow(tid, lambda t: store.open_dispute(t, body.reason, body.text, body.images))
    return _summarize(tid)


class ProposeIn(BaseModel):
    kind: str  # full_refund | partial | return
    amount: int = 0
    text: str = ""


class RespondIn(BaseModel):
    accept: bool


@app.post("/api/trades/{tid}/propose")
def propose(tid: str, body: ProposeIn):
    """協商階段：賣家提出處理方式（全額退款、部分退款、退貨後退款）。"""
    return _flow(tid, lambda t: store.propose(t, body.kind, body.amount, body.text.strip()))


@app.post("/api/trades/{tid}/respond")
def respond(tid: str, body: RespondIn):
    """協商階段：買家接受或拒絕賣家的提議。"""
    return _flow(tid, lambda t: store.respond(t, body.accept))


@app.post("/api/trades/{tid}/return-received")
def return_received(tid: str):
    return _flow(tid, store.return_received)


@app.post("/api/trades/{tid}/withdraw")
def withdraw(tid: str):
    return _flow(tid, store.withdraw)


@app.post("/api/trades/{tid}/escalate")
def escalate(tid: str, body: RoleIn):
    """任何一方請協調專員介入；AI 先把爭議整理好給專員。"""
    _flow(tid, lambda t: store.escalate(t, "賣家" if body.role == "seller" else "買家"))
    return _summarize(tid)


@app.post("/api/trades/{tid}/seller-reply")
def seller_reply(tid: str, body: TextIn):
    _flow(tid, lambda t: store.seller_reply(t, body.text))
    return _summarize(tid)


def _summarize(tid: str) -> dict:
    result, meta = ai.summarize_dispute(_trade(tid))

    def save(t):
        t["dispute"]["ai_summary"] = {**result, **meta}
    return _flow(tid, save)


@app.post("/api/trades/{tid}/resolve")
def resolve(tid: str, body: ResolveIn):
    return _flow(tid, lambda t: store.resolve(t, body.outcome, body.note, body.reasons))


@app.post("/api/trades/{tid}/contact")
def contact(tid: str, body: ContactIn):
    """銀行人員聯絡買家或賣家（Demo：訊息出現在對方的交易頁）。"""
    return _flow(tid, lambda t: store.contact(t, body.to, body.text))


@app.post("/api/trades/{tid}/contact-reply")
def contact_reply(tid: str, body: ContactReplyIn):
    _flow(tid, lambda t: store.contact_reply(t, body.role, body.text))
    return _summarize(tid)


@app.post("/api/trades/{tid}/pickup")
def pickup(tid: str, body: RoleIn | None = None):
    """開始算收貨確認期：買家自己按「我已取貨」（role=buyer），或 Demo 模擬物流回傳已取貨。"""
    by = "買家" if body and body.role == "buyer" else "物流"
    return _flow(tid, lambda t: store.pickup(t, by))


@app.post("/api/trades/{tid}/simulate-deadline")
def simulate_deadline(tid: str):
    t = _flow(tid, store.simulate_deadline)
    if t["status"] == "disputed" and store.stage(t) == "mediate":  # 寄件單有疑點，轉人工：請 AI 先整理給銀行人員
        return _summarize(tid)
    return t


@app.post("/api/trades/{tid}/concern")
def concern(tid: str, body: ConcernIn):
    """交易進行中，任何一方覺得怪怪的訊息、連結、截圖都可以傳上來。"""
    if not body.text.strip() and not body.images:
        raise HTTPException(400, "請貼上內容或上傳截圖")
    return _check_concern(tid, body)


# 判斷聊天框裡的文字是「問問題」還是「貼上可疑內容要檢查」
_LINK = re.compile(r"https?://|www\.|\.(com|tw|top|xyz|cc|vip|shop|icu|link)\b", re.I)
_SUSPECT = re.compile(r"匯|轉帳|帳號|帳戶|驗證|認證|客服|保證金|解凍|手續費|LINE|line|簡訊|通知|點擊|連結|密碼|OTP|ATM|網銀")
_QUESTION = re.compile(r"[?？]$|嗎|怎麼|什麼|多久|為什麼|為何|哪裡|可以.*嗎|會不會")


def _wants_check(text: str, images: list[str]) -> bool:
    if images:
        return True
    t = text.strip()
    if _LINK.search(t) or store.accounts_in(t):
        return True
    return bool(_SUSPECT.search(t)) and (len(t) > 40 or not _QUESTION.search(t))


class ChatIn(BaseModel):
    role: str = "buyer"
    text: str = ""
    images: list[str] = []


@app.post("/api/trades/{tid}/chat")
def chat(tid: str, body: ChatIn):
    """交易小幫手：傳圖片或貼上可疑內容就檢查，其他當成問題回答。"""
    if not body.text.strip() and not body.images:
        raise HTTPException(400, "請輸入問題，或附上截圖")
    if _wants_check(body.text, body.images):
        return {"kind": "check", **_check_concern(tid, ConcernIn(role=body.role, text=body.text, images=body.images))}
    result, meta = ai.ask_assistant(_trade(tid), body.role, body.text)
    return {"kind": "answer", **result, **meta}


def _check_concern(tid: str, body: ConcernIn) -> dict:
    t = _trade(tid)
    who = "賣家" if body.role == "seller" else "買家"
    context = (
        f"使用者是這筆價金保管交易的{who}，覺得收到的東西怪怪的，傳上來請你檢查。\n"
        f"交易資料：{t['item']}，{t['price']} 元，目前狀態「{t['status_label']}」。\n"
        + (f"這筆交易唯一的保管帳號是 {t['virtual_account']}（華南銀行）。" if t.get("virtual_account")
           else "這筆交易還沒開立保管帳號（賣家同意交易單後銀行才會開立，只顯示在交易頁面）。")
        + "任何要求匯到其他帳號、另外付費、"
        f"或在交易頁面以外確認收貨、撥款的訊息都可疑。"
    )
    # 銀行端比對（不是 AI）：內容裡的帳號是不是這筆交易的保管帳號、在不在警示名單上
    bank_checks, fake_escrow, alert = [], False, False
    for acct in store.accounts_in(body.text):
        if store.is_escrow_account(t, acct):
            bank_checks.append({"bad": False, "message": f"{acct} 是這筆交易的保管帳號"})
            continue
        chk = store.check_account(acct)
        alert = alert or bool(chk.get("alert"))
        fake_escrow = True
        bank_checks.append({"bad": True, "message": f"{acct} 不是這筆交易的保管帳號" +
                            ("，而且在警示帳戶名單上" if chk.get("alert") else "") + "，請不要匯款"})
    if bank_checks:
        context += "\n銀行比對：" + "；".join(c["message"] for c in bank_checks)
    result, meta = ai.scan_chat(body.text, body.images, context, alert)
    if fake_escrow:
        result["risk_level"] = "高"
        result["risk_score"] = max(result["risk_score"], 90)
        if "要求匯到非保管帳號" not in result["scam_patterns"]:
            result["scam_patterns"].insert(0, "要求匯到非保管帳號")
    record = {"risk_level": result["risk_level"], "summary": result["summary"], "content_type": result["content_type"],
              "scam_patterns": result["scam_patterns"], "bank_checks": [c["message"] for c in bank_checks],
              "text": body.text[:300], "images": len(body.images), "ai_used": meta["ai_used"]}
    trade = _flow(tid, lambda x: store.add_concern(x, body.role, record))
    return {"scan": result, "bank_checks": bank_checks, "trade": trade, **meta}


@app.post("/api/cases")
def create_case(body: CaseIn):
    """把 AI 檢查結果交給華南銀行防詐專員（模擬）。不收電話、身分證等個資，專員在 App 內回覆。"""
    rec = body.model_dump()
    rec["text"] = rec["text"][:300]
    return store.add_case(rec)


@app.get("/api/cases")
def list_cases():
    return store.all_cases()


@app.post("/api/cases/{cid}/reply")
def reply_case(cid: str, body: TextIn):
    try:
        return store.reply_case(cid, body.text)
    except store.FlowError as e:
        raise HTTPException(404, str(e)) from e


@app.post("/api/trades/{tid}/ask")
def ask(tid: str, body: AskIn):
    result, meta = ai.ask_assistant(_trade(tid), body.role, body.question)
    return {**result, **meta}


WEB = ROOT / "web"
app.mount("/static", StaticFiles(directory=WEB), name="static")
# Demo 用的示範圖片（全部虛構），讓 Demo 按鈕可以直接帶入
app.mount("/demo-images", StaticFiles(directory=ROOT / "docs" / "demo-images"), name="demo-images")


@app.get("/")
def index():
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-cache"})  # 改版後瀏覽器才會拿到新的 CSS/JS 連結
