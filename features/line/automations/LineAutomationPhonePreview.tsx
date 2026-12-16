import { ChevronLeft } from "lucide-react";
import { LINE_AUTOMATION_TEMPLATE_CARDS } from "@/lib/line/automations/catalog";
import type {
  LineAutomationId,
  LineAutomationQuickReply,
} from "@/lib/line/automations/types";
import { cn } from "@/lib/utils";

export function LineAutomationPhonePreview({
  officialName,
  templateTitle,
  textBody,
  quickReplies,
  selectedId,
  onSelectTemplate,
  compact = false,
  confirmQuestion,
}: {
  officialName: string;
  templateTitle: string;
  textBody: string;
  quickReplies: readonly LineAutomationQuickReply[];
  selectedId: LineAutomationId;
  onSelectTemplate?: (id: LineAutomationId) => void;
  compact?: boolean;
  /** When set, quickReplies render as LINE confirm-template buttons. */
  confirmQuestion?: string;
}) {
  return (
    <section
      data-line-automation-preview
      className="rounded-[20px] border border-border bg-[#FFFCFB] p-4 shadow-[0_1px_2px_rgba(48,43,43,0.04)] sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-text">訊息範本預覽</h2>
        <span
          data-line-automation-preview-title
          className="rounded-full border border-[#E8D0CE] bg-white px-3 py-1 text-[12px] text-primary"
        >
          {templateTitle}
        </span>
      </div>

      <div className={cn("mx-auto", compact ? "w-[min(100%,240px)]" : "w-[min(100%,280px)]")}>
        <div className="relative overflow-hidden rounded-[2rem] border-[8px] border-[#1C1C1E] bg-[#1C1C1E] shadow-[0_16px_40px_rgba(48,43,43,0.16)]">
          <div className="overflow-hidden rounded-[1.45rem] bg-[#F2F2F7]">
            <div className="relative bg-white px-4 pb-2 pt-2">
              <div className="absolute left-1/2 top-1.5 h-4 w-20 -translate-x-1/2 rounded-full bg-[#1C1C1E]" />
              <div className="flex items-center justify-between pt-4 text-[11px] font-medium text-text">
                <span>10:00</span>
                <span className="flex items-center gap-1 text-[10px] text-secondary-text">
                  ●●●● LTE
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1 border-b border-[#EEE] pb-2">
                <ChevronLeft className="h-5 w-5 text-[#06C755]" aria-hidden />
                <p className="truncate text-[15px] font-semibold text-text">{officialName}</p>
              </div>
            </div>

            <div
              className={cn(
                "space-y-2 bg-[#8E9AA4] px-3 py-3",
                compact ? "min-h-[200px]" : "min-h-[320px]",
              )}
            >
              <div className="max-w-[88%] break-words rounded-2xl rounded-tl-md bg-white px-3 py-2.5 text-[13px] leading-relaxed text-text whitespace-pre-wrap shadow-sm">
                {textBody || "尚未輸入文字"}
              </div>
              <p className="pl-1 text-[10px] text-white/80">10:00</p>
              {confirmQuestion && quickReplies.length > 0 ? (
                <div
                  data-line-automation-confirm-preview
                  className="max-w-[88%] overflow-hidden rounded-2xl rounded-tl-md bg-white shadow-sm"
                >
                  <p className="break-words px-3 py-2.5 text-[13px] leading-relaxed text-text">
                    {confirmQuestion}
                  </p>
                  <div className="grid grid-cols-2 border-t border-[#EEE]">
                    {quickReplies.slice(0, 2).map((reply, index) => (
                      <span
                        key={reply.id}
                        className={
                          "break-words px-2 py-2 text-center text-[12px] font-medium text-[#1A6B3C]"
                          + (index === 1 ? " border-l border-[#EEE]" : "")
                        }
                      >
                        {reply.label}
                      </span>
                    ))}
                  </div>
                </div>
              ) : quickReplies.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {quickReplies.map((reply) => (
                    <span
                      key={reply.id}
                      className="rounded-full border border-white/70 bg-white/95 px-2.5 py-1 text-[11px] text-[#1A6B3C]"
                    >
                      {reply.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {compact ? null : (
      <div className="mt-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[13px] font-medium text-text">其他範本範例</p>
          <span className="text-[12px] text-secondary-text">更多範本 →</span>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {LINE_AUTOMATION_TEMPLATE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              data-line-automation-template-card={card.id}
              onClick={() => onSelectTemplate?.(card.id)}
              className={cn(
                "overflow-hidden rounded-2xl border text-left transition-colors",
                selectedId === card.id
                  ? "border-primary bg-primary-light/40"
                  : "border-border bg-white hover:border-primary/40",
              )}
            >
              <div
                className="flex h-16 items-end px-2 pb-1.5 text-[12px] font-semibold text-[#7A4543]"
                style={{ background: card.accent }}
              >
                {card.title}
              </div>
              <p className="px-2 py-1.5 text-[11px] text-secondary-text">{card.caption}</p>
            </button>
          ))}
        </div>
      </div>
      )}
    </section>
  );
}
