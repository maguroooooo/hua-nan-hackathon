"""AI 回傳的資料格式。每個 AI 功能都要求模型照這些格式回 JSON。"""
from typing import Literal

from pydantic import BaseModel, Field


class Flag(BaseModel):
    quote: str = Field(description="內容裡有問題的原句或畫面上的文字，逐字引用")
    reason: str = Field(description="為什麼這句話可疑，一句話")


class ScamScan(BaseModel):
    content_type: str = Field(description="使用者上傳的是什麼，例如交易對話、付款通知、網頁截圖、簡訊、寄件單，10 字以內")
    risk_level: Literal["低", "中", "高"]
    risk_score: int = Field(description="0 到 100，越高越危險")
    summary: str = Field(description="一句話結論，給一般人看得懂")
    scam_patterns: list[str] = Field(description="符合的詐騙手法名稱，沒有就空陣列")
    flagged: list[Flag] = Field(description="有問題的原句，最多 5 句")
    link_warnings: list[str] = Field(description="內容中連結的問題，沒有連結就空陣列")
    price_note: str = Field(description="價格跟行情比起來是否異常；無法判斷就寫無法判斷")
    advice: list[str] = Field(description="給使用者的具體建議，2 到 4 條")
    recommend_escrow: bool = Field(description="是否建議改用價金保管")
    info_mismatch: list[str] = Field(description="使用者填的交易資料（品項、金額、交貨方式、商品狀況）和截圖或對話對不上的地方，每點一句；沒有提供資料或都一致就空陣列")


class Deal(BaseModel):
    item: str = Field(description="商品名稱，含型號或規格")
    price: int = Field(description="成交價格（新台幣），不知道填 0")
    delivery: Literal["宅配/郵寄", "超商寄件", "面交", "未提到"]
    seller_name: str = Field(description="賣家暱稱，不知道填空字串")
    buyer_name: str = Field(description="買家暱稱，不知道填空字串")
    condition: str = Field(description="雙方提到的商品狀況，例如幾成新、有無瑕疵、配件")
    notes: str = Field(description="其他約定，例如面交時間地點、寄送日期")
    account: str = Field(description="對方要求匯款的帳號，含銀行代號，照截圖或對話原樣抄寫；看不清楚或沒有就填空字串，不要猜數字")
    missing: list[str] = Field(description="建立交易前還缺的重要資訊")


class InviteMessage(BaseModel):
    message: str = Field(description="可以直接貼給對方的訊息")


class ReceiptRead(BaseModel):
    readable: bool = Field(description="是否看得出這是寄件單據")
    carrier: str = Field(description="物流業者，看不出來填空字串")
    tracking_no: str = Field(description="寄件／追蹤編號，看不出來填空字串")
    ship_date: str = Field(description="寄件日期，看不出來填空字串")
    note: str = Field(description="一句話說明讀到什麼，例如收件人姓名是否與交易相符")
    suspicious: bool = Field(description="這張單據是否有具體的可疑之處（只有找得到具體跡象才填 true）")
    red_flags: list[str] = Field(description="每個可疑之處一句話，要具體指出看到什麼；沒有就空陣列")


class ReceivedCheck(BaseModel):
    verdict: Literal["符合", "部分不符", "明顯不符", "無法判斷"]
    reasons: list[str] = Field(description="判斷依據，2 到 4 條")
    suggestion: str = Field(description="建議買家下一步怎麼做")


class DisputeSummary(BaseModel):
    timeline: list[str] = Field(description="依時間排序的關鍵事件")
    buyer_claim: str
    seller_claim: str = Field(description="賣家還沒回應就寫「賣家尚未回應」")
    evidence: list[str] = Field(description="目前有的證據")
    missing_evidence: list[str] = Field(description="還需要補的證據")
    suggested_outcome: Literal["撥款給賣家", "退款給買家", "部分退款", "需要更多資料"]
    rationale: str = Field(description="建議的理由，最後決定由銀行人員做")


class AssistantReply(BaseModel):
    answer: str = Field(description="回答，3 句以內，繁體中文")
