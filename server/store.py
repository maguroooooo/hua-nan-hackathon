"""交易資料與狀態流程（保管帳戶、撥款、退款都是模擬的）。

狀態：
  pending_seller 待賣家同意 → awaiting_payment 待付款 → funded 保管中 → shipped 已出貨
  → released 已撥款給賣家
  任何保管中／已出貨的交易可以進 disputed 爭議處理中，由銀行人員決定 released 或 refunded。
  funded 超過出貨期限沒出貨 → refunded 已退款給買家。
"""
import hashlib
import json
import random
import re
import secrets
import threading
from datetime import datetime, timedelta
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
TRADES_FILE = DATA / "trades.json"
CASES_FILE = DATA / "cases.json"

STATUS_LABEL = {
    "pending_seller": "待賣家同意",
    "awaiting_payment": "待買家付款",
    "funded": "銀行保管中",
    "shipped": "已出貨，待買家確認",
    "released": "已撥款給賣家",
    "disputed": "爭議處理中",
    "refunded": "已退款給買家",
}

# 依 AI 判斷的風險等級決定保管規則：越危險，確認期越長，必要時要求身分驗證。
POLICY = {
    "低": {"ship_days": 3, "confirm_days": 3, "id_verify": False},
    "中": {"ship_days": 5, "confirm_days": 5, "id_verify": False},
    "高": {"ship_days": 5, "confirm_days": 7, "id_verify": True},
}

_lock = threading.Lock()
_trades: dict[str, dict] = {}


def _now() -> str:
    return datetime.now().strftime("%m/%d %H:%M")


def _load() -> None:
    if TRADES_FILE.exists():
        try:
            _trades.update(json.loads(TRADES_FILE.read_text("utf-8")))
        except (json.JSONDecodeError, OSError):
            pass


def _save() -> None:
    TRADES_FILE.write_text(json.dumps(_trades, ensure_ascii=False, indent=1), "utf-8")


_load()

# 防詐諮詢案件：網購有疑慮、或已經被騙的人，把 AI 檢查結果交給華南銀行防詐專員（模擬）
_cases: list[dict] = json.loads(CASES_FILE.read_text("utf-8")) if CASES_FILE.exists() else []


def _save_cases() -> None:
    CASES_FILE.write_text(json.dumps(_cases, ensure_ascii=False, indent=1), "utf-8")


def add_case(rec: dict) -> dict:
    c = {"id": "C" + secrets.token_hex(2).upper(), "time": _now(), "status": "待聯繫", "reply": "", **rec}
    with _lock:
        _cases.insert(0, c)
        _save_cases()
    return c


def all_cases() -> list[dict]:
    return _cases


def reply_case(cid: str, note: str) -> dict:
    with _lock:
        c = next((x for x in _cases if x["id"] == cid.upper()), None)
        if not c:
            raise FlowError("找不到這個案件")
        c["status"] = "已回覆"
        c["reply"] = note
        _save_cases()
        return c

_alert = json.loads((DATA / "alert_accounts.json").read_text("utf-8"))
ALERT_ACCOUNTS = {re.sub(r"\D", "", a["account"]): a for a in _alert["accounts"]}


def check_account(account: str) -> dict:
    """比對（模擬的）警示帳戶名單。實際上線時由銀行端查詢。"""
    digits = re.sub(r"\D", "", account or "")
    if not digits:
        return {"checked": False}
    hit = ALERT_ACCOUNTS.get(digits) or next(
        (v for k, v in ALERT_ACCOUNTS.items() if len(digits) >= 10 and (k.endswith(digits) or digits.endswith(k))), None)
    if hit:
        return {"checked": True, "alert": True, "account": account,
                "message": f"這個帳戶在警示帳戶名單上（{hit['reason']}），請不要匯款。"}
    return {"checked": True, "alert": False, "account": account,
            "message": "這個帳戶不在警示名單上。但不在名單上不代表安全，仍建議用價金保管。"}


def _virtual_account() -> str:
    # 華南銀行代號 008；帳號是隨機產生的模擬虛擬帳號
    n = "".join(random.choice("0123456789") for _ in range(14))
    return f"(008) {n[:4]} {n[4:8]} {n[8:12]} {n[12:]}"


def _event(t: dict, who: str, text: str) -> None:
    t["events"].append({"time": _now(), "who": who, "text": text})


def _out(t: dict) -> dict:
    t["status_label"] = STATUS_LABEL[t["status"]]
    st = t.get("settlement") or {}
    if st.get("refund") and st.get("release"):
        t["status_label"] = "部分退款，已結案"
    elif t["status"] == "disputed":
        t["status_label"] = {"negotiate": "雙方協商中", "returning": "退貨中"}.get(stage(t), "協調專員處理中")
    return t


def stage(t: dict) -> str:
    """爭議的階段：negotiate 雙方協商 → returning 退貨中 → mediate 協調專員處理。舊資料沒有階段就當成協調中。"""
    return (t.get("dispute") or {}).get("stage") or "mediate"


def _evidence(text: str, images: list[str]) -> dict | None:
    """建立交易時的原始對話與截圖，存下來當證據（不是交易依據）。指紋用來證明之後沒有被改過。"""
    text, images = (text or "")[:5000], [x for x in images if x.startswith("data:image/")][:8]
    if not text.strip() and not images:
        return None
    h = hashlib.sha256(text.encode("utf-8"))
    for x in images:
        h.update(x.encode("ascii", "ignore"))
    return {"text": text, "images": images, "time": _now(), "fingerprint": h.hexdigest()[:16].upper()}


def create(deal: dict, scan: dict | None, listing_images: list[str],
           chat_text: str = "", chat_images: list[str] | None = None) -> dict:
    risk = (scan or {}).get("risk_level") or "中"
    policy = POLICY[risk]
    tid = secrets.token_hex(3).upper()
    t = {
        "id": tid,
        "created_at": _now(),
        "item": deal.get("item") or "未命名商品",
        "price": int(deal.get("price") or 0),
        "delivery": deal.get("delivery") or "未提到",
        "seller_name": deal.get("seller_name") or "",
        "buyer_name": deal.get("buyer_name") or "",
        "condition": deal.get("condition") or "",
        "notes": deal.get("notes") or "",
        "risk_level": risk,
        "risk_score": (scan or {}).get("risk_score"),
        "risk_summary": (scan or {}).get("summary") or "",
        "policy": policy,
        "virtual_account": None,  # 賣家同意交易單後，銀行才開立
        "evidence": _evidence(chat_text, chat_images or []),
        "status": "pending_seller",
        "listing_images": listing_images[:2],
        "payout_check": None,
        "shipping": None,
        "received_check": None,
        "dispute": None,
        "events": [],
    }
    _event(t, "買家", f"建立保管交易：{t['item']}，{t['price']:,} 元")
    if t["evidence"]:
        _event(t, "系統", f"已存下建立交易時的原始對話當證據（指紋 {t['evidence']['fingerprint']}）")
    _event(t, "系統", f"AI 風險等級「{risk}」→ 出貨期限 {policy['ship_days']} 天、"
                    f"收貨確認期 {policy['confirm_days']} 天" + ("、賣家需完成身分驗證" if policy["id_verify"] else ""))
    with _lock:
        _trades[tid] = t
        _save()
    return _out(t)


def get(tid: str) -> dict | None:
    t = _trades.get(tid.upper())
    if t:
        _auto_pickup(t)
    return _out(t) if t else None


def all_trades() -> list[dict]:
    return [_out(t) for t in sorted(_trades.values(), key=lambda x: x["created_at"], reverse=True)]


class FlowError(Exception):
    pass


def _need(t: dict, *statuses: str) -> None:
    if t["status"] not in statuses:
        raise FlowError(f"目前狀態是「{STATUS_LABEL[t['status']]}」，不能做這個動作")


def update(tid: str, fn) -> dict:
    with _lock:
        t = _trades.get(tid.upper())
        if not t:
            raise FlowError("找不到這筆交易")
        fn(t)
        _save()
        return _out(t)


def seller_accept(t: dict, payout_account: str, id_verified: bool) -> None:
    _need(t, "pending_seller")
    check = check_account(payout_account)
    t["payout_check"] = check
    if not check.get("checked"):
        raise FlowError("請填寫收款帳戶")
    if check["alert"]:
        _event(t, "系統", "賣家填的收款帳戶在警示名單上，交易已暫停")
        raise FlowError(check["message"])
    if t["policy"]["id_verify"] and not id_verified:
        raise FlowError("這筆交易風險較高，賣家需要先完成身分驗證")
    t["status"] = "awaiting_payment"
    t["virtual_account"] = _virtual_account()
    t["agreed_at"] = _now()
    _event(t, "賣家", f"同意交易單（{t['item']}，{t['price']:,} 元），收款帳戶已通過警示帳戶比對"
                    + ("，已完成身分驗證" if id_verified else ""))
    _event(t, "銀行", "雙方都同意了交易單，已為這筆交易開立專屬的保管虛擬帳號")


def pay(t: dict) -> None:
    _need(t, "awaiting_payment")
    t["status"] = "funded"
    t["funded_at"] = _now()
    t["ship_deadline"] = (datetime.now() + timedelta(days=t["policy"]["ship_days"])).strftime("%m/%d")
    _event(t, "銀行", f"收到買家轉帳 {t['price']:,} 元，款項保管中；賣家請在 {t['ship_deadline']} 前出貨")


def _norm_tracking(no: str) -> str:
    return re.sub(r"[^0-9A-Za-z]", "", no or "").upper()


def tracking_used_by(tracking_no: str, exclude_tid: str = "") -> list[str]:
    """銀行端比對：這個寄件編號有沒有用在別筆交易。騙子常拿同一張收據重複使用。"""
    key = _norm_tracking(tracking_no)
    if len(key) < 6:
        return []
    return [x["id"] for x in _trades.values()
            if x["id"] != exclude_tid.upper() and x.get("shipping")
            and _norm_tracking(x["shipping"].get("tracking_no")) == key]


def record_receipt(t: dict, result: dict) -> None:
    """AI 讀寄件單的結果存在後端（不信任前端傳回來的結果）。每次讀取都留紀錄，換單據重讀也看得到。"""
    _need(t, "funded")
    t.setdefault("receipt_reads", []).append({**result, "time": _now()})


def ship(t: dict, tracking_no: str, carrier: str) -> None:
    _need(t, "funded")
    reads = t.get("receipt_reads") or []
    receipt_ai = reads[-1] if reads else None
    flags: list[str] = []
    for r in reads:
        if r.get("suspicious"):
            flags += [f"AI：{x}" for x in r.get("red_flags") or []] or ["AI：寄件單據有可疑之處"]
    if len(reads) >= 3:
        flags.append(f"賣家上傳了 {len(reads)} 次不同的寄件單據")
    dup = tracking_used_by(tracking_no, t["id"])
    if dup:
        flags.append(f"銀行比對：這個寄件編號已經用在另一筆交易（{'、'.join(dup)}）")
    flags = list(dict.fromkeys(flags))
    t["status"] = "shipped"
    t["shipping"] = {"tracking_no": tracking_no, "carrier": carrier, "receipt_ai": receipt_ai,
                     "flags": flags, "suspicious": bool(flags)}
    t["confirm_deadline"] = None  # 買家取貨後才開始算
    if t["delivery"] == "面交":
        _event(t, "賣家", "已面交商品")
    else:
        _event(t, "賣家", f"已出貨：{carrier or '物流'} {tracking_no}")
    if flags:
        # 交易紀錄雙方都看得到，只寫有疑點；細節（含別筆交易編號）只給買家和銀行看
        _event(t, "銀行", "寄件單據有疑點，期限到了不會自動撥款，會交給協調專員確認")
    if t["delivery"] == "面交":
        _start_confirm(t)  # 面交當下就拿到商品
    else:
        until = datetime.now() + timedelta(days=PICKUP_MAX_DAYS)
        t["pickup_by"] = until.strftime("%m/%d")
        t["pickup_by_ts"] = until.isoformat(timespec="minutes")
        _event(t, "系統", f"物流顯示取貨或買家按「我已取貨」後，開始算 {t['policy']['confirm_days']} 天的收貨確認期；"
                        f"最晚 {t['pickup_by']}（寄出 {PICKUP_MAX_DAYS} 天）也會開始算")


def _start_confirm(t: dict) -> None:
    t["picked_up_at"] = _now()
    t["confirm_deadline"] = (datetime.now() + timedelta(days=t["policy"]["confirm_days"])).strftime("%m/%d")
    careful = (t.get("shipping") or {}).get("suspicious") or t.get("hold")
    _event(t, "系統", f"買家請在 {t['confirm_deadline']} 前確認收貨" +
           ("，收到後請仔細檢查" if careful else "，期限內沒提出問題會自動撥款"))


PICKUP_MAX_DAYS = 7  # 寄出後最多幾天，就算還沒取貨也開始算確認期（避免買家一直不取貨，賣家拿不到錢）


def pickup(t: dict, by: str = "物流") -> None:
    """開始算收貨確認期。by：物流（物流業者回傳已取貨）、買家（自己按我已取貨）、系統（寄出滿 7 天）。"""
    _need(t, "shipped")
    if t.get("confirm_deadline"):
        raise FlowError("收貨確認期已經開始算了")
    if by == "買家":
        _event(t, "買家", "已取貨，收貨確認期從現在開始算")
    elif by == "系統":
        _event(t, "系統", f"寄出已滿 {PICKUP_MAX_DAYS} 天，物流還沒顯示取貨，收貨確認期自動開始算")
    else:
        carrier = (t.get("shipping") or {}).get("carrier") or "物流"
        _event(t, "物流", f"{carrier}顯示買家已取貨，收貨確認期從現在開始算")
    _start_confirm(t)


def _auto_pickup(t: dict) -> None:
    """寄出滿 7 天還沒取貨：自動開始算確認期（每次讀取交易時檢查）。"""
    ts = t.get("pickup_by_ts")
    if t["status"] == "shipped" and not t.get("confirm_deadline") and ts and datetime.now() >= datetime.fromisoformat(ts):
        pickup(t, "系統")
        _save()


def confirm(t: dict) -> None:
    _need(t, "shipped")
    t["status"] = "released"
    _event(t, "買家", "確認收貨")
    _event(t, "銀行", f"已撥款 {t['price']:,} 元到賣家帳戶")


NEGOTIATE_DAYS = 3  # 雙方先協商幾天，談不攏就交給協調專員


def open_dispute(t: dict, reason: str, text: str, images: list[str]) -> None:
    _need(t, "shipped")  # 還沒寄出時不能提出問題：沒寄出會在出貨期限到時自動退款
    t["status"] = "disputed"
    until = (datetime.now() + timedelta(days=NEGOTIATE_DAYS)).strftime("%m/%d")
    t["dispute"] = {"by": "買家", "reason": reason, "buyer_text": text, "seller_text": "", "images": images[:2],
                    "ai_summary": None, "resolution": None, "stage": "negotiate", "negotiate_until": until,
                    "proposals": []}
    _event(t, "買家", f"提出問題：{reason}。{text}")
    _event(t, "銀行", f"款項暫停撥出，先由雙方在 App 裡協商；{until} 前沒談成，會交給華南銀行協調專員")


def _settle(t: dict, refund: int, why: str) -> None:
    """雙方談成：照協議退款或撥款（部分退款時兩邊都有）。"""
    refund = max(0, min(int(refund), t["price"]))
    release = t["price"] - refund
    t["settlement"] = {"refund": refund, "release": release, "why": why, "time": _now()}
    t["status"] = "refunded" if release == 0 else "released"
    t["dispute"]["resolution"] = "agreed"
    t["dispute"]["resolved_at"] = _now()
    _event(t, "系統", f"雙方談成：{why}")
    if refund:
        _event(t, "銀行", f"已退款 {refund:,} 元給買家")
    if release:
        _event(t, "銀行", f"已撥款 {release:,} 元給賣家")


def propose(t: dict, kind: str, amount: int, text: str) -> None:
    """賣家在協商階段提出處理方式。"""
    _need(t, "disputed")
    if stage(t) != "negotiate":
        raise FlowError("現在不是協商階段")
    d = t["dispute"]
    if any(p["status"] == "pending" for p in d.get("proposals", [])):
        raise FlowError("還有一個提議在等買家回覆")
    if kind == "full_refund":
        _event(t, "賣家", "同意全額退款" + (f"：{text}" if text else ""))
        _settle(t, t["price"], "賣家同意全額退款")
        return
    if kind == "partial":
        amount = int(amount or 0)
        if not 0 < amount < t["price"]:
            raise FlowError(f"部分退款的金額要在 1 到 {t['price'] - 1:,} 元之間")
        label = f"部分退款 {amount:,} 元"
    elif kind == "return":
        label = "退貨後全額退款"
    else:
        raise FlowError("不認得的提議")
    d.setdefault("proposals", []).append({"kind": kind, "amount": amount if kind == "partial" else 0,
                                          "label": label, "text": text, "time": _now(), "status": "pending"})
    _event(t, "賣家", f"提議：{label}" + (f"。{text}" if text else ""))


def respond(t: dict, accept: bool) -> None:
    """買家回覆賣家最新的提議。"""
    _need(t, "disputed")
    d = t["dispute"]
    p = next((x for x in reversed(d.get("proposals", [])) if x["status"] == "pending"), None)
    if not p:
        raise FlowError("沒有等你回覆的提議")
    p["status"] = "accepted" if accept else "declined"
    if not accept:
        _event(t, "買家", f"不接受「{p['label']}」")
        return
    _event(t, "買家", f"接受「{p['label']}」")
    if p["kind"] == "partial":
        _settle(t, p["amount"], f"部分退款 {p['amount']:,} 元，其餘撥給賣家")
    else:
        d["stage"] = "returning"
        _event(t, "銀行", "雙方同意退貨後退款：買家請把商品寄回，賣家收到後按確認，銀行就全額退款")


def return_received(t: dict) -> None:
    _need(t, "disputed")
    if stage(t) != "returning":
        raise FlowError("現在不是退貨階段")
    _event(t, "賣家", "已收到退貨")
    _settle(t, t["price"], "賣家收到退貨，全額退款")


def withdraw(t: dict) -> None:
    """買家表示問題解決了：確認收貨，撥款給賣家。"""
    _need(t, "disputed")
    if stage(t) == "mediate":
        raise FlowError("已經交給協調專員處理")
    _event(t, "買家", "問題已解決，確認收貨")
    _settle(t, 0, "買家表示問題已解決")


def escalate(t: dict, who: str) -> None:
    _need(t, "disputed")
    if stage(t) == "mediate":
        raise FlowError("已經交給協調專員了")
    t["dispute"]["stage"] = "mediate"
    _event(t, who, "請華南銀行協調專員介入")
    _event(t, "銀行", "已交給華南銀行協調專員，專員會看雙方說法與證據處理")


def seller_reply(t: dict, text: str) -> None:
    _need(t, "disputed")
    t["dispute"]["seller_text"] = text
    _event(t, "賣家", f"回應：{text}")


def contact(t: dict, to: str, text: str) -> None:
    """銀行人員聯絡買家或賣家，請對方補充說明或證據。"""
    _need(t, "disputed")
    if not text.strip():
        raise FlowError("請輸入要傳給對方的內容")
    who = "賣家" if to == "seller" else "買家"
    t["dispute"].setdefault("contacts", []).append({"from": "銀行", "to": who, "text": text.strip(), "time": _now()})
    _event(t, "銀行", f"人員請{who}補充：{text.strip()}")


def contact_reply(t: dict, role: str, text: str) -> None:
    _need(t, "disputed")
    if not text.strip():
        raise FlowError("請輸入回覆內容")
    who = "賣家" if role == "seller" else "買家"
    t["dispute"].setdefault("contacts", []).append({"from": who, "to": "銀行", "text": text.strip(), "time": _now()})
    _event(t, who, f"回覆銀行人員：{text.strip()}")


def resolve(t: dict, outcome: str, note: str, reasons: list[str] | None = None) -> None:
    _need(t, "disputed")
    if stage(t) != "mediate":
        raise FlowError("雙方還在協商，還沒交給協調專員")
    reasons = [r for r in (reasons or []) if r.strip()]
    note = note.strip()
    if not reasons and not note:
        raise FlowError("請勾選處置理由，或輸入處置說明")
    why = "；".join(reasons + ([note] if note else []))
    if outcome == "release":
        t["status"] = "released"
        _event(t, "銀行", f"協調專員判定撥款給賣家 {t['price']:,} 元。理由：{why}")
    else:
        t["status"] = "refunded"
        _event(t, "銀行", f"協調專員判定退款給買家 {t['price']:,} 元。理由：{why}")
    t["dispute"]["resolution"] = outcome
    t["dispute"]["resolution_reasons"] = reasons
    t["dispute"]["resolution_note"] = note
    t["dispute"]["resolved_at"] = _now()


def _digits(s: str) -> str:
    return re.sub(r"\D", "", s or "")


def accounts_in(text: str) -> list[str]:
    """從文字裡找出像銀行帳號的數字（10 碼以上，可含 - 或空白、括號）。"""
    found = re.findall(r"[\d(][\d\s()-]{8,}\d", text or "")
    return list(dict.fromkeys(a.strip() for a in found if len(_digits(a)) >= 10))


def is_escrow_account(t: dict, account: str) -> bool:
    mine = _digits(t.get("virtual_account") or "")
    d = _digits(account)
    if not mine:
        return False
    return d == mine or d == mine[3:]


def add_concern(t: dict, role: str, record: dict) -> None:
    """交易中任何一方上傳的可疑內容。細節只給上傳的人和銀行看；高風險時期限到了不自動撥款。"""
    by = "賣家" if role == "seller" else "買家"
    t.setdefault("concerns", []).append({"by": by, "time": _now(), **record})
    level = record.get("risk_level")
    if level == "高" and t["status"] not in ("released", "refunded"):
        t["hold"] = True
        _event(t, "銀行", f"{by}回報了可疑內容，AI 判斷高風險。這筆交易期限到了不會自動撥款，會交給協調專員確認")
    else:
        _event(t, "系統", f"{by}上傳了有疑慮的內容請 AI 檢查（{level}風險）")


def simulate_deadline(t: dict) -> None:
    """Demo 用：模擬期限到了。"""
    if t["status"] == "funded":
        t["status"] = "refunded"
        _event(t, "系統", "賣家超過出貨期限沒有出貨")
        _event(t, "銀行", f"已自動退款 {t['price']:,} 元給買家")
    elif t["status"] == "shipped" and not t.get("confirm_deadline"):
        pickup(t, "系統")  # 寄出滿 7 天還沒取貨
    elif t["status"] == "shipped" and ((t.get("shipping") or {}).get("suspicious") or t.get("hold")):
        why = "、".join(x for x, on in (("寄件單據有疑點", (t.get("shipping") or {}).get("suspicious")),
                                         ("有人回報高風險的可疑內容", t.get("hold"))) if on)
        t["status"] = "disputed"
        t["dispute"] = {"by": "系統", "reason": f"{why}，期限到了沒有自動撥款", "stage": "mediate",
                        "buyer_text": "", "seller_text": "", "images": [], "ai_summary": None, "resolution": None}
        _event(t, "系統", f"收貨確認期限到了，但{why}，不自動撥款")
        _event(t, "銀行", "款項繼續保管，交給華南銀行協調專員確認")
    elif t["status"] == "shipped":
        t["status"] = "released"
        _event(t, "系統", "收貨確認期限到了，買家沒有提出問題")
        _event(t, "銀行", f"已自動撥款 {t['price']:,} 元給賣家")
    elif t["status"] == "disputed" and stage(t) == "negotiate":
        _event(t, "系統", "協商期限到了，雙方還沒談成")
        escalate(t, "系統")
    else:
        raise FlowError("這個狀態沒有期限可以模擬")
