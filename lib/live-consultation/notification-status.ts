export const notificationStatuses = {
  pending: "待處理",
  processing: "處理中",
  sent: "LINE 已接受",
  skipped: "已略過",
  failed: "發送失敗",
  uncertain: "發送結果待確認",
  expired: "已逾期",
} as const;

export const notificationReasons: Record<string, string> = {
  recipient_unavailable: "無法驗證會員收件身分",
  profile_unavailable: "LINE 個人資料無法取得，可能已封鎖官方帳號",
  profile_identity_mismatch: "LINE 收件身分不一致",
  credential_unavailable: "LINE 通道驗證未通過",
  profile_temporarily_unavailable: "LINE 身分驗證暫時無法使用",
  line_rejected: "LINE 拒絕此通知",
  rate_limited: "LINE 限流或配額不足",
  provider_unavailable: "LINE 暫時無法使用",
  network_timeout: "網路逾時或中斷",
  acceptance_unconfirmed: "LINE 回覆未能確認是否接受",
  confirmation_required: "需要確認原始通知結果",
  legacy_confirmation_required: "舊佇列的發送結果無法確認",
  queue_expired: "超過通知處理期限",
  already_read: "會員已讀取訊息",
  merged: "已合併至同一則推播",
};
