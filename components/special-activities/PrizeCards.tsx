import { colors, defaultCardSettings, money, type PrizeSettings, type PrizeTier } from "../../lib/special-activities/prize-presentation";
import styles from "./prize-cards.module.css";

function foreground(hex: string) {
  const channels = [1, 3, 5].map(offset => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}

const labels = ["保底好禮", "進階好禮", "最大獎"];

export default function PrizeCards({ tiers, settings }: { tiers: PrizeTier[]; settings: PrizeSettings }) {
  return <section className={styles.section} aria-label={settings.title}>
    <h2>{settings.title}</h2>
    {settings.subtitle && <p>{settings.subtitle}</p>}
    <p className={styles.terms}>中獎折扣適用於後續主課程。儲值本金全額支付。</p>
    <div className={styles.cards}>
      {tiers.map((tier, i) => {
        const card = settings.cards[tier.id] ?? defaultCardSettings;
        const color = card.color || colors[i % colors.length];
        const luminosities = [foreground(color), foreground(card.gradient || color)];
        const dark = Math.min(...luminosities) >= .18;
        const light = Math.max(...luminosities) <= .18;
        return <article key={tier.id} className={styles.card} style={{
          background: card.gradient ? `linear-gradient(145deg, ${color}, ${card.gradient})` : color,
          color: light ? "#ffffff" : "#25151a",
        }}>
          {card.image && <img className={styles.image} src={card.image} alt="" loading="lazy" />}
          <div className={styles.content} style={dark || light ? undefined : { background: "#fff9f1" }}>
            <h3>{card.name || tier.name}</h3>
            {card.name && card.name !== tier.name && <p className={styles.caption}>{tier.name}</p>}
            <dl className={styles.amounts}>
              {settings.showAmount && <div><dt>儲值金額</dt><dd>{money(tier.minimum)}{tier.maximum === null ? " 起" : tier.maximum !== tier.minimum ? ` 至 ${money(tier.maximum)}` : ""}</dd></div>}
              {settings.showPrice && <div><dt>福袋加購</dt><dd>{money(tier.price)}</dd></div>}
            </dl>
            <h4>主課程專屬折扣</h4>
            <ul className={styles.prizes}>
              {tier.prizes.map((prize, index) => {
                const rank = index === 0 ? 0 : index === tier.prizes.length - 1 ? 2 : 1;
                return <li key={index}><div><span>{card.labels[rank] || labels[rank]}</span><small>{prize.name}</small></div>
                  <strong>{prize.rate / 10} 折</strong></li>;
              })}
            </ul>
          </div>
        </article>;
      })}
    </div>
  </section>;
}
