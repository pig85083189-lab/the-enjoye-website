"use client";

import { useEffect, useRef, useState } from "react";
import styles from "./activity-cover-carousel.module.css";

export default function ActivityCoverCarousel({ images, seconds, label }: {
  images: string[];
  seconds: number;
  label: string;
}) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const count = images.length;
  const active = index < count ? index : 0;

  useEffect(() => {
    if (count < 2) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduceMotion(preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, [count]);

  useEffect(() => {
    if (count < 2 || paused || reduceMotion) return;
    let timer: number | undefined;
    const resume = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") {
        timer = window.setTimeout(() => setIndex((active + 1) % count), seconds * 1000);
      }
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [active, count, paused, reduceMotion, seconds]);

  if (!count) return null;
  if (count === 1) return <img src={images[0]} className={styles.static} alt={label} draggable={false} />;

  const move = (delta: number) => setIndex((active + delta + count) % count);
  return (
    <section
      className={styles.carousel}
      aria-label={label}
      onKeyDown={event => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowRight" ? 1 : -1);
        }
      }}
    >
      <div
        className={styles.viewport}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { pointer.current = null; }}
        onPointerUp={event => {
          const start = pointer.current;
          pointer.current = null;
          if (!start || start.id !== event.pointerId) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy)) move(dx < 0 ? 1 : -1);
        }}
      >
        {images.map((url, i) => (
          <img key={url} src={url} alt={`${label}，第 ${i + 1} 張`} draggable={false}
            className={i === active ? styles.visible : styles.slide} aria-hidden={i !== active} />
        ))}
      </div>
      <div className={styles.controls} aria-label="輪播控制">
        {images.map((url, i) => (
          <button key={url} type="button" className={styles.dot}
            aria-label={`切換至第 ${i + 1} 張`} aria-current={i === active ? "true" : undefined}
            onClick={() => setIndex(i)} />
        ))}
        {!reduceMotion && (
          <button className={styles.pause} type="button" onClick={() => setPaused(previous => !previous)}
            aria-label={paused ? "播放輪播" : "暫停輪播"}>{paused ? "▶" : "Ⅱ"}</button>
        )}
      </div>
    </section>
  );
}
