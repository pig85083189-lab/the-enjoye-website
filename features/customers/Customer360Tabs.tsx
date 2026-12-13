"use client";

import { useEffect, useId, useRef } from "react";
import { ChevronDown } from "lucide-react";
import {
  CUSTOMER_360_FINANCIAL_ITEMS,
  CUSTOMER_360_PRIMARY_TABS,
  isFinancialTab,
  type Customer360TabId,
  type Customer360WalletSection,
} from "@/lib/customers/customer-360";
import { cn } from "@/lib/utils";

interface Customer360TabsProps {
  tab: Customer360TabId;
  walletSection?: Customer360WalletSection;
  onSelect: (tab: Customer360TabId, section?: Customer360WalletSection) => void;
}

export function Customer360Tabs({ tab, walletSection, onSelect }: Customer360TabsProps) {
  const financialButtonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const financialActive = isFinancialTab(tab);

  // 財務在分頁列最右邊；切到財務時把按鈕捲進可見範圍，手機不用自己找。
  useEffect(() => {
    if (!financialActive) return;
    const button = financialButtonRef.current;
    const list = button?.parentElement;
    if (!button || !list) return;
    // 只捲分頁列本身，不捲整個頁面。
    const buttonRight = button.offsetLeft + button.offsetWidth;
    if (buttonRight > list.scrollLeft + list.clientWidth) {
      list.scrollTo({ left: buttonRight - list.clientWidth });
    } else if (button.offsetLeft < list.scrollLeft) {
      list.scrollTo({ left: button.offsetLeft });
    }
  }, [financialActive]);

  return (
    <div className="min-w-0 border-b border-border">
      <div
        role="tablist"
        aria-label="客戶資料分頁"
        className="flex min-w-0 items-stretch gap-0 overflow-x-auto overscroll-x-contain pb-px [-ms-overflow-style:none] [scrollbar-width:none] min-[1200px]:overflow-visible [&::-webkit-scrollbar]:hidden"
      >
        {CUSTOMER_360_PRIMARY_TABS.map((item) => {
          const selected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`customer-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`customer-tabpanel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(item.id)}
              className={cn(
                "min-h-11 shrink-0 border-b-2 px-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 min-[480px]:px-3 min-[768px]:px-4 min-[768px]:text-sm",
                selected
                  ? "border-primary text-primary"
                  : "border-transparent text-secondary-text hover:text-text",
              )}
            >
              {item.label}
            </button>
          );
        })}
        <button
          ref={financialButtonRef}
          type="button"
          role="tab"
          id="customer-tab-financial"
          aria-selected={financialActive}
          aria-expanded={financialActive}
          aria-controls={menuId}
          onClick={() => onSelect("wallet", "packages")}
          className={cn(
            "inline-flex min-h-11 shrink-0 items-center gap-0.5 border-b-2 px-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 min-[480px]:px-3 min-[768px]:px-4 min-[768px]:text-sm",
            financialActive
              ? "border-primary text-primary"
              : "border-transparent text-secondary-text hover:text-text",
          )}
        >
          財務
          <ChevronDown
            className={cn("h-3.5 w-3.5", financialActive && "rotate-180")}
            aria-hidden
          />
        </button>
      </div>
      {financialActive ? (
        <div
          id={menuId}
          role="group"
          aria-label="財務子分頁"
          className="grid grid-cols-4 gap-2 py-2"
        >
          {CUSTOMER_360_FINANCIAL_ITEMS.map((item) => {
            const selected =
              item.id === "transactions"
                ? tab === "transactions"
                : tab === "wallet" &&
                  (walletSection === item.section ||
                    (!walletSection && item.section === "packages"));
            return (
              <button
                key={`${item.id}-${item.section ?? "tx"}`}
                type="button"
                aria-current={selected ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center justify-center rounded-xl border px-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  selected
                    ? "border-primary/50 bg-[#FBF4F3] text-primary"
                    : "border-border bg-surface text-secondary-text hover:text-text",
                )}
                onClick={() => onSelect(item.id, item.section)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
