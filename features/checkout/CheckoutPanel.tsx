"use client";
import ActivityCourseWallet from "./ActivityCourseWallet";
import TreatmentActivityAwards from "./TreatmentActivityAwards";
import CourseBagCheckoutTest from "./CourseBagCheckoutTest";
import CourseBagPackagePurchase from "./CourseBagPackagePurchase";

import Link from "next/link";
import {OnsiteServiceAdjustment} from "@/features/calendar/OnsiteServiceAdjustment";
import CheckoutVoucherList from "./CheckoutVoucherList";
import { TrialPriceSelector } from "./TrialPriceSelector";
import type { TrialPriceStatus } from "@/lib/trial-price/shared";
import { CheckoutTicketPicker, type CheckoutCoursePurchaseAction, type CheckoutCoursePurchaseSubmitOptions, type CheckoutTicketChoice } from "@/features/tickets/CheckoutTicketPicker";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Crown, X } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import {
  addCheckoutItem,
  completeCheckout,
  createCheckoutFromAppointment,
  getCheckoutDraft,
  getCommerceRevision,
  getOpenDraftForAppointment,
  removeCheckoutItem,
  setCheckoutDiscounts,
  setCheckoutPayments,
  setPackageRedemption,
  subscribeCommerce,
  updateCheckoutItemQuantity,
} from "@/lib/commerce/checkout-store";
import {
  fetchCommerceChangeServices,
  submitCommerceRemoteChangeService,
  submitCommerceRemoteSaveDraft,
  submitCommerceRemoteSettle,
  submitCommerceRemotePackagePurchaseByAppId,
  type ChangeServiceOption,
} from "@/features/checkout/use-commerce-remote-write";
import {
  checkoutChangeServiceEligibility,
  filterChangeServiceOptions,
} from "@/lib/commerce/checkout-change-service";
import { REMOTE_DISABLED_PAYMENT_METHODS } from "@/lib/commerce/commerce-remote-payments";
import {
  isCheckoutPanelReadOnly,
  voidedCheckoutNotice,
} from "@/lib/commerce/checkout-void-reopen";
import {
  remoteStoredValueBlockReason,
  remoteStoredValueStatusLabel,
  remoteStoredValueWalletFromBalanceResponse,
  type RemoteStoredValueWallet,
} from "@/lib/commerce/checkout-stored-value";
import { toCommerceUserMessage } from "@/lib/commerce/commerce-remote-write-errors";
import type { CheckoutDraft, Transaction } from "@/lib/commerce/domain";
import {
  ACTIVE_PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type DiscountType,
  type PaymentMethod,
} from "@/lib/commerce/domain";
import { formatTwd, parseMoneyInput } from "@/lib/commerce/money";
import { checkoutConfirmCtaLabel } from "@/lib/commerce/transaction-tender-presentation";
import {
  CHECKOUT_PANEL_WIDTH_PX,
  canConfirmCheckoutPayment,
  checkoutRemainingDue,
  checkoutVisitCountLabel,
  mixedPaymentRemaining,
  packageRedemptionDiscountMinor,
  promotionDiscountMinor,
  storedValuePaymentMinor,
  type CheckoutWorkspaceItem,
} from "@/lib/commerce/checkout-workspace-derived";
import { getServicesForOrganization } from "@/data/mock-services";
import { listUsablePackagesForService } from "@/lib/packages/store";
import { applyPostTreatmentCheckoutIntent } from "@/lib/core-ops/post-treatment-checkout";
import { buildPackageRedemptionSummary } from "@/lib/core-ops/post-treatment-derived";
import { CHECKOUT_ITEM_TYPE_LABEL } from "@/lib/products/domain";
import { getCustomerStoredValueBalance } from "@/lib/stored-value/store";
import { MEMBERSHIP_LABEL, cn } from "@/lib/utils";
import type { Customer } from "@/types";

type PanelTab = "consume" | "package" | "stored" | "voucher" | "notes";

const TABS: Array<{ id: PanelTab; label: string }> = [
  { id: "consume", label: "本次消費" },
  { id: "package", label: "套票" },
  { id: "stored", label: "儲值" },
  { id: "voucher", label: "票券" },
  { id: "notes", label: "客戶備註" },
];

interface CheckoutPanelProps {
  item: CheckoutWorkspaceItem;
  customer: Customer | null;
  organizationId: string;
  staffId: string;
  treatmentId?: string | null;
  preselectedPackageId?: string | null;
  onClose: () => void;
  onCompleted?: (transactionId: string) => void;
  commerceRemoteRead?: boolean;
  commerceRemoteWrite?: boolean;
  remoteDraft?: CheckoutDraft | null;
  remoteTransaction?: Transaction | null;
  /** 原單已作廢且草稿已重開（server hydrate 回傳）；transaction
   *  可能為 null，提示與唯讀判斷要靠這個旗標。 */
  remoteVoidedReceipt?: boolean;
  showCourseBagCheckoutTest?: boolean;
}

type FormalAward = { purchaseId: string; position: number; price: number };
type FormalQuote = {
  originalTotal: number;
  settlementEnabled?: boolean;
  courses: { id: string; regular: number; awards: FormalAward[] }[];
};

function formalAwardKey(award: FormalAward) {
  return `${award.purchaseId}:${award.position}`;
}

export function CheckoutPanel({
  item,
  customer,
  organizationId,
  staffId,
  treatmentId,
  preselectedPackageId,
  onClose,
  onCompleted,
  commerceRemoteRead = false,
  commerceRemoteWrite = false,
  remoteDraft = null,
  remoteTransaction = null,
  remoteVoidedReceipt = false,
  showCourseBagCheckoutTest = false,
}: CheckoutPanelProps) {
  const [activityAwardActive,setActivityAwardActive]=useState(false);
  const [componentActive,setComponentActive]=useState(false);
  const [courseWalletActive,setCourseWalletActive]=useState(false);
  const commerceRev = useSyncExternalStore(
    subscribeCommerce,
    getCommerceRevision,
    () => "",
  );
  const localDraft =
    (item.draftId
      ? getCheckoutDraft(organizationId, item.draftId)
      : undefined) ??
    (item.appointmentId
      ? getOpenDraftForAppointment(organizationId, item.appointmentId)
      : undefined) ??
    item.draft;
  const [editedRemoteDraft, setEditedRemoteDraft] = useState<CheckoutDraft | null>(
    null,
  );
  const liveDraft = commerceRemoteWrite
    ? editedRemoteDraft &&
      editedRemoteDraft.id === remoteDraft?.id &&
      Date.parse(editedRemoteDraft.updatedAt) >= Date.parse(remoteDraft?.updatedAt ?? "")
      ? editedRemoteDraft
      : remoteDraft
    : localDraft;
  const transaction = commerceRemoteWrite
    ? remoteTransaction ?? item.transaction
    : item.transaction;
  // Only a COMPLETED transaction settles the panel. A VOIDED receipt
  // (原單已作廢) must not lock re-checkout; a still-COMPLETED draft
  // behind it stays read-only until the server reopens it.
  const readOnly = isCheckoutPanelReadOnly({
    paid: item.paid,
    kind: item.kind,
    draftStatus: liveDraft?.status,
    transactionStatus: transaction?.status,
    voidedReceipt: remoteVoidedReceipt,
  });
  const voidedNotice =
    voidedCheckoutNotice({
      draftStatus: liveDraft?.status,
      transactionStatus: transaction?.status,
    }) ??
    (remoteVoidedReceipt
      ? readOnly
        ? "原單已作廢，但這筆還不能重新結帳。請重新整理頁面再點一次；若還是不行，請通知管理員，先不要收款，避免重複收款。"
        : "原單已作廢，可以重新結帳。請確認金額與付款方式後再按確認收款，會產生新收據。"
      : null);

  useEffect(() => {
    if (commerceRemoteRead) return;
    if (item.kind !== "appointment" || item.paid) return;
    if (!item.appointmentId) return;
    try {
      if (preselectedPackageId) {
        if (liveDraft?.packageRedemption?.customerPackageId === preselectedPackageId) {
          return;
        }
        applyPostTreatmentCheckoutIntent({
          organizationId,
          appointmentId: item.appointmentId,
          createdByStaffId: staffId,
          treatmentId: treatmentId ?? undefined,
          customerPackageId: preselectedPackageId,
        });
        return;
      }
      if (liveDraft?.id) return;
      if (getOpenDraftForAppointment(organizationId, item.appointmentId)) return;
      createCheckoutFromAppointment(organizationId, {
        appointmentId: item.appointmentId,
        createdByStaffId: staffId,
        treatmentId: treatmentId ?? undefined,
      });
    } catch {
      /* catalog preview remains until a draft can be created */
    }
  }, [
    item.kind,
    item.paid,
    item.appointmentId,
    liveDraft?.id,
    liveDraft?.packageRedemption?.customerPackageId,
    organizationId,
    preselectedPackageId,
    staffId,
    treatmentId,
    commerceRemoteRead,
  ]);

  const [walletActionSlot, setWalletActionSlot] = useState<HTMLDivElement | null>(null);
  const [tab, setTab] = useState<PanelTab>("consume");
  const [voucherSelection,setVoucherSelection]=useState<{key:string;ids:string[]}>({key:"",ids:[]});
  const voucherKey=JSON.stringify([organizationId,liveDraft?.id,item.customerId]);
  const selectedVouchers=voucherSelection.key===voucherKey?voucherSelection.ids:[];
  const formalDraftKey = liveDraft ? `${liveDraft.id}:${liveDraft.updatedAt}` : "";
  const formalDraftId = liveDraft?.id;
  const [formalQuote, setFormalQuote] = useState<{ key: string; data: FormalQuote } | null>(null);
  const [formalSelection, setFormalSelection] = useState<{ key: string; awards: Record<string, string> } | null>(null);
  useEffect(() => {
    if (!formalDraftId || !commerceRemoteWrite || readOnly) return;
    const controller = new AbortController();
    void fetch("/api/staff/commerce/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "course_bag_quote", draftId: formalDraftId }),
      signal: controller.signal,
    }).then(async response => {
      if (!response.ok) return;
      const data = await response.json();
      if (data.available && !controller.signal.aborted)
        setFormalQuote({ key: formalDraftKey, data });
    }).catch(() => {});
    return () => controller.abort();
  }, [formalDraftId, formalDraftKey, commerceRemoteWrite, readOnly]);

  const quote = formalQuote?.key === formalDraftKey ? formalQuote.data : null;
  const awardSelections = formalSelection?.key === formalDraftKey ? formalSelection.awards : {};
  const formalDiscount = quote?.courses.reduce((sum, course) => {
    const award = course.awards.find(option => formalAwardKey(option) === awardSelections[course.id]);
    return sum + (award ? course.regular - award.price : 0);
  }, 0) ?? 0;
  const hasFormalSelection = Object.values(awardSelections).some(Boolean);
  const limitedFormalDraft = hasFormalSelection ? quote : null;
  const formalRequest = useRef<{draftId:string;checkoutId:string} | null>(null);

  const [error, setError] = useState("");
  useEffect(() => {
    const onConfirmationOutcome = (event: Event) => {
      const message = (event as CustomEvent<{ message?: string }>).detail?.message;
      if (message) setError(message);
    };
    window.addEventListener("customer-confirmation-outcome", onConfirmationOutcome);
    return () =>
      window.removeEventListener("customer-confirmation-outcome", onConfirmationOutcome);
  }, []);
  const [addOpen, setAddOpen] = useState(false);
  const [changeServiceOpen, setChangeServiceOpen] = useState(false);
  const [changeServiceOptions, setChangeServiceOptions] = useState<ChangeServiceOption[] | null>(null);
  const [changeServiceQuery, setChangeServiceQuery] = useState("");
  const [changeServiceSelected, setChangeServiceSelected] = useState("");
  const [changeServiceBusy, setChangeServiceBusy] = useState(false);
  const [changeServiceMessage, setChangeServiceMessage] = useState("");
  const changeServiceDraftId = liveDraft?.id ?? "";
  useEffect(() => {
    // 換一張結帳單就重載課程清單，避免用到上一位美容師的資格清單。
    setChangeServiceOpen(false);
    setChangeServiceOptions(null);
    setChangeServiceSelected("");
    setChangeServiceQuery("");
    setChangeServiceMessage("");
  }, [changeServiceDraftId]);
  const [discountType, setDiscountType] = useState<DiscountType>("ORDER_FIXED");
  const [discountValue, setDiscountValue] = useState("");
  const [mixedOpen, setMixedOpen] = useState(false);
  const [mixedCash, setMixedCash] = useState("");
  const [mixedCard, setMixedCard] = useState("");
  const [mixedTransfer, setMixedTransfer] = useState("");
  const [mixedOther, setMixedOther] = useState("");
  const [mixedStored, setMixedStored] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // 訂單備註：只記這一單，存在第一筆付款的 note（草稿→交易付款快照既有欄位）。
  const [orderNoteState, setOrderNoteState] = useState<{ key: string; value: string }>({ key: "", value: "" });
  const savedOrderNote = liveDraft?.payments.find((payment) => payment.note?.trim())?.note ?? "";
  const orderNote = orderNoteState.key === (liveDraft?.id ?? "") ? orderNoteState.value : savedOrderNote;
  const [walletNonce, setWalletNonce] = useState(0);
  const [remoteWallet, setRemoteWallet] = useState<RemoteStoredValueWallet>({
    status: "idle",
  });

  useEffect(() => {
    if (!commerceRemoteWrite || !item.customerId) return undefined;
    const controller = new AbortController();
    setRemoteWallet({ status: "loading" });
    const params = new URLSearchParams({
      organizationId, scope:"general", activityLots:"1",
      customerId: item.customerId,
    });
    void fetch(`/api/staff/stored-value/balance?${params.toString()}`, {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        setRemoteWallet(remoteStoredValueWalletFromBalanceResponse(response.status, body));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setRemoteWallet({ status: "unavailable" });
      });
    return () => controller.abort();
  }, [commerceRemoteWrite, item.customerId, organizationId, walletNonce]);

  const membership = item.membership;
  const membershipText = customer
    ? MEMBERSHIP_LABEL[customer.membership]
    : membership?.id === "vip"
      ? "VIP會員"
      : membership?.id === "new"
        ? "新客"
        : null;
  const visitLabel = checkoutVisitCountLabel(customer?.totalVisits);
  const profileHref = item.customerId ? `/staff/customers/${item.customerId}` : "";

  const services = useMemo(() => {
    void commerceRev;
    if (commerceRemoteWrite) return [];
    return getServicesForOrganization(organizationId);
  }, [commerceRev, commerceRemoteWrite, organizationId]);
  const svBalance = commerceRemoteWrite
    ? remoteWallet.status === "active"
      ? remoteWallet.balanceMinor
      : 0
    : !item.customerId
      ? 0
      : getCustomerStoredValueBalance(organizationId, item.customerId);
  const remoteStoredLabel = remoteStoredValueStatusLabel(remoteWallet);
  const primaryService =
    liveDraft?.items.find((row) => row.type === "SERVICE") ?? null;
  const usablePackages =
    commerceRemoteWrite || readOnly || !primaryService?.referenceId
      ? []
      : listUsablePackagesForService(
          organizationId,
          liveDraft!.customerId,
          primaryService.referenceId,
        );
  const [remotePackages, setRemotePackages] = useState<Array<{id:string;name:string;remaining:number}>>([]);
  const [remotePackageError, setRemotePackageError] = useState("");
  const [selectedRemotePackageId, setSelectedRemotePackageId] = useState<string | null>(null);
  const [redemptionRequestId, setRedemptionRequestId] = useState<string | null>(null);
  const primaryServiceAppId = primaryService?.referenceId ?? "";
  const checkoutCustomerId = item.customerId || liveDraft?.customerId || "";
  useEffect(() => {
    if (readOnly || !checkoutCustomerId || !primaryServiceAppId) {
      setRemotePackages([]);
      return;
    }
    const controller = new AbortController();
    setRemotePackages([]);
    setSelectedRemotePackageId(null);
    setRedemptionRequestId(null);
    setRemotePackageError("");
    const params = new URLSearchParams({organizationId,customerId:checkoutCustomerId,serviceId:primaryServiceAppId});
    void fetch(`/api/staff/packages/usable?${params.toString()}`,{credentials:"same-origin",cache:"no-store",signal:controller.signal})
      .then(async r => {
        const data = await r.json();
        if (!r.ok) throw new Error(typeof data?.error === "string" ? data.error : "套票查詢失敗");
        if (!controller.signal.aborted) setRemotePackages(Array.isArray(data?.packages) ? data.packages : []);
      })
      .catch((error:unknown) => {
        if (!controller.signal.aborted) setRemotePackageError(error instanceof Error ? error.message : "套票查詢失敗");
      });
    return () => controller.abort();
  },[commerceRemoteWrite,readOnly,checkoutCustomerId,primaryServiceAppId,organizationId]);
  const selectedUsable = usablePackages.find(
    (pkg) => pkg.id === liveDraft?.packageRedemption?.customerPackageId,
  );
  const redemptionSummary =
    liveDraft?.packageRedemption
      ? buildPackageRedemptionSummary({
          draft: liveDraft,
          serviceName: primaryService?.nameSnapshot || item.serviceName,
          packageName: selectedUsable?.nameSnapshot ?? "套票",
          currentRemaining: selectedUsable?.usableBalance ?? 0,
        })
      : null;

  const lineItems = readOnly && transaction ? transaction.items : liveDraft?.items ?? [];
  const subtotal = readOnly && transaction ? transaction.subtotal : liveDraft?.subtotal ?? item.amountMinor ?? 0;
  const discountTotal =
    readOnly && transaction ? transaction.discountTotal : liveDraft?.discountTotal ?? 0;
  const total = readOnly && transaction ? transaction.total : liveDraft?.total ?? item.amountMinor ?? 0;
  const payments = readOnly && transaction ? transaction.payments : liveDraft?.payments ?? [];
  const remaining = readOnly ? 0 : checkoutRemainingDue(total, liveDraft?.payments ?? []);
  const packageDiscount = packageRedemptionDiscountMinor(liveDraft);
  const promoDiscount = promotionDiscountMinor(liveDraft);
  const svPaid = storedValuePaymentMinor(liveDraft?.payments ?? []);
  const canConfirm =
    !readOnly &&
    canConfirmCheckoutPayment({
      itemCount: liveDraft?.items.length ?? 0,
      total,
      payments: liveDraft?.payments ?? [],
    });

  const [pendingVoucher,setPendingVoucher]=useState<{draftId:string;transactionId:string;tickets:string[]}|null>(null);
  const [ticketChoice,setTicketChoice]=useState<CheckoutTicketChoice|null>(null);
  // 「用這張票買堂數」選好時，最下方主按鈕改成購買確認（票券框內不再有第二顆確認按鈕）。
  const [coursePurchaseAction,setCoursePurchaseAction]=useState<CheckoutCoursePurchaseAction|null>(null);
  const coursePurchaseSubmitRef=useRef<((options?:CheckoutCoursePurchaseSubmitOptions)=>Promise<boolean>)|null>(null);
  const [ticketPurchaseFeedback,setTicketPurchaseFeedback]=useState("");
  const [combinedPaymentMethod,setCombinedPaymentMethod]=useState<PaymentMethod|null>(null);
  const [pendingCoursePurchase,setPendingCoursePurchase]=useState<{transactionId:string;transactionNumber:string;quantity:number;total:number;combinedTotal:number;paymentMethod:string}|null>(null);
  const [ticketAppliedKey,setTicketAppliedKey]=useState("");
  const [trialStatus,setTrialStatus]=useState<TrialPriceStatus|null>(null);
  const trialApplied = Boolean(trialStatus?.applied);
  const trialBlockedReason =
    ticketChoice || coursePurchaseAction
      ? "已選票券，取消票券後才能選體驗價。"
      : selectedVouchers.length
        ? "已選電子票券，取消後才能選體驗價。"
        : selectedRemotePackageId || liveDraft?.packageRedemption
          ? "已選套票核銷，取消套票後才能選體驗價。"
          : hasFormalSelection || activityAwardActive || componentActive || courseWalletActive
            ? "已用其他優惠，取消後才能選體驗價。"
            : "";
  const [pendingTicket,setPendingTicket]=useState<{transactionId:string;transactionNumber:string;choice:CheckoutTicketChoice;lines:{name:string;unitPrice:number;quantity:number}[]}|null>(null);
  async function finishTicketRedemption(p:{transactionId:string;transactionNumber:string;choice:CheckoutTicketChoice;lines:{name:string;unitPrice:number;quantity:number}[]}){
    const response=await fetch("/api/staff/tickets",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({
      action:"redeem",walletEntryId:p.choice.walletEntryId,customerId:checkoutCustomerId,memberPhone:p.choice.lookupPhone||item.customerPhone||customer?.phone||"",memberName:item.customerName||customer?.name||"",
      checkoutReference:p.transactionNumber,paymentConfirmed:true,lines:p.lines,
    })});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||"付款已完成，票券尚未扣堂。請重試票券核銷，勿再次付款。");
    setPendingTicket(null);
    setTicketChoice(null);
    setTicketAppliedKey("");
    onCompleted?.(p.transactionId);
  }
  const combinedCourseTotal = total + (coursePurchaseAction?.total ?? 0);
  const singlePaymentMethod = payments.length===1 ? payments[0].method : payments.length===0 && total===0 ? combinedPaymentMethod : null;
  const combinedPaymentAllowed = singlePaymentMethod!=null && ["CASH","CARD","TRANSFER","OTHER"].includes(singlePaymentMethod);
  async function submitCombinedCoursePurchase(){
    if(!liveDraft || !coursePurchaseAction || submitting || pendingCoursePurchase) return;
    if(coursePurchaseAction.setupRequired){setError("SQL 未執行，先不要收款。");return;}
    if(!coursePurchaseAction.valid){setError("請先選要買幾堂。");return;}
    if(!canConfirm){setError("請先選付款方式。");return;}
    if(!combinedPaymentAllowed || !singlePaymentMethod){setError("買堂數請選現金、刷卡、轉帳或其他（單一付款）。");return;}
    if(trialApplied){setError("已選體驗價，不能同時買堂數；請改回原價後再買。");return;}
    if(activityAwardActive || componentActive || courseWalletActive || selectedVouchers.length || selectedRemotePackageId || limitedFormalDraft){setError("已用其他優惠，取消後才能買堂數。");return;}
    const quantity=coursePurchaseAction.quantity;
    const purchaseTotal=coursePurchaseAction.total;
    const combinedTotal=total+purchaseTotal;
    if(!window.confirm(`確認收款 ${formatTwd(combinedTotal)}？今天療程 ${formatTwd(total)} + 買 ${quantity} 堂 ${formatTwd(purchaseTotal)}。`)) return;
    setSubmitting(true); setError("");
    try{
      const draftWithNote=await saveOrderNoteIfNeeded(liveDraft);
      const bundle=await submitCommerceRemoteSettle({draftId:draftWithNote.id,expectedUpdatedAt:draftWithNote.updatedAt});
      setEditedRemoteDraft(bundle.draft);
      setWalletNonce((nonce)=>nonce+1);
      if(!bundle.transaction) throw new Error("療程結帳待確認，勿再收款。請查交易紀錄。");
      const pending={transactionId:bundle.transaction.id,transactionNumber:bundle.transaction.transactionNumber,quantity,total:purchaseTotal,combinedTotal,paymentMethod:singlePaymentMethod};
      const credited=await coursePurchaseSubmitRef.current?.({checkoutReference:pending.transactionNumber,paymentMethod:singlePaymentMethod,skipConfirm:true});
      if(credited){
        setPendingCoursePurchase(null);
        setTicketPurchaseFeedback(`已收款 ${formatTwd(combinedTotal)} · 買 ${quantity} 堂入帳`);
        onCompleted?.(pending.transactionId);
      }else{
        setPendingCoursePurchase(pending);
        setTicketPurchaseFeedback(`已收款 ${formatTwd(combinedTotal)} · 堂數未入帳，請重試，勿再收款`);
      }
    }catch(err:unknown){
      setError(toCommerceUserMessage(err));
    }finally{setSubmitting(false);}
  }
  async function retryCoursePurchaseCredit(){
    if(!pendingCoursePurchase || submitting) return;
    setSubmitting(true); setError("");
    try{
      const credited=await coursePurchaseSubmitRef.current?.({checkoutReference:pendingCoursePurchase.transactionNumber,paymentMethod:pendingCoursePurchase.paymentMethod,skipConfirm:true});
      if(credited){
        const done=pendingCoursePurchase;
        setPendingCoursePurchase(null);
        setTicketPurchaseFeedback(`已收款 ${formatTwd(done.combinedTotal)} · 買 ${done.quantity} 堂入帳`);
        onCompleted?.(done.transactionId);
      }else{
        setTicketPurchaseFeedback(`已收款 ${formatTwd(pendingCoursePurchase.combinedTotal)} · 堂數未入帳，請重試，勿再收款`);
      }
    }finally{setSubmitting(false);}
  }
  useEffect(()=>{
    if(!commerceRemoteWrite || !liveDraft?.id)return;
    const controller=new AbortController();
    const draftId=liveDraft.id;
    const params=new URLSearchParams({organizationId,draftId,recovery:"1"});
    void fetch("/api/staff/commerce/vouchers?"+params,{credentials:"same-origin",cache:"no-store",signal:controller.signal})
      .then(async response=>{if(!response.ok)return;const data=await response.json();if(!controller.signal.aborted && data.pending?.draftId===draftId)setPendingVoucher(data.pending);})
      .catch(()=>{});
    return ()=>controller.abort();
  },[organizationId,liveDraft?.id,commerceRemoteWrite]);
  async function finishVoucherRedemption(p:{draftId:string;transactionId:string;tickets:string[]}){
    const params=new URLSearchParams({organizationId,draftId:p.draftId});
    const response=await fetch("/api/staff/commerce/vouchers?"+params,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({tickets:p.tickets})});
    if(!response.ok)throw new Error("付款已完成，票券尚未核銷。請重試票券核銷，勿再次付款。");
    setPendingVoucher(null);
    onCompleted?.(p.transactionId);
  }
  const bookedAddonLines = liveDraft?.items.filter(x=>x.type==="CUSTOM" && x.referenceId?.startsWith("booking-addon:")) ?? [];
  const bookedAddonTotal = bookedAddonLines.reduce((sum,x)=>sum+x.lineTotal,0);
  const [addonTender,setAddonTender]=useState<"CASH"|"CARD"|"TRANSFER"|"STORED_VALUE"|"MIXED">("CASH");
  const [addonWalletAmount,setAddonWalletAmount]=useState("");
  async function redeemSelectedRemotePackage() {
    if (trialApplied) { setError("已選體驗價，不能同時用套票；請改回原價後再核銷。"); return; }
    if (!commerceRemoteWrite || !liveDraft || !selectedRemotePackageId ||
        !primaryServiceAppId || !checkoutCustomerId || submitting) return;
    if (liveDraft.items.length !== 1+bookedAddonLines.length || liveDraft.items[0]?.type !== "SERVICE" ||
        liveDraft.items[0]?.quantity !== 1 ||
        liveDraft.discounts.length !== 0) {
      setError("套票核銷只支援單一指定療程，請先移除其他商品及折扣");
      return;
    }
    const walletPart=Number(addonWalletAmount);
    if(bookedAddonTotal>0 && addonTender==="MIXED" && (!Number.isSafeInteger(walletPart)||walletPart<=0||walletPart>=bookedAddonTotal)){setError("請輸入有效的儲值金付款金額");return;}
    const addonPayments=addonTender==="MIXED"?[{method:"STORED_VALUE",amount:walletPart},{method:"CASH",amount:bookedAddonTotal-walletPart}]:[{method:addonTender,amount:bookedAddonTotal}];
    if(bookedAddonTotal>0 && selectedVouchers.length){setError("套票加購暫不支援同時核銷票券");return;}
    // Redemption creates its own finance draft. Payments on the
    // existing appointment draft are not sent, altered, or charged here.
    setSubmitting(true);
    setError("");
    // Reuse the same idempotency key for retries after an uncertain response.
    const checkoutAppId = redemptionRequestId ??
      `redemption:${crypto.randomUUID().replace(/-/g, "")}`;
    setRedemptionRequestId(checkoutAppId);
    const confirmAlreadySettled = async () => {
      const response = await fetch("/api/staff/packages/settled-appointments?organizationId="+encodeURIComponent(organizationId), {cache:"no-store",credentials:"same-origin"});
      if (!response.ok) throw new Error("無法確認既有核銷狀態，請稍後再試");
      const result = await response.json();
      if (!Array.isArray(result.completed)) throw new Error("無法確認既有核銷狀態");
      return result.completed.some((row:{appointmentId:string})=>row.appointmentId===item.appointmentId);
    };
    try {
      if (await confirmAlreadySettled()) { window.location.assign("/staff/today"); return; }
      const send = async (path: string, payload: Record<string,unknown>) => {
        const response = await fetch(path, {
          method:"POST",credentials:"same-origin",cache:"no-store",
          headers:{"Content-Type":"application/json"},
          body:JSON.stringify(payload),
        });
        const result: unknown = await response.json().catch(()=>null);
        const data = result && typeof result === "object" ? result as Record<string,unknown> : {};
        if (!response.ok) throw new Error(typeof data.error==="string" ? data.error : "套票核銷失敗");
        return data;
      };
      const prepared = await send("/api/staff/packages/redeem-prepare", {
        organizationId,locationId:liveDraft.locationId,customerId:checkoutCustomerId,
        customerPackageAppId:selectedRemotePackageId,serviceAppId:primaryServiceAppId,
        checkoutAppId,
        ...(bookedAddonTotal>0?{appointmentAppId:item.appointmentId,addonPayments}:{}),
      });
      const draft = prepared.draft && typeof prepared.draft === "object"
        ? prepared.draft as Record<string,unknown> : null;
      if (!draft || typeof draft.expectedUpdatedAt !== "string" ||
          draft.status !== "OPEN") throw new Error("核銷結帳單狀態不正確，請重新確認");
      const settled = await send("/api/staff/packages/redeem-transaction", {
        organizationId,checkoutAppId,expectedUpdatedAt:draft.expectedUpdatedAt,
        customerPackageAppId:selectedRemotePackageId,serviceAppId:primaryServiceAppId,
        appointmentAppId:item.appointmentId,
        ...(selectedVouchers.length?{voucherTickets:selectedVouchers}:{}),
      });
      setSelectedRemotePackageId(null);
      setRedemptionRequestId(null);
      setWalletNonce(n=>n+1);
      // The canonical transaction belongs to the finance checkout, not the
      // local booking draft. Refresh instead of passing a misleading ID.
      if (settled.appointmentLinkPending || !(await confirmAlreadySettled())) throw new Error("核銷狀態待確認，請勿重複扣堂");
      window.location.assign("/staff/today");
    } catch(err:unknown) {
      try { if (await confirmAlreadySettled()) { window.location.assign("/staff/today"); return; } } catch { /* preserve original error */ }
      setError(toCommerceUserMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const notes = [
    ...(customer?.lastServiceNotes ?? []),
    ...(item.appointment?.notes ?? []),
    item.appointment?.customerNote,
    item.appointment?.internalNote,
  ].filter((row): row is string => Boolean(row && row.trim()));

  function run(action: () => void) {
    try {
      action();
      setError("");
    } catch (err) {
      setError(toCommerceUserMessage(err));
    }
  }

  const [paymentSaving, setPaymentSaving] = useState(0);
  async function persistRemotePayments(
    payments: Array<{ method: PaymentMethod; amount: number }>,
  ) {
    if (!liveDraft) return;
    setPaymentSaving((count) => count + 1);
    try {
      const next = await submitCommerceRemoteSaveDraft({
        draftId: liveDraft.id,
        expectedUpdatedAt: liveDraft.updatedAt,
        payments: payments.map((payment, index) => ({
          id: "",
          method: payment.method,
          amount: payment.amount,
          note: index === 0 ? orderNote.trim() || undefined : undefined,
        })),
        discounts: liveDraft.discounts,
      });
      setEditedRemoteDraft(next.draft);
      return next.draft;
    } finally {
      setPaymentSaving((count) => Math.max(0, count - 1));
    }
  }

  async function persistRemoteDiscounts(
    discounts: CheckoutDraft["discounts"],
  ) {
    if (!liveDraft) return;
    const next = await submitCommerceRemoteSaveDraft({
      draftId: liveDraft.id,
      expectedUpdatedAt: liveDraft.updatedAt,
      payments: liveDraft.payments,
      discounts,
    });
    setEditedRemoteDraft(next.draft);
    return next.draft;
  }

  // 確認收款前把訂單備註寫進草稿第一筆付款；存不進去就擋下收款（fail-closed），
  // 不要收了錢才發現備註沒存到。備註留空且原本也沒備註時不做任何事。
  async function saveOrderNoteIfNeeded(draft: CheckoutDraft): Promise<CheckoutDraft> {
    const note = orderNote.trim();
    const saved = draft.payments.find((payment) => payment.note?.trim())?.note?.trim() ?? "";
    if (note === saved) return draft;
    if (!draft.payments.length) {
      throw new Error("訂單備註需要先選付款方式才能儲存，請先選付款方式再確認收款。");
    }
    const next = await submitCommerceRemoteSaveDraft({
      draftId: draft.id,
      expectedUpdatedAt: draft.updatedAt,
      payments: draft.payments.map((payment, index) => ({
        ...payment,
        note: index === 0 ? note || undefined : undefined,
      })),
      discounts: draft.discounts,
    });
    const stored = next.draft.payments.find((payment) => payment.note?.trim())?.note?.trim() ?? "";
    if (stored !== note) {
      throw new Error("訂單備註儲存失敗，尚未收款，請重新整理後再試。");
    }
    setEditedRemoteDraft(next.draft);
    return next.draft;
  }

  const changeServiceEligibility = checkoutChangeServiceEligibility(liveDraft);
  const canChangeService =
    commerceRemoteWrite && !readOnly && changeServiceEligibility.ok;

  async function openChangeService() {
    if (!liveDraft || changeServiceBusy) return;
    setChangeServiceOpen(true);
    setChangeServiceMessage("");
    setChangeServiceSelected("");
    setChangeServiceQuery("");
    if (changeServiceOptions) return;
    setChangeServiceBusy(true);
    try {
      setChangeServiceOptions(await fetchCommerceChangeServices(liveDraft.id));
    } catch (err: unknown) {
      setChangeServiceMessage(
        err instanceof Error ? err.message : "課程清單載入失敗，請稍後再試",
      );
    } finally {
      setChangeServiceBusy(false);
    }
  }

  async function submitChangeService() {
    if (!liveDraft || !changeServiceSelected || changeServiceBusy) return;
    const chosen = changeServiceOptions?.find(
      (option) => option.id === changeServiceSelected,
    );
    setChangeServiceBusy(true);
    setChangeServiceMessage("");
    try {
      const bundle = await submitCommerceRemoteChangeService({
        draftId: liveDraft.id,
        expectedUpdatedAt: liveDraft.updatedAt,
        serviceId: changeServiceSelected,
      });
      setEditedRemoteDraft(bundle.draft);
      // 價格已變：舊折扣／付款／票券與套票選擇全部作廢，重新確認。
      setTicketChoice(null);
      setTicketAppliedKey("");
      setTrialStatus(null);
      setVoucherSelection({ key: "", ids: [] });
      setSelectedRemotePackageId(null);
      setDiscountValue("");
      setMixedCash("");
      setMixedCard("");
      setMixedTransfer("");
      setMixedOther("");
      setMixedStored("");
      setError("");
      setChangeServiceOpen(false);
      setChangeServiceMessage(
        `已換成${chosen ? `「${chosen.name}」` : "新課程"}，請重新確認金額與付款方式。`,
      );
    } catch (err: unknown) {
      setChangeServiceMessage(toCommerceUserMessage(err));
    } finally {
      setChangeServiceBusy(false);
    }
  }

  function applySinglePayment(method: PaymentMethod) {
    if (!liveDraft || readOnly) return;
    setCombinedPaymentMethod(method);
    if (commerceRemoteWrite && REMOTE_DISABLED_PAYMENT_METHODS.includes(method)) {
      setError("此付款方式目前尚未開放");
      return;
    }
    if (commerceRemoteWrite && method === "STORED_VALUE" && total > 0) {
      const blocked = remoteStoredValueBlockReason(remoteWallet, total);
      if (blocked) {
        setError(blocked);
        return;
      }
    }
    if (total === 0) {
      if (commerceRemoteWrite) {
        void persistRemotePayments([]).then(
          () => setError(""),
          (err: unknown) => setError(toCommerceUserMessage(err)),
        );
        return;
      }
      run(() => setCheckoutPayments(organizationId, liveDraft.id, []));
      return;
    }
    if (commerceRemoteWrite) {
      void persistRemotePayments([{ method, amount: total }]).then(
        () => setError(""),
        (err: unknown) => setError(toCommerceUserMessage(err)),
      );
      return;
    }
    run(() =>
      setCheckoutPayments(organizationId, liveDraft.id, [{ method, amount: total }]),
    );
  }

  function applyMixedPayments() {
    if (!liveDraft || readOnly) return;
    const cash = parseMoneyInput(mixedCash) ?? 0;
    const card = parseMoneyInput(mixedCard) ?? 0;
    const transfer = parseMoneyInput(mixedTransfer) ?? 0;
    const other = parseMoneyInput(mixedOther) ?? 0;
    const stored = parseMoneyInput(mixedStored) ?? 0;
    if (commerceRemoteWrite && stored > 0) {
      const blocked = remoteStoredValueBlockReason(remoteWallet, stored);
      if (blocked) {
        setError(blocked);
        return;
      }
    }
    const leftover = mixedPaymentRemaining(total, {
      CASH: cash,
      CARD: card,
      TRANSFER: transfer,
      OTHER: other,
      STORED_VALUE: stored,
    });
    if (leftover !== 0) {
      setError(`混合付款剩餘 ${formatTwd(Math.abs(leftover))}，須恰好等於本次應收`);
      return;
    }
    const next: Array<{ method: PaymentMethod; amount: number }> = [];
    if (cash > 0) next.push({ method: "CASH", amount: cash });
    if (card > 0) next.push({ method: "CARD", amount: card });
    if (transfer > 0) next.push({ method: "TRANSFER", amount: transfer });
    if (other > 0) next.push({ method: "OTHER", amount: other });
    if (stored > 0) next.push({ method: "STORED_VALUE", amount: stored });
    if (commerceRemoteWrite) {
      void persistRemotePayments(next).then(
        () => setError(""),
        (err: unknown) => setError(toCommerceUserMessage(err)),
      );
      return;
    }
    run(() => setCheckoutPayments(organizationId, liveDraft.id, next));
  }

  const selectedMethods = new Set(payments.map((row) => row.method));

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-40 bg-text/25 min-[1200px]:hidden"
        aria-label="關閉結帳面板"
        onClick={onClose}
      />
      <aside
        data-checkout-panel
        data-checkout-panel-width={CHECKOUT_PANEL_WIDTH_PX}
        role="dialog"
        aria-modal="true"
        aria-label={`${item.customerName}的結帳`}
        className={cn(
          "z-50 flex w-full flex-col overflow-hidden border border-border bg-surface",
          "fixed inset-x-0 bottom-0 max-h-[92vh] rounded-t-3xl shadow-[0_-4px_24px_rgba(48,43,43,0.08)]",
          "min-[1200px]:relative min-[1200px]:inset-auto min-[1200px]:z-10 min-[1200px]:sticky min-[1200px]:top-6 min-[1200px]:h-auto min-[1200px]:max-h-[calc(100dvh-3rem)] min-[1200px]:w-[400px] min-[1200px]:min-w-[400px] min-[1200px]:shrink-0 min-[1200px]:rounded-2xl min-[1200px]:shadow-none",
        )}
      >
        <div className="flex shrink-0 items-center justify-between px-5 pt-3.5 pb-2">
          <h2 className="text-[16px] font-semibold text-text">結帳</h2>
          <button
            type="button"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-secondary-text hover:bg-primary-light/50"
            aria-label="關閉"
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex shrink-0 items-start gap-3 px-5 pb-3">
            <div
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/12 text-[15px] font-semibold text-primary"
              aria-hidden
            >
              {item.customerInitials}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-[16px] font-semibold text-text">{item.customerName}</p>
                {membership ? (
                  <Badge
                    tone={membership.id === "vip" ? "vip" : "new"}
                    className="px-1.5 py-px text-[10px]"
                  >
                    {membership.id === "vip" ? (
                      <Crown className="mr-0.5 h-2.5 w-2.5" aria-hidden />
                    ) : null}
                    {membership.label}
                  </Badge>
                ) : null}
              </div>
              {membershipText ? (
                <p className="mt-0.5 text-[12px] text-[#6E6666]">{membershipText}</p>
              ) : null}
              {item.customerPhone ? (
                <p className="text-[12px] text-[#6E6666]">{item.customerPhone}</p>
              ) : null}
              {visitLabel ? (
                <p className="text-[12px] text-[#6E6666]">{visitLabel}</p>
              ) : null}
              {profileHref ? (
                <Link
                  href={profileHref}
                  className="mt-1 inline-block text-[12px] font-medium text-primary"
                >
                  查看客戶資料
                </Link>
              ) : null}
            </div>
          </div>

          <div className="mx-5 mb-3 flex rounded-full bg-[#F6F1EE] p-1">
            {TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setTab(entry.id)}
                aria-pressed={tab === entry.id}
                className={cn(
                  "h-8 min-h-8 flex-1 rounded-full text-[12px] font-medium",
                  tab === entry.id
                    ? "bg-surface text-text shadow-sm"
                    : "text-secondary-text",
                )}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className="px-5 pb-4">
            {tab === "consume" ? (
              <div className="space-y-3">
                {commerceRemoteWrite && !readOnly && item.appointmentId && !liveDraft && <OnsiteServiceAdjustment appointmentId={item.appointmentId}/>}
                {lineItems.length === 0 && item.kind === "appointment" ? (
                  <div className="rounded-xl border border-border/80 bg-[#FBF8F6] px-3 py-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium text-text">
                          {item.serviceName}
                        </p>
                        <p className="mt-0.5 text-[12px] text-[#6E6666]">
                          {item.durationMinutes ? `${item.durationMinutes} 分鐘` : "服務"}
                          {item.staffName ? ` · ${item.staffName}` : ""}
                        </p>
                      </div>
                      <p className="shrink-0 text-[14px] font-semibold tabular-nums text-text">
                        {item.amountMinor == null ? "—" : formatTwd(item.amountMinor)}
                      </p>
                    </div>
                  </div>
                ) : lineItems.length === 0 ? (
                  <p className="text-[13px] text-secondary-text">
                    尚未加入服務或商品。可從下方加購。
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {lineItems.map((row) => (
                      <li
                        key={row.id}
                        className="rounded-xl border border-border/80 bg-[#FBF8F6] px-3 py-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[14px] font-medium text-text">
                              {row.nameSnapshot}
                            </p>
                            <p className="mt-0.5 text-[12px] text-[#6E6666]">
                              {CHECKOUT_ITEM_TYPE_LABEL[row.type] ?? row.type}
                              {row.type === "SERVICE" && item.durationMinutes
                                ? ` · ${item.durationMinutes} 分鐘`
                                : null}
                              {item.staffName && row.type === "SERVICE"
                                ? ` · ${item.staffName}`
                                : null}
                              {` · ×${row.quantity}`}
                            </p>
                          </div>
                          <p className="shrink-0 text-[14px] font-semibold tabular-nums text-text">
                            {formatTwd(row.lineTotal)}
                          </p>
                        </div>
                        {!readOnly && liveDraft && !commerceRemoteWrite ? (
                          <div className="mt-2 flex items-center justify-end gap-1">
                            {row.type === "PRODUCT" ? (
                              <>
                                <button
                                  type="button"
                                  className="inline-flex h-8 min-w-8 items-center justify-center rounded-lg border border-border text-sm"
                                  aria-label="減少數量"
                                  onClick={() =>
                                    run(() => {
                                      if (row.quantity <= 1) {
                                        removeCheckoutItem(
                                          organizationId,
                                          liveDraft.id,
                                          row.id,
                                        );
                                      } else {
                                        updateCheckoutItemQuantity(
                                          organizationId,
                                          liveDraft.id,
                                          row.id,
                                          row.quantity - 1,
                                        );
                                      }
                                    })
                                  }
                                >
                                  −
                                </button>
                                <span className="min-w-6 text-center text-[13px] tabular-nums">
                                  {row.quantity}
                                </span>
                                <button
                                  type="button"
                                  className="inline-flex h-8 min-w-8 items-center justify-center rounded-lg border border-border text-sm"
                                  aria-label="增加數量"
                                  onClick={() =>
                                    run(() =>
                                      updateCheckoutItemQuantity(
                                        organizationId,
                                        liveDraft.id,
                                        row.id,
                                        row.quantity + 1,
                                      ),
                                    )
                                  }
                                >
                                  +
                                </button>
                              </>
                            ) : null}
                            <button
                              type="button"
                              className="ml-1 h-8 rounded-lg px-2 text-[12px] text-secondary-text hover:bg-primary-light/50"
                              onClick={() =>
                                run(() =>
                                  removeCheckoutItem(
                                    organizationId,
                                    liveDraft.id,
                                    row.id,
                                  ),
                                )
                              }
                            >
                              移除
                            </button>
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}

                {canChangeService ? (
                  <div className="rounded-xl border border-border px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[12px] font-medium text-secondary-text">
                        課程品項
                      </p>
                      <button
                        type="button"
                        disabled={changeServiceBusy}
                        className="h-9 min-h-9 rounded-xl border border-[#7a1f2b] px-3 text-[13px] font-semibold text-[#7a1f2b] disabled:opacity-50"
                        onClick={() => {
                          if (changeServiceOpen) {
                            setChangeServiceOpen(false);
                          } else {
                            void openChangeService();
                          }
                        }}
                      >
                        {changeServiceOpen ? "收合" : "換課程"}
                      </button>
                    </div>
                    {changeServiceOpen ? (
                      <div className="mt-2 space-y-2">
                        <input
                          className="h-10 w-full rounded-xl border border-border px-3 text-[13px]"
                          value={changeServiceQuery}
                          onChange={(event) => setChangeServiceQuery(event.target.value)}
                          placeholder="搜尋課程名稱"
                          aria-label="搜尋課程名稱"
                        />
                        {changeServiceBusy && !changeServiceOptions ? (
                          <p className="text-[13px] text-secondary-text">課程載入中…</p>
                        ) : changeServiceOptions ? (
                          <div className="max-h-56 space-y-1 overflow-y-auto">
                            {filterChangeServiceOptions(
                              changeServiceOptions,
                              changeServiceQuery,
                            ).map((option) => {
                              const isCurrent =
                                option.appId === primaryService?.referenceId ||
                                option.id === primaryService?.referenceId;
                              const selected = changeServiceSelected === option.id;
                              return (
                                <button
                                  key={option.id}
                                  type="button"
                                  disabled={changeServiceBusy || isCurrent}
                                  aria-pressed={selected}
                                  className={cn(
                                    "flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-[13px] disabled:opacity-50",
                                    selected
                                      ? "border-[#7a1f2b] bg-[#7a1f2b]/5 font-semibold text-[#7a1f2b]"
                                      : "border-border text-text",
                                  )}
                                  onClick={() => setChangeServiceSelected(option.id)}
                                >
                                  <span className="min-w-0">
                                    {option.name}
                                    {isCurrent ? "（目前課程）" : ""}
                                    <span className="block text-[12px] font-normal text-secondary-text">
                                      {option.durationMinutes} 分鐘
                                    </span>
                                  </span>
                                  <span className="shrink-0 tabular-nums">
                                    {formatTwd(option.priceMinor)}
                                  </span>
                                </button>
                              );
                            })}
                            {filterChangeServiceOptions(
                              changeServiceOptions,
                              changeServiceQuery,
                            ).length === 0 ? (
                              <p className="text-[13px] text-secondary-text">
                                沒有符合的課程。
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                        <p className="text-[12px] text-secondary-text">
                          換課後金額跟著新課程，付款與折扣會清空，請重新確認。
                        </p>
                        <button
                          type="button"
                          disabled={!changeServiceSelected || changeServiceBusy}
                          className="flex h-11 w-full items-center justify-center rounded-xl bg-[#7a1f2b] text-[14px] font-semibold text-white disabled:opacity-50"
                          onClick={() => void submitChangeService()}
                        >
                          {changeServiceBusy ? "換課程中…" : "換成這堂課"}
                        </button>
                      </div>
                    ) : null}
                    {changeServiceMessage ? (
                      <p role="status" className="mt-2 text-[13px] text-[#7a1f2b]">
                        {changeServiceMessage}
                      </p>
                    ) : null}
                  </div>
                ) : commerceRemoteWrite &&
                  !readOnly &&
                  liveDraft &&
                  !changeServiceEligibility.ok &&
                  liveDraft.items.some((row) => row.type === "SERVICE") ? (
                  <p className="text-[12px] text-secondary-text">
                    {changeServiceEligibility.reason}
                  </p>
                ) : null}

                {redemptionSummary ? (
                  <div
                    data-package-redemption-summary
                    className="rounded-xl border border-[#E8C9CB] bg-[#FBF4F3] px-3.5 py-3"
                  >
                    <p className="text-[12px] font-medium text-secondary-text">套票折抵</p>
                    <dl className="mt-2 space-y-1.5 text-[13px]">
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">本次服務</dt>
                        <dd className="min-w-0 truncate text-right font-medium text-text">
                          {redemptionSummary.serviceName}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">原價</dt>
                        <dd className="tabular-nums text-text">
                          {redemptionSummary.originalPriceLabel}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">套票折抵</dt>
                        <dd className="tabular-nums text-text">
                          {redemptionSummary.packageDiscountLabel}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3 border-t border-[#E8C9CB] pt-1.5">
                        <dt className="font-semibold text-text">本次應收</dt>
                        <dd className="font-semibold tabular-nums text-[#C56B70]">
                          {redemptionSummary.dueLabel}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3 pt-1">
                        <dt className="text-secondary-text">使用套票</dt>
                        <dd className="min-w-0 truncate text-right text-text">
                          {redemptionSummary.packageName}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">本次扣除</dt>
                        <dd className="tabular-nums text-text">
                          {redemptionSummary.sessionsUsed} 堂
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">目前剩餘</dt>
                        <dd className="tabular-nums text-text">
                          {redemptionSummary.currentRemaining} 堂
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-secondary-text">完成後剩餘</dt>
                        <dd className="tabular-nums text-text">
                          {redemptionSummary.remainingAfterSettle} 堂
                        </dd>
                      </div>
                    </dl>
                  </div>
                ) : null}

                {!readOnly && liveDraft && !commerceRemoteWrite ? (
                  <div>
                    <button
                      type="button"
                      className="flex h-10 w-full items-center justify-center rounded-xl border border-dashed border-primary/40 text-[13px] font-medium text-primary"
                      onClick={() => setAddOpen((open) => !open)}
                    >
                      ＋ 加購商品 / 服務
                    </button>
                    {addOpen ? (
                      <div className="mt-2 space-y-2 rounded-xl border border-border p-2.5">
                        <label className="block text-[12px] text-secondary-text">
                          新增服務
                          <select
                            className="mt-1 h-10 w-full rounded-xl border border-border bg-surface px-3 text-[13px]"
                            defaultValue=""
                            onChange={(event) => {
                              const id = event.target.value;
                              if (!id) return;
                              run(() =>
                                addCheckoutItem(organizationId, liveDraft.id, {
                                  type: "SERVICE",
                                  referenceId: id,
                                  name: "",
                                  unitPrice: 0,
                                }),
                              );
                              event.target.value = "";
                            }}
                          >
                            <option value="">選擇服務…</option>
                            {services
                              .filter((service) => service.isActive !== false)
                              .map((service) => (
                              <option key={service.id} value={service.id}>
                                {service.name}
                                {typeof service.priceMinor === "number"
                                  ? ` · ${formatTwd(service.priceMinor)}`
                                  : ""}
                              </option>
                            ))}
                          </select>
                        </label>
                        <p className="text-[12px] text-secondary-text">
                          商品請至商品頁單獨結帳。療程與套票暫不支援混合商品結帳。
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {!readOnly && commerceRemoteWrite && liveDraft && primaryService ? (
                  <TrialPriceSelector
                    draftId={liveDraft.id}
                    revision={`${liveDraft.updatedAt}:${primaryService.referenceId ?? ""}:${primaryService.unitPrice}`}
                    expectedUpdatedAt={liveDraft.updatedAt}
                    blockedReason={trialBlockedReason}
                    disabled={submitting}
                    onStatusChange={setTrialStatus}
                    onApplied={(draft) => {
                      setEditedRemoteDraft(draft);
                      setTicketChoice(null);
                      setTicketAppliedKey("");
                      setVoucherSelection({ key: "", ids: [] });
                      setSelectedRemotePackageId(null);
                      setDiscountValue("");
                      setMixedCash("");
                      setMixedCard("");
                      setMixedTransfer("");
                      setMixedOther("");
                      setMixedStored("");
                    }}
                    onError={setError}
                  />
                ) : null}

                {!readOnly && liveDraft ? (
                  <div className="rounded-xl border border-border px-3 py-2.5">
                    <p className="text-[12px] font-medium text-secondary-text">折扣 / 優惠</p>
                    {trialApplied ? (
                      <p className="mt-1 text-[12px] text-secondary-text">
                        已選體驗價，不能再加折扣；要加折扣請先改回原價。
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <select
                        className="h-9 rounded-xl border border-border px-2 text-[12px] disabled:opacity-50"
                        disabled={trialApplied}
                        value={discountType}
                        onChange={(event) =>
                          setDiscountType(event.target.value as DiscountType)
                        }
                        aria-label="折扣類型"
                      >
                        <option value="ORDER_FIXED">固定金額</option>
                        <option value="ORDER_PERCENTAGE">百分比（bps）</option>
                      </select>
                      <input
                        className="h-9 w-24 rounded-xl border border-border px-2 text-[13px] disabled:opacity-50"
                        disabled={trialApplied}
                        value={discountValue}
                        onChange={(event) => setDiscountValue(event.target.value)}
                        inputMode="numeric"
                        aria-label="折扣數值"
                        placeholder={discountType === "ORDER_FIXED" ? "300" : "1000"}
                      />
                      <Button
                        variant="secondary"
                        className="h-9 min-h-9 rounded-xl px-3 text-[12px]"
                        disabled={trialApplied}
                        onClick={() => {
                          if (trialApplied) { setError("已選體驗價，不能再加折扣；請先改回原價。"); return; }
                          const value = parseMoneyInput(discountValue);
                          if (value == null) {
                            setError("折扣數值無效");
                            return;
                          }
                          const nextDiscounts = [
                            {
                              id: "",
                              type: discountType,
                              value,
                              label:
                                discountType === "ORDER_FIXED"
                                  ? `折 ${formatTwd(value)}`
                                  : `${(value / 100).toFixed(0)}% off`,
                              createdByStaffId: staffId,
                            },
                          ];
                          if (commerceRemoteWrite) {
                            void persistRemoteDiscounts(nextDiscounts).then(
                              () => setError(""),
                              (err: unknown) => setError(toCommerceUserMessage(err)),
                            );
                            return;
                          }
                          run(() =>
                            setCheckoutDiscounts(organizationId, liveDraft.id, nextDiscounts),
                          );
                        }}
                      >
                        套用
                      </Button>
                      {liveDraft.discounts.length > 0 ? (
                        <Button
                          variant="ghost"
                          className="h-9 min-h-9 px-2 text-[12px]"
                          onClick={() => {
                            if (commerceRemoteWrite) {
                              void persistRemoteDiscounts([]).then(
                                () => setError(""),
                                (err: unknown) => setError(toCommerceUserMessage(err)),
                              );
                              return;
                            }
                            run(() =>
                              setCheckoutDiscounts(organizationId, liveDraft.id, []),
                            );
                          }}
                        >
                          清除
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <dl className="space-y-1.5 pt-1 text-[13px]">
                  <div className="flex justify-between">
                    <dt className="text-secondary-text">小計</dt>
                    <dd className="tabular-nums text-text">{formatTwd(subtotal)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-secondary-text">優惠折扣</dt>
                    <dd className="tabular-nums text-text">
                      −{formatTwd(readOnly ? discountTotal : promoDiscount)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-secondary-text">使用套票</dt>
                    <dd className="tabular-nums text-text">
                      −{formatTwd(packageDiscount)}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-secondary-text">使用儲值</dt>
                    <dd className="tabular-nums text-text">−{formatTwd(svPaid)}</dd>
                  </div>
                  <div className="mt-1 flex items-baseline justify-between border-t border-border pt-2">
                    <dt className="text-[13px] font-semibold text-text">本次應收</dt>
                    <dd
                      data-checkout-due
                      className="text-[22px] font-semibold tabular-nums tracking-tight text-[#C56B70]"
                    >
                      {formatTwd(total)}
                    </dd>
                  </div>
                  {coursePurchaseAction ? (
                    <>
                      <div className="flex justify-between">
                        <dt className="text-secondary-text">買 {coursePurchaseAction.quantity} 堂</dt>
                        <dd className="tabular-nums text-text">{formatTwd(coursePurchaseAction.total)}</dd>
                      </div>
                      <div className="flex items-baseline justify-between border-t border-border pt-2">
                        <dt className="text-[13px] font-semibold text-text">合計</dt>
                        <dd className="text-[22px] font-semibold tabular-nums tracking-tight text-[#C56B70]">{formatTwd(combinedCourseTotal)}</dd>
                      </div>
                    </>
                  ) : null}
                </dl>

                {!readOnly ? (
                  <div className="space-y-2">
                    <p className="text-[12px] font-medium text-secondary-text">付款方式</p>
                    <div className="flex flex-wrap gap-1.5">
                      {ACTIVE_PAYMENT_METHODS.map((method) => {
                        const packageDisabled =
                          commerceRemoteWrite &&
                          REMOTE_DISABLED_PAYMENT_METHODS.includes(method);
                        const storedDisabled =
                          commerceRemoteWrite &&
                          method === "STORED_VALUE" &&
                          remoteWallet.status !== "active" &&
                          total !== 0;
                        const remoteDisabled = packageDisabled || storedDisabled;
                        return (
                        <button
                          key={method}
                          type="button"
                          aria-pressed={selectedMethods.has(method)}
                          aria-disabled={remoteDisabled}
                          className={cn(
                            "h-9 rounded-full px-3 text-[12px] font-medium",
                            selectedMethods.has(method)
                              ? "bg-primary text-white"
                              : "bg-[#F6F1EE] text-text hover:bg-primary-light",
                            remoteDisabled && "cursor-not-allowed opacity-50",
                          )}
                          onClick={() => {
                            if (packageDisabled) {
                              setError("此付款方式目前尚未開放");
                              return;
                            }
                            if (storedDisabled) {
                              setError(remoteStoredLabel);
                              return;
                            }
                            setMixedOpen(false);
                            applySinglePayment(method);
                          }}
                        >
                          {PAYMENT_METHOD_LABEL[method]}
                          {method === "STORED_VALUE" &&
                          (commerceRemoteWrite
                            ? remoteWallet.status === "active"
                            : true)
                            ? ` ${formatTwd(svBalance)}`
                            : ""}
                        </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      className="text-[12px] font-medium text-primary"
                      aria-pressed={mixedOpen}
                      onClick={() => setMixedOpen((open) => !open)}
                    >
                      混合付款
                    </button>
                    {mixedOpen ? (
                      <div className="space-y-2 rounded-xl border border-border p-2.5">
                        <label className="flex items-center justify-between gap-2 text-[12px] text-secondary-text">
                          現金
                          <input
                            className="h-9 w-28 rounded-xl border border-border px-2 text-right text-[13px] tabular-nums"
                            value={mixedCash}
                            onChange={(event) => setMixedCash(event.target.value)}
                            inputMode="numeric"
                            aria-label="現金金額"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[12px] text-secondary-text">
                          刷卡
                          <input
                            className="h-9 w-28 rounded-xl border border-border px-2 text-right text-[13px] tabular-nums"
                            value={mixedCard}
                            onChange={(event) => setMixedCard(event.target.value)}
                            inputMode="numeric"
                            aria-label="刷卡金額"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[12px] text-secondary-text">
                          轉帳
                          <input
                            className="h-9 w-28 rounded-xl border border-border px-2 text-right text-[13px] tabular-nums"
                            value={mixedTransfer}
                            onChange={(event) => setMixedTransfer(event.target.value)}
                            inputMode="numeric"
                            aria-label="轉帳金額"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[12px] text-secondary-text">
                          其他
                          <input
                            className="h-9 w-28 rounded-xl border border-border px-2 text-right text-[13px] tabular-nums"
                            value={mixedOther}
                            onChange={(event) => setMixedOther(event.target.value)}
                            inputMode="numeric"
                            aria-label="其他金額"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-2 text-[12px] text-secondary-text">
                          儲值
                          <input
                            className="h-9 w-28 rounded-xl border border-border px-2 text-right text-[13px] tabular-nums disabled:opacity-50"
                            value={mixedStored}
                            onChange={(event) => setMixedStored(event.target.value)}
                            inputMode="numeric"
                            aria-label="儲值金額"
                            disabled={commerceRemoteWrite && remoteWallet.status !== "active"}
                          />
                        </label>
                        {commerceRemoteWrite && remoteWallet.status !== "active" ? (
                          <p className="text-[12px] text-secondary-text">{remoteStoredLabel}</p>
                        ) : null}
                        <p className="text-[12px] text-secondary-text">
                          剩餘{" "}
                          <span className="tabular-nums text-text">
                            {formatTwd(
                              Math.max(
                                0,
                                mixedPaymentRemaining(total, {
                                  CASH: parseMoneyInput(mixedCash) ?? 0,
                                  CARD: parseMoneyInput(mixedCard) ?? 0,
                                  TRANSFER: parseMoneyInput(mixedTransfer) ?? 0,
                                  OTHER: parseMoneyInput(mixedOther) ?? 0,
                                  STORED_VALUE: parseMoneyInput(mixedStored) ?? 0,
                                }),
                              ),
                            )}
                          </span>
                        </p>
                        <Button
                          variant="secondary"
                          className="h-9 min-h-9 w-full rounded-xl text-[12px]"
                          onClick={applyMixedPayments}
                        >
                          套用混合付款
                        </Button>
                      </div>
                    ) : null}
                    <p
                      className={cn(
                        "text-[12px]",
                        remaining === 0 ? "text-secondary-text" : "text-[#B07A4A]",
                      )}
                    >
                      剩餘 {formatTwd(Math.max(0, remaining))}
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-1 text-[12px] text-secondary-text">
                    {payments.map((row) => (
                      <li key={row.id} className="flex justify-between">
                        <span>{PAYMENT_METHOD_LABEL[row.method]}</span>
                        <span className="tabular-nums">{formatTwd(row.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}

            {tab === "package" ? (
              <div className="space-y-3" data-checkout-package-section>
                <div className="rounded-xl border border-border px-3 py-2.5">
                  <p className="text-[13px] font-medium text-text">套票核銷</p>
                  <p className="mt-1 text-[12px] text-secondary-text">
                    {trialApplied
                      ? "已選體驗價，不能同時用套票；請先在本次消費改回原價。"
                      : "可使用下方套票折抵本次服務"}
                  </p>
                </div>
                {commerceRemoteWrite || remotePackages.length > 0 || remotePackageError ? (
                  <div className="rounded-xl border border-border px-3 py-2.5">
                    {remotePackageError ? (
                      <p className="text-[13px] text-secondary-text">{remotePackageError}</p>
                    ) : remotePackages.length ? (
                      <div className="space-y-2">
                        {remotePackages.map(pkg => (
                          <label key={pkg.id} className="flex cursor-pointer items-center gap-2 text-[13px]">
                            <input type="radio" name="remote-package-redemption" value={pkg.id}
                              checked={selectedRemotePackageId === pkg.id}
                              onChange={() => { setSelectedRemotePackageId(pkg.id); setRedemptionRequestId(null); }}
                              disabled={readOnly || submitting || trialApplied}
                              className="accent-[#C56B70]" />
                            <span className="font-medium text-text">{pkg.name} · 剩餘 {pkg.remaining} 堂</span>
                          </label>
                        ))}
                        {selectedRemotePackageId ? (
                          <p className="text-[12px] text-secondary-text">已選擇套票，請按下方「確認使用 1 堂套票」。正式核銷功能未啟用時，系統會拒絕扣堂。</p>
                        ) : (
                          <p className="text-[12px] text-secondary-text">請選擇要使用的套票。正式扣堂交易尚未啟用。</p>
                        )}
                      </div>
                    ) : <p className="text-[13px] text-secondary-text">目前沒有可用於本次服務的套票。</p>}
                  </div>
                ) : usablePackages.length === 0 ? (
                  <div className="rounded-xl border border-border px-3 py-2.5">
                    <p className="text-[13px] text-secondary-text">
                      目前沒有可用於本次服務的套票。
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {usablePackages.map((pkg) => {
                      const selected =
                        liveDraft?.packageRedemption?.customerPackageId === pkg.id;
                      return (
                        <li
                          key={pkg.id}
                          className="rounded-xl border border-border px-3 py-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-[13px] font-medium text-text">
                                {pkg.nameSnapshot}
                              </p>
                              {selected && redemptionSummary ? (
                                <div className="mt-1 space-y-0.5 text-[12px] text-secondary-text">
                                  <p>本次使用 {redemptionSummary.sessionsUsed} 堂</p>
                                  <p>結帳前剩餘 {redemptionSummary.currentRemaining} 堂</p>
                                  <p>結帳後剩餘 {redemptionSummary.remainingAfterSettle} 堂</p>
                                </div>
                              ) : (
                                <p className="mt-1 text-[12px] text-secondary-text">
                                  剩餘 {pkg.usableBalance} 堂
                                </p>
                              )}
                            </div>
                            {!readOnly && liveDraft && primaryService?.referenceId ? (
                              <Button
                                variant={selected ? "primary" : "secondary"}
                                className="h-9 min-h-9 rounded-xl px-3 text-[12px]"
                                data-package-redemption-toggle={pkg.id}
                                onClick={() =>
                                  run(() => {
                                    if (selected) {
                                      setPackageRedemption(
                                        organizationId,
                                        liveDraft.id,
                                        null,
                                      );
                                    } else {
                                      setPackageRedemption(organizationId, liveDraft.id, {
                                        customerPackageId: pkg.id,
                                        serviceId: primaryService.referenceId!,
                                        sessions: 1,
                                      });
                                    }
                                  })
                                }
                              >
                                {selected ? "取消核銷" : "使用 1 堂"}
                              </Button>
                            ) : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {liveDraft?.packageRedemption && redemptionSummary ? (
                  <dl
                    className="space-y-1.5 rounded-xl border border-border px-3 py-2.5 text-[13px]"
                    data-checkout-package-summary
                  >
                    <div className="flex justify-between">
                      <dt className="text-secondary-text">服務金額</dt>
                      <dd className="tabular-nums text-text">
                        {redemptionSummary.originalPriceLabel}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-secondary-text">套票折抵</dt>
                      <dd className="tabular-nums text-text">
                        −{formatTwd(redemptionSummary.packageDiscountMinor)}
                      </dd>
                    </div>
                    <div className="flex justify-between border-t border-border pt-1.5">
                      <dt className="font-medium text-text">本次應收</dt>
                      <dd
                        data-checkout-due
                        className="font-semibold tabular-nums text-[#C56B70]"
                      >
                        {redemptionSummary.dueLabel}
                      </dd>
                    </div>
                  </dl>
                ) : null}
              </div>
            ) : null}

            {tab === "stored" && (!commerceRemoteWrite || !liveDraft) ? (
              <div className="space-y-3" data-checkout-stored-value-section>
                <div className="rounded-xl border border-border px-3 py-2.5">
                  {remoteWallet.status === "active" && remoteWallet.totalMinor !== undefined && (
                    <p className="mb-2 text-sm font-semibold">儲值金總餘額 {formatTwd(remoteWallet.totalMinor)}</p>
                  )}
                  <p className="text-[12px] text-secondary-text">一般儲值金</p>
                  <p className="mt-1 text-[20px] font-semibold tabular-nums text-text">
                    {commerceRemoteWrite && remoteWallet.status !== "active"
                      ? "—"
                      : formatTwd(svBalance)}
                  </p>
                  {commerceRemoteWrite ? (
                    <p
                      className="mt-1 text-[12px] text-secondary-text"
                      data-stored-value-status
                    >
                      {remoteStoredLabel}
                    </p>
                  ) : (
                    <p
                      className="mt-1 text-[12px] text-secondary-text"
                      data-stored-value-closed
                    >
                      尚未開放儲值金付款
                    </p>
                  )}
                </div>
              </div>
            ) : null}

            {commerceRemoteWrite && liveDraft && (
              <ActivityCourseWallet key={"activity-wallet:"+liveDraft.id} draftId={liveDraft.id} revision={liveDraft.updatedAt}
                visible={tab === "stored"} readOnly={readOnly} actionSlot={walletActionSlot}
                balance={remoteWallet.status === "active" ? remoteWallet.balanceMinor : null}
                totalBalance={remoteWallet.status === "active" ? remoteWallet.totalMinor : undefined}
                balanceStatus={remoteStoredLabel}
                generalSelected={payments.length === 1 && payments[0].method === "STORED_VALUE"}
                generalSummary={!readOnly && remoteWallet.status === "active" && svPaid > 0 && (
                  <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 rounded-xl border border-[#e8d9cc] bg-white p-3 tabular-nums">
                    <dt>結帳原價</dt><dd>{formatTwd(subtotal)}</dd>
                    <dt>優惠金額</dt><dd>{formatTwd(discountTotal)}</dd>
                    <dt className="font-semibold">實際扣款</dt><dd className="font-semibold">{formatTwd(svPaid)}</dd>
                    <dt>扣款後餘額</dt><dd>{svPaid > svBalance ? "餘額不足" : formatTwd(svBalance - svPaid)}</dd>
                  </dl>
                )}
                lots={remoteWallet.status === "active" ? remoteWallet.activityLots : undefined}
                locked={activityAwardActive || componentActive || hasFormalSelection || submitting || trialApplied ||
                  Boolean(pendingVoucher || selectedRemotePackageId || selectedVouchers.length || liveDraft.packageRedemption)}
                onGeneral={() => applySinglePayment("STORED_VALUE")}
                onActive={setCourseWalletActive} onCompleted={id=>onCompleted?.(id)}/>
            )}
            {tab === "voucher" ? <CheckoutVoucherList organizationId={organizationId} draftId={liveDraft?.id ?? ""} selected={selectedVouchers} disabled={readOnly || trialApplied} onToggle={id=>setVoucherSelection(prev=>{const ids=prev.key===voucherKey?prev.ids:[];return {key:voucherKey,ids:ids.includes(id)?ids.filter(x=>x!==id):[...ids,id]};})}/> : null}
            {tab === "notes" ? (
              notes.length === 0 ? (
                <p className="text-[13px] text-secondary-text">尚無客戶備註</p>
              ) : (
                <ul className="space-y-2">
                  {notes.map((note) => (
                    <li
                      key={note}
                      className="rounded-xl bg-[#F6F1EE] px-3 py-2 text-[13px] text-text"
                    >
                      {note}
                    </li>
                  ))}
                </ul>
              )
            ) : null}

            {!readOnly && commerceRemoteWrite && liveDraft && !pendingVoucher && !selectedRemotePackageId &&
              !selectedVouchers.length && !limitedFormalDraft && (
              <>
                <TreatmentActivityAwards key={liveDraft.id} draftId={liveDraft.id} revision={liveDraft.updatedAt}
                  locked={componentActive||courseWalletActive||trialApplied} onActive={setActivityAwardActive} onCompleted={id=>onCompleted?.(id)}/>
                <TreatmentActivityAwards key={"components:"+liveDraft.id} kind="package" draftId={liveDraft.id} revision={liveDraft.updatedAt}
                  locked={activityAwardActive||courseWalletActive||trialApplied} onActive={setComponentActive} onCompleted={id=>onCompleted?.(id)}/>
              </>
            )}
            {!readOnly && commerceRemoteWrite && liveDraft && checkoutCustomerId && !pendingVoucher && !pendingTicket && liveDraft.items.some(line=>line.type==="SERVICE"||line.type==="CUSTOM") && !liveDraft.items.some(line=>line.type==="PACKAGE_PURCHASE"||line.type==="PRODUCT") && (
              <CheckoutTicketPicker
                customerId={checkoutCustomerId}
                memberPhone={item.customerPhone || customer?.phone || ""}
                memberName={item.customerName || customer?.name || ""}
                kinds={["course","stored_value"]}
                allowCoursePurchase
                therapyTotal={total}
                lines={liveDraft.items.filter(line=>line.type==="SERVICE"||line.type==="CUSTOM").map(line=>({name:line.nameSnapshot,unitPrice:line.unitPrice,quantity:line.quantity}))}
                disabled={submitting}
                blockedReason={trialApplied ? "已選體驗價，改回原價後才能選票。" : hasFormalSelection||selectedRemotePackageId||selectedVouchers.length||liveDraft.packageRedemption||courseWalletActive||activityAwardActive||componentActive ? "已用其他優惠，取消後才能選票。" : ""}
                todayTicketBlockedReason={trialApplied ? "已選體驗價，今天不能再用票。" : liveDraft.discounts.length>0 && !ticketChoice ? "已套用折扣，今天不能再用票；可買堂數。" : ""}
                onCoursePurchaseChange={setCoursePurchaseAction}
                coursePurchaseSubmitRef={coursePurchaseSubmitRef}
                onPurchaseFeedback={setTicketPurchaseFeedback}
                onChange={(choice)=>{
                  setTicketChoice(choice);
                  const key=choice?choice.walletEntryId+":"+choice.quote.discountTotal:"";
                  if(choice && key!==ticketAppliedKey){
                    void persistRemoteDiscounts([{id:"",type:"ORDER_FIXED",value:choice.quote.discountTotal,label:"票券 "+choice.ticket.name,createdByStaffId:staffId}])
                      .then(()=>{setTicketAppliedKey(key);setError("");},(err:unknown)=>setError(toCommerceUserMessage(err)));
                  } else if(!choice && ticketAppliedKey){
                    setTicketAppliedKey("");
                    void persistRemoteDiscounts([]).then(()=>setError(""),(err:unknown)=>setError(toCommerceUserMessage(err)));
                  }
                }}
              />
            )}
            {!readOnly && !trialApplied && !activityAwardActive && !componentActive && !courseWalletActive && !ticketChoice && quote && !pendingVoucher && !selectedRemotePackageId && !selectedVouchers.length && (
              <section className="space-y-2 rounded-2xl border border-border p-3 text-sm">
                <h3 className="font-semibold">正式福袋優惠試算</h3>
                {quote.courses.filter(course => course.awards.length).map((course, index) => (
                  <label key={course.id} className="block">
                    主課程 {index + 1} · 原價 {formatTwd(course.regular)}
                    <select className="mt-1 block w-full rounded-lg border border-border p-2"
                      value={awardSelections[course.id] ?? ""}
                      disabled={submitting}
                      onChange={event => setFormalSelection({
                        key: formalDraftKey,
                        awards: { ...awardSelections, [course.id]: event.target.value },
                      })}>
                      <option value="">不使用優惠</option>
                      {course.awards.map(award => {
                        const key = formalAwardKey(award);
                        return <option key={key} value={key}
                          disabled={Object.entries(awardSelections).some(([line, value]) => line !== course.id && value === key)}>
                          {formatTwd(award.price)} · {award.purchaseId.slice(0, 8)} / {award.position}
                        </option>;
                      })}
                    </select>
                  </label>
                ))}
                <p>優惠省下 {formatTwd(formalDiscount)} · 試算應付 {formatTwd(quote.originalTotal - formalDiscount)}</p>
                <p>加購維持原價。{!quote.settlementEnabled && "正式福袋收款尚未開放。"}</p>
              </section>
            )}
            {!readOnly && commerceRemoteWrite && liveDraft && !pendingVoucher && !selectedRemotePackageId && (
              <CourseBagPackagePurchase key={liveDraft.id} draftId={liveDraft.id} />
            )}
            {showCourseBagCheckoutTest && !readOnly && commerceRemoteWrite && liveDraft && !pendingVoucher && !selectedRemotePackageId && (
              <CourseBagCheckoutTest key={`course-bag-test:${liveDraft.id}`} draftId={liveDraft.id} revision={liveDraft.updatedAt} />
            )}

          </div>
        </div>

        <div className="shrink-0 border-t border-border bg-surface px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div ref={setWalletActionSlot} />
          {voidedNotice ? (
            <p role="status" className="mb-2 rounded-xl bg-[#faf5ed] px-3 py-2 text-[13px] font-medium text-text">
              {voidedNotice}
            </p>
          ) : null}
          {error ? (
            <p className="mb-2 rounded-xl bg-[#fdf0ec] px-3 py-2 text-[13px] font-medium text-[#9c4a2f]" role="alert">
              {error}
            </p>
          ) : null}
          {ticketPurchaseFeedback && !readOnly ? (
            <p role="status" className="mb-2 rounded-xl bg-[#faf5ed] px-3 py-2 text-[13px] font-medium text-text">
              {ticketPurchaseFeedback}
            </p>
          ) : null}
          {coursePurchaseAction && courseWalletActive && !readOnly ? (
            <p role="status" className="mb-2 rounded-xl bg-[#faf5ed] px-3 py-2 text-[13px] font-medium text-text">
              已用其他優惠，取消後才能買堂數。
            </p>
          ) : null}
          {!readOnly && commerceRemoteWrite && liveDraft && !selectedRemotePackageId ? (
            <label className="mb-2 block">
              <span className="mb-1 block text-[12px] font-medium text-secondary-text">訂單備註（只記這一單，可留空）</span>
              <textarea
                data-checkout-order-note
                value={orderNote}
                maxLength={500}
                rows={2}
                disabled={submitting || activityAwardActive || componentActive || courseWalletActive}
                placeholder={activityAwardActive || componentActive || courseWalletActive ? "此優惠結帳不支援訂單備註" : "例：這次刷卡分期、客人下次補差額…"}
                onChange={(event) => setOrderNoteState({ key: liveDraft.id, value: event.target.value })}
                className="w-full resize-none rounded-xl border border-border bg-white px-3 py-2 text-[13px] text-text outline-none focus:border-[#C56B70] disabled:opacity-50"
              />
            </label>
          ) : readOnly && transaction?.payments.find((payment) => payment.note?.trim()) ? (
            <div className="mb-2 rounded-xl bg-[#F6F1EE] px-3 py-2 text-[13px] text-text">
              <span className="font-medium">訂單備註：</span>
              {transaction.payments.find((payment) => payment.note?.trim())?.note}
            </div>
          ) : null}
          {pendingCoursePurchase ? (
            <div className="space-y-2">
              <p className="text-[12px] text-secondary-text">已收款 {formatTwd(pendingCoursePurchase.combinedTotal)} · 堂數未入帳</p>
              <button type="button" disabled={submitting} className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-[15px] font-semibold text-white disabled:opacity-50" onClick={()=>{void retryCoursePurchaseCredit();}}>重試堂數入帳（不再付款）</button>
            </div>
          ) : pendingTicket ? (
            <button type="button" disabled={submitting} className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-white" onClick={()=>{setSubmitting(true);void finishTicketRedemption(pendingTicket).catch((err:unknown)=>setError(err instanceof Error?err.message:"付款已完成，票券尚未扣堂，請重試。")).finally(()=>setSubmitting(false));}}>{pendingTicket.choice.ticket.kind==="stored_value" ? "重試扣儲值票（不再付款）" : "重試票券扣堂（不再付款）"}</button>
          ) : pendingVoucher ? (
            <button type="button" disabled={submitting} className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-white" onClick={()=>{setSubmitting(true);void finishVoucherRedemption(pendingVoucher).catch(()=>setError("付款已完成，票券尚未核銷，請重試。")).finally(()=>setSubmitting(false));}}>重試票券核銷（不再付款）</button>
          ) : readOnly ? (
            <Link
              href={
                transaction
                  ? `/staff/transactions?id=${transaction.id}`
                  : "/staff/transactions"
              }
              className="flex h-[50px] items-center justify-center rounded-2xl bg-[#E7F0EA] text-[15px] font-semibold text-[#5C7F66]"
            >
              {transaction?.status === "VOIDED" || remoteVoidedReceipt
                ? "原單已作廢，尚不能重新結帳"
                : `已結帳 ${formatTwd(total)}`}
            </Link>
          ) : selectedRemotePackageId && commerceRemoteWrite ? (
            <div className="space-y-2">
              {bookedAddonTotal>0 && <div className="space-y-2"><p>加購應收：{formatTwd(bookedAddonTotal)}</p><label>加購付款方式 <select disabled={submitting || Boolean(redemptionRequestId)} value={addonTender} onChange={e=>setAddonTender(e.target.value as typeof addonTender)}><option value="CASH">現金</option><option value="CARD">刷卡</option><option value="TRANSFER">轉帳</option><option value="STORED_VALUE">儲值金</option><option value="MIXED">儲值金＋現金</option></select></label>{addonTender==="MIXED"&&<label>儲值金付款金額（元）<input type="number" min={1} max={bookedAddonTotal-1} step={1} value={addonWalletAmount} disabled={submitting||Boolean(redemptionRequestId)} onChange={e=>setAddonWalletAmount(e.target.value)}/><span>現金：{formatTwd(Math.max(0,bookedAddonTotal-(Number(addonWalletAmount)||0)))}</span></label>}</div>}
            <button type="button" data-checkout-redeem
              disabled={submitting}
              className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-[15px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => { void redeemSelectedRemotePackage(); }}>
              {submitting ? "正在確認核銷…" : bookedAddonTotal>0 ? "確認扣 1 堂並收取加購費用" : "確認使用 1 堂套票"}
            </button></div>
          ) : courseWalletActive ? null : coursePurchaseAction ? (
            <div className="space-y-2">
              <p className="text-[13px] font-medium text-text">
                今天療程 {formatTwd(total)} + 買 {coursePurchaseAction.quantity} 堂 {formatTwd(coursePurchaseAction.total)} = {formatTwd(combinedCourseTotal)}
              </p>
              {!combinedPaymentAllowed ? (
                <p className="text-[12px] text-secondary-text">請選現金、刷卡、轉帳或其他（單一付款）。</p>
              ) : null}
              <button
                type="button"
                data-checkout-course-purchase-confirm
                disabled={submitting || trialApplied || activityAwardActive || componentActive || coursePurchaseAction.setupRequired || coursePurchaseAction.purchasing || !coursePurchaseAction.valid || !canConfirm || !combinedPaymentAllowed || Boolean(selectedVouchers.length) || Boolean(limitedFormalDraft)}
                className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-[15px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => { void submitCombinedCoursePurchase(); }}
              >
                {submitting || coursePurchaseAction.purchasing
                  ? "處理中…"
                  : coursePurchaseAction.setupRequired
                    ? "SQL 還沒執行，先不要收款"
                    : coursePurchaseAction.valid
                      ? `確認收款 ${formatTwd(combinedCourseTotal)}`
                      : "請先選要買幾堂"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              data-checkout-confirm
              disabled={paymentSaving > 0 || (!canConfirm && !(ticketChoice?.ticket.kind==="stored_value" && ticketAppliedKey===ticketChoice.walletEntryId+":"+ticketChoice.quote.discountTotal && total===ticketChoice.quote.payableTotal)) || submitting || activityAwardActive || componentActive || courseWalletActive || Boolean(selectedRemotePackageId) || Boolean(limitedFormalDraft && !limitedFormalDraft.settlementEnabled)}
              className="flex h-[50px] w-full items-center justify-center rounded-2xl bg-[#C56B70] text-[15px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => {
                if (!liveDraft || submitting || paymentSaving > 0 || selectedRemotePackageId || pendingVoucher || pendingTicket) return;
                if (!canConfirm && ticketChoice?.ticket.kind!=="stored_value") return;
                if (ticketChoice && ticketAppliedKey !== ticketChoice.walletEntryId+":"+ticketChoice.quote.discountTotal) { setError("票券折扣還沒套用到本次應收，請稍等折扣顯示後再結帳。"); return; }
                if (limitedFormalDraft) {
                  if (!limitedFormalDraft.settlementEnabled || selectedVouchers.length || liveDraft.packageRedemption) return;
                  const selections = limitedFormalDraft.courses.flatMap(course => {
                    const award = course.awards.find(option=>formalAwardKey(option)===awardSelections[course.id]);
                    return award ? [{lineId:course.id,purchaseId:award.purchaseId,position:award.position}] : [];
                  });
                  if (formalRequest.current?.draftId!==liveDraft.id)
                    formalRequest.current={draftId:liveDraft.id,checkoutId:crypto.randomUUID()};
                  setSubmitting(true);
                  void saveOrderNoteIfNeeded(liveDraft).then(draftWithNote =>
                    submitCommerceRemoteSettle({draftId:draftWithNote.id,expectedUpdatedAt:draftWithNote.updatedAt,
                    courseBag:{checkoutId:formalRequest.current!.checkoutId,selections}}))
                    .then(bundle=>{
                      setEditedRemoteDraft(bundle.draft);
                      if(bundle.transaction) onCompleted?.(bundle.transaction.id);
                    }, err=>setError(toCommerceUserMessage(err)))
                    .finally(()=>setSubmitting(false));
                  return;
                }
                if (liveDraft.items.some(line => line.type === "PRODUCT")) {
                  setError("請先移除購物明細中的商品，並至商品頁單獨結帳");
                  return;
                }
                if(selectedVouchers.length && (!commerceRemoteWrite || liveDraft.items.some(x=>x.type==="PACKAGE_PURCHASE"))){setError("目前此結帳類型不支援電子票券核銷，請取消票券勾選。");return;}
                if (commerceRemoteWrite && ticketChoice?.ticket.kind === "stored_value") {
                  // 儲值票：折後金額扣票券綁定餘額，不扣一般儲值金、不收現金。
                  // 收據付款方式暫記「其他」，票券紀錄記扣款與剩餘。
                  if (total !== ticketChoice.quote.payableTotal) { setError("金額未更新，請稍等再結帳。"); return; }
                  if (!window.confirm(`確認扣儲值票 ${formatTwd(total)}？扣後剩 ${formatTwd(ticketChoice.quote.remainingBalanceAfter ?? 0)}。`)) return;
                  setSubmitting(true);
                  void (async () => {
                    const draft = await persistRemotePayments([{ method: "OTHER", amount: total }]);
                    if (!draft) throw new Error("結帳待確認，勿重複扣款。");
                    const bundle = await submitCommerceRemoteSettle({ draftId: draft.id, expectedUpdatedAt: draft.updatedAt });
                    setEditedRemoteDraft(bundle.draft);
                    setWalletNonce((nonce) => nonce + 1);
                    if (!bundle.transaction) throw new Error("結帳待確認，勿重複扣款。請查交易紀錄。");
                    const pending={transactionId:bundle.transaction.id,transactionNumber:bundle.transaction.transactionNumber,choice:ticketChoice,lines:liveDraft.items.filter(line=>line.type==="SERVICE"||line.type==="CUSTOM").map(line=>({name:line.nameSnapshot,unitPrice:line.unitPrice,quantity:line.quantity}))};
                    setPendingTicket(pending);
                    try { await finishTicketRedemption(pending); }
                    catch(err:unknown) { setError(err instanceof Error?err.message:"已結帳，儲值票尚未扣款，請重試扣儲值票。"); }
                  })().catch((err:unknown)=>setError(toCommerceUserMessage(err))).finally(()=>setSubmitting(false));
                  return;
                }
                if (commerceRemoteWrite) {
                  const blocked = remoteStoredValueBlockReason(
                    remoteWallet,
                    storedValuePaymentMinor(liveDraft.payments),
                  );
                  if (blocked) {
                    setError(blocked);
                    return;
                  }
                  setSubmitting(true);
                  const packagePurchase = liveDraft.items.length === 1 &&
                    liveDraft.items[0]?.type === "PACKAGE_PURCHASE"
                    ? liveDraft.items[0] : null;
                  void (async () => {
                    if(selectedVouchers.length){
                      const params=new URLSearchParams({organizationId,draftId:liveDraft.id});
                      const prepared=await fetch("/api/staff/commerce/vouchers?"+params,{method:"PUT",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({tickets:selectedVouchers})});
                      if(!prepared.ok)throw new Error("票券準備失敗，尚未付款，請重新確認票券。");
                    }
                    if (trialApplied && (ticketChoice || selectedVouchers.length || selectedRemotePackageId || liveDraft.packageRedemption || hasFormalSelection)) {
                      throw new Error("已選體驗價，不能同時用票券、折扣或套票，先不要收款。");
                    }
                    const draftWithNote = await saveOrderNoteIfNeeded(liveDraft);
                    return packagePurchase
                    ? submitCommerceRemotePackagePurchaseByAppId({
                        draftId: draftWithNote.id,
                        expectedUpdatedAt: draftWithNote.updatedAt,
                        packageDefinitionAppId: packagePurchase.referenceId ?? "",
                      })
                    : submitCommerceRemoteSettle({
                        draftId: draftWithNote.id,
                        expectedUpdatedAt: draftWithNote.updatedAt,
                        trial: trialApplied,
                      });
                  })()
                    .then(
                      async (bundle) => {
                        setEditedRemoteDraft(bundle.draft);
                        setWalletNonce((nonce) => nonce + 1);
                        if (bundle.transaction && ticketChoice) {
                          const pending={transactionId:bundle.transaction.id,transactionNumber:bundle.transaction.transactionNumber,choice:ticketChoice,lines:liveDraft.items.filter(line=>line.type==="SERVICE"||line.type==="CUSTOM").map(line=>({name:line.nameSnapshot,unitPrice:line.unitPrice,quantity:line.quantity}))};
                          setPendingTicket(pending);
                          try {await finishTicketRedemption(pending);} catch(err:unknown) {setError(err instanceof Error?err.message:"付款已完成，票券尚未扣堂，請重試票券扣堂。");}
                        } else if (bundle.transaction && selectedVouchers.length) {
                          const pending={draftId:liveDraft.id,transactionId:bundle.transaction.id,tickets:[...selectedVouchers]};
                          setPendingVoucher(pending);
                          try {await finishVoucherRedemption(pending);} catch {setError("付款已完成，票券尚未核銷，請重試票券核銷。");}
                        } else if (bundle.transaction) onCompleted?.(bundle.transaction.id);
                      },
                      (err: unknown) => setError(toCommerceUserMessage(err)),
                    )
                    .finally(() => setSubmitting(false));
                  return;
                }
                run(() => {
                  const tx = completeCheckout(organizationId, liveDraft.id);
                  onCompleted?.(tx.id);
                });
              }}
            >
              {trialApplied
                ? `確認收款 ${formatTwd(total)}（體驗價）`
                : ticketChoice?.ticket.kind === "stored_value"
                ? `確認扣儲值票 ${formatTwd(ticketChoice.quote.payableTotal)}`
                : ticketChoice && ticketChoice.ticket.kind === "course" &&
                ticketChoice.ticket.sessionPrice != null && ticketChoice.ticket.sessionPrice > 0
                ? tab === "stored" && payments.length === 1 && payments[0].method === "STORED_VALUE"
                  ? `確認扣款 ${formatTwd(svPaid)}，今天用票付 1 堂`
                  : `確認收款 ${formatTwd(total)}，今天用票付 1 堂`
                : tab === "stored" && !limitedFormalDraft && !liveDraft?.packageRedemption &&
                payments.length === 1 && payments[0].method === "STORED_VALUE"
                ? `確認扣款 ${formatTwd(svPaid)}`
                : checkoutConfirmCtaLabel({
                packageRedemption: liveDraft?.packageRedemption,
                dueMinor: limitedFormalDraft ? limitedFormalDraft.originalTotal - formalDiscount : total,
              })}
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
