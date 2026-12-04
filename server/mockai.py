"""沒有 AI 時用的規則版結果（示範模式）。

只用關鍵字判斷，效果遠不如真的 AI；目的是在沒有 AWS 金鑰、或 AI 服務暫時出問題時，
畫面和流程仍然可以完整展示。
"""
import random
import re

from .schemas import (
    AssistantReply,
    Deal,
    DisputeSummary,
    Flag,
    InviteMessage,
    ReceiptRead,
    ReceivedCheck,
    ScamScan,
)

# (關鍵字, 手法名稱, 加幾分)
RULES = [
    (r"賣貨便|好賣\+?|金流|簽署|認證|開通", "假物流／金流認證", 35),
    (r"客服|專員", "假客服引導", 20),
    (r"加.{0,3}(LINE|line|賴)|line\s*id", "要求改到其他軟體私聊", 10),
    (r"ATM|網銀|網路銀行|操作|解除", "引導操作 ATM 或網銀", 30),
    (r"驗證碼|OTP|密碼|卡號|背面", "索取密碼或驗證碼", 40),
    (r"先匯|匯款|轉帳|匯到|轉到|匯至|改匯", "要求先匯款", 30),
    (r"保證金|解凍|手續費|驗證金|保管費|重新驗證", "要求另外付費或重新驗證", 35),
    (r"朋友的?帳戶|公司帳戶|別人的?帳戶|帳戶.{0,4}(凍結|被鎖)", "收款人不是賣家本人", 20),
    (r"快|急|今天|今日|馬上|逾時|很多人在問|先搶先贏|最後一個", "催促成交", 10),
    (r"不面交|不能面交|沒空面交|只能寄", "拒絕面交", 10),
    (r"截圖|轉帳成功|已轉", "以截圖證明已付款", 5),
]

LINK_RE = re.compile(r"https?://[^\s)）]+|[a-zA-Z0-9-]+\.(?:top|xyz|cc|vip|shop|icu|link)\b[^\s]*")
PRICE_RE = re.compile(r"(?<![\d-])(\d{1,3}(?:,\d{3})+|\d{3,6})(?![\d-])(?!\s*(?:號|吋|GB|G\b|cm|公分|折|成|天|點))")


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"[\n。！？!?]", text) if s.strip()]


def _mismatch(text: str, deal: dict | None) -> list[str]:
    """示範模式：只比對金額和交貨方式。"""
    d, out = deal or {}, []
    prices = [int(p.replace(",", "")) for p in PRICE_RE.findall(text or "")]
    try:
        mine = int(d.get("price") or 0)
    except (TypeError, ValueError):
        mine = 0
    if mine and prices and mine not in prices:
        out.append(f"你填的金額是 {mine:,} 元，對話裡出現的是 {'、'.join(f'{p:,}' for p in prices[:3])} 元")
    if d.get("delivery") == "面交" and re.search(r"不面交|不能面交|沒辦法面交|只能寄", text or ""):
        out.append("你填的是面交，但對話裡對方說不能面交、只能寄")
    return out


def scan_chat(text: str, account_alert: bool = False, has_images: bool = False, deal: dict | None = None) -> ScamScan:
    if has_images and not (text or "").strip() and not account_alert:
        return ScamScan(
            content_type="截圖", risk_level="中", risk_score=40,
            summary="示範模式看不懂圖片內容；連上 AI 後會直接從截圖判斷。確認之前先不要匯款。",
            scam_patterns=[], flagged=[], link_warnings=[],
            price_note="示範模式無法估計行情。",
            advice=["連上 AI 後再檢查一次，或把截圖裡的對話貼成文字。",
                    "請對方改用價金保管：錢先放在銀行，收到貨才撥款。",
                    "有疑慮可以撥打 165 反詐騙專線查詢。"],
            recommend_escrow=True, info_mismatch=[],
        )
    score = 60 if account_alert else 0
    patterns: list[str] = []
    flagged: list[Flag] = []
    for pattern, name, weight in RULES:
        hits = [s for s in _sentences(text) if re.search(pattern, s)]
        if hits:
            score += weight
            patterns.append(name)
            quote = hits[0][:60]
            same = next((f for f in flagged if f.quote == quote), None)
            if same:
                same.reason += f"、{name}"
            elif len(flagged) < 5:
                flagged.append(Flag(quote=quote, reason=f"常見手法：{name}"))
    links = LINK_RE.findall(text)
    link_warnings = [f"{l}：不是常見的官方網址，請不要點開或輸入任何資料" for l in links]
    if links:
        score += 25
    score = min(score, 98)
    level = "高" if score >= 60 else "中" if score >= 25 else "低"
    summary = {
        "高": "這段內容符合多種常見詐騙手法，請不要匯款或點連結。",
        "中": "內容中有幾個需要注意的地方，建議改用有保障的付款方式。",
        "低": "沒有看到明顯的詐騙手法，仍建議用價金保管付款。",
    }[level]
    advice = ["不要點對方傳來的連結，也不要提供任何驗證碼或密碼。"] if links else []
    advice += [
        "請對方改用價金保管：錢先放在銀行，收到貨才撥款。",
        "不管對方怎麼說，都不要去 ATM 或網銀「操作認證」。",
    ]
    if level != "低":
        advice.append("有疑慮可以撥打 165 反詐騙專線查詢。")
    kind = "含連結的訊息" if links else "文字內容" if text.strip() else "截圖" if has_images else "文字內容"
    return ScamScan(
        content_type=kind,
        risk_level=level,
        risk_score=score if score else 8,
        summary=summary,
        scam_patterns=patterns,
        flagged=flagged,
        link_warnings=link_warnings,
        price_note="示範模式無法估計行情，請自己比對同款商品的二手價格。",
        advice=advice[:4],
        recommend_escrow=True,
        info_mismatch=_mismatch(text, deal),
    )


def extract_deal(text: str) -> Deal:
    prices = [int(p.replace(",", "")) for p in PRICE_RE.findall(text)]
    price = prices[-1] if prices else 0
    delivery = "未提到"
    if re.search(r"(?<!不)(?<!沒辦法)(?<!不能)(?<!沒空)面交", text):
        delivery = "面交"
    if re.search(r"宅配|郵寄|郵局|黑貓|新竹物流|只能寄|寄出|寄給", text):
        delivery = "宅配/郵寄"
    elif re.search(r"7-?11|全家|萊爾富|OK|超商|店到店|賣貨便", text):
        delivery = "超商寄件"
    item = "（請填寫品項）"
    m = re.search(r"(iPhone\s?\d+\s?\w*|AirPods\s?\w*|Switch\s?\w*|iPad\s?\w*|PS5|相機|外套|包包|鞋)", text, re.I)
    if m:
        item = m.group(1)
    missing = []
    if not price:
        missing.append("成交金額")
    if delivery == "未提到":
        missing.append("寄送方式")
    acct = re.search(r"(?<![\d])(\d{3})[-\s]?(\d{10,16})(?!\d)", text)
    return Deal(item=item, price=price, delivery=delivery, seller_name="", buyer_name="",
                condition="", notes="", account=f"{acct.group(1)}-{acct.group(2)}" if acct else "", missing=missing)


def draft_invite(trade: dict, role: str) -> InviteMessage:
    if role == "buyer":
        msg = (f"你好～{trade['item']} 我確定要了！我想用「價金轉繼站」付款，錢會先放在銀行保管，"
               f"你出貨前就能看到錢已經進來，我收到貨後才撥給你，對我們都有保障 🙏 交易連結：{{連結}}")
    else:
        msg = (f"你好～{trade['item']} 我們用「價金轉繼站」交易好嗎？你一般轉帳就可以付款，錢先由銀行保管，"
               f"收到貨確認沒問題才會撥給我，比較安心 🙏 交易連結：{{連結}}")
    return InviteMessage(message=msg)


def read_receipt() -> ReceiptRead:
    n = "".join(random.choice("0123456789") for _ in range(12))
    return ReceiptRead(readable=True, carrier="（示範）黑貓宅急便", tracking_no=f"{n[:4]}-{n[4:8]}-{n[8:]}",
                       ship_date="", note="示範模式沒有真的讀取照片，請手動確認寄件編號。",
                       suspicious=False, red_flags=[])


def check_received(trade: dict, images: list[str], note: str) -> ReceivedCheck:
    if re.search(r"不一樣|不對|壞|裂|假|少|缺|不符", note or ""):
        return ReceivedCheck(verdict="部分不符", reasons=[f"買家描述：{note}", "示範模式沒有真的比對照片"],
                             suggestion="先不要確認收貨，可以按「提出問題」，錢會繼續由銀行保管。")
    return ReceivedCheck(verdict="無法判斷", reasons=["示範模式沒有真的比對照片"],
                         suggestion="請自己檢查商品；沒問題再按「確認收貨」，有問題就按「提出問題」。")


def summarize_dispute(trade: dict) -> DisputeSummary:
    d = trade.get("dispute") or {}
    return DisputeSummary(
        timeline=[f"{e['time']} {e['who']}：{e['text']}" for e in trade["events"]][-6:],
        buyer_claim=d.get("buyer_text") or "（未填寫）",
        seller_claim=d.get("seller_text") or "賣家尚未回應",
        evidence=[x for x in ["寄件編號" if trade.get("shipping") else "", "收貨照片" if d.get("images") else ""] if x],
        missing_evidence=["賣家出貨前的商品照片", "雙方完整對話紀錄"],
        suggested_outcome="需要更多資料",
        rationale="示範模式無法判斷，請人員看完雙方說法與證據後決定。",
    )


def ask_assistant(trade: dict, role: str, question: str) -> AssistantReply:
    status = trade["status_label"]
    return AssistantReply(answer=f"這筆交易目前是「{status}」。示範模式只能回答狀態，"
                                 f"其他問題請連上 AI 後再試，或聯絡銀行客服。")
