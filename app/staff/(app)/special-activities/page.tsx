import { ActivityAppearanceClient } from "@/features/tickets/ActivityAppearanceClient";

/**
 * 活動頁面設計入口（新活動系統，每個活動自己一頁）。
 * 舊外觀設計頁的資料表、API 與同資料夾舊元件都保留不刪，
 * 只是入口改為設計 ticket_game_activities 的 appearance。
 */
export default function SpecialActivitiesPage() {
  return <ActivityAppearanceClient />;
}
