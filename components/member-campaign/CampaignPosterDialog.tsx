"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./campaign-poster.module.css";

export type Poster = {
  title: string; image_url: string; href: string; button_label: string; allow_dismiss: boolean; show_button?: boolean;
};

export default function CampaignPosterDialog({ poster, onClose, preview }: {
  poster: Poster; onClose: (dismiss: boolean) => void; preview?: "mobile" | "desktop";
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [dismiss, setDismiss] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const current = dialog.current;
    if (current && !current.open) current.showModal();
    return () => { if (current?.open) current.close(); };
  }, []);

  const close = () => onClose(dismiss);
  const image = failed ? <p className={styles.fallback} role="status">活動圖片暫時無法載入。</p>
    : <img className={styles.image} src={poster.image_url} alt={poster.title} onError={() => setFailed(true)} />;
  return <dialog ref={dialog} aria-label={preview ? "活動海報預覽" : poster.title}
    className={styles.dialog} data-preview={preview}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className={styles.card}>
      <button type="button" className={styles.close} aria-label="關閉活動" onClick={close} autoFocus>×</button>
      {poster.href && !preview && !failed ? <a className={styles.imageLink} href={poster.href} onClick={close}>{image}</a> : image}
      {poster.href && poster.show_button !== false && (preview
        ? <span className={styles.cta}>{poster.button_label || "立即了解活動"}</span>
        : <a className={styles.cta} href={poster.href} onClick={close}>{poster.button_label || "立即了解活動"}</a>)}
    </div>
    {poster.allow_dismiss && <label className={styles.dismiss}>
      <input type="checkbox" checked={dismiss} onChange={event => setDismiss(event.target.checked)} />不再顯示此活動
    </label>}
  </dialog>;
}
