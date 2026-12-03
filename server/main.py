"""價金轉繼站：網頁與 API。啟動方式見 README。"""
import json
import logging
import os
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
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_env()
logging.basicConfig(level=logging.INFO)

from . import ai, store  # noqa: E402  要先讀 .env 再載入

app = FastAPI(title="價金轉繼站")


class ScanIn(BaseModel):
    text: str = ""
    images: list[str] = []
    account: str = ""
    role: str = "buyer"


class ExtractIn(BaseModel):
    text: str = ""
    images: list[str] = []


class CreateIn(BaseModel):
    deal: dict
    scan: dict | None = None
    listing_images: list[str] = []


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


class AskIn(BaseModel):
    role: str = "buyer"
    question: str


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
    result, meta = ai.scan_chat(body.text, body.images, context, bool(account_check.get("alert")))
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
    return store.create(body.deal, body.scan, body.listing_images)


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
    return _flow(tid, lambda t: store.resolve(t, body.outcome, body.note))


@app.post("/api/trades/{tid}/simulate-deadline")
def simulate_deadline(tid: str):
    t = _flow(tid, store.simulate_deadline)
    if t["status"] == "disputed":  # 寄件單有疑點，轉人工：請 AI 先整理給銀行人員
        return _summarize(tid)
    return t


@app.post("/api/trades/{tid}/ask")
def ask(tid: str, body: AskIn):
    result, meta = ai.ask_assistant(_trade(tid), body.role, body.question)
    return {**result, **meta}


WEB = ROOT / "web"
app.mount("/static", StaticFiles(directory=WEB), name="static")


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")
