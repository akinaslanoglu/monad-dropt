/**
 * Lot bilgisi: kontratta yalnızca `title` alanı var. Kategori ve kondisyon da okunabilir
 * biçimde başlığın içinde taşınır:  "Ad • Detay • Kondisyon • Kategori"
 * Bu kalıba uymayan eski başlıklar da sorunsuz görünür (kategori: Diğer).
 */
export const CATEGORIES = ["Kulaklık", "Müzik", "Saat", "Fotoğraf", "Oyun", "Ayakkabı", "Diğer"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CONDITIONS = ["Kutusu açılmamış", "Çok temiz", "Kullanılmış, çalışıyor", "Onarım ister"] as const;
export type Condition = (typeof CONDITIONS)[number];

export type Lot = { name: string; detail: string; condition?: Condition; category: Category };

const SEP = " • ";
const clean = (s: string) => s.replace(/•/g, "-").replace(/\s+/g, " ").trim();

export const lotTitle = (l: Lot) => [clean(l.name), clean(l.detail), l.condition, l.category].filter(Boolean).join(SEP);

export function parseLot(title: string): Lot {
  const parts = title.split(SEP);
  const take = <T extends string>(list: readonly T[]) => {
    const last = parts[parts.length - 1] as T;
    if (parts.length < 2 || !list.includes(last)) return undefined;
    parts.pop();
    return last;
  };
  const category = take(CATEGORIES) ?? "Diğer";
  const condition = take(CONDITIONS);
  const [name, ...rest] = parts;
  return { name, detail: rest.join(SEP), condition, category };
}

/** Üretimi bitmiş, gerçekten aranan modeller (tanıtım için örnek lotlar). */
export const SAMPLES: Lot[] = [
  { name: "Sony MDR-R10", detail: "Ahşap gövde, 1989", condition: "Çok temiz", category: "Kulaklık" },
  { name: "Sennheiser Orpheus HE 90", detail: "Lambalı amfisiyle", condition: "Çok temiz", category: "Kulaklık" },
  { name: "AKG K1000", detail: "Kulağa değmeyen model", condition: "Kullanılmış, çalışıyor", category: "Kulaklık" },
  { name: "Sony Walkman TPS-L2", detail: "İlk Walkman, 1979", condition: "Kullanılmış, çalışıyor", category: "Müzik" },
  { name: "Polaroid SX-70", detail: "Katlanır gövde, 1972", condition: "Çok temiz", category: "Fotoğraf" },
  { name: "Leica M3", detail: "Çift kurmalı, 1954", condition: "Kullanılmış, çalışıyor", category: "Fotoğraf" },
  { name: "Game Boy Light", detail: "Yalnız Japonya, 1998", condition: "Çok temiz", category: "Oyun" },
  { name: "Seiko 6139 Kronograf", detail: "Sarı kadran", condition: "Kullanılmış, çalışıyor", category: "Saat" },
];

/** Katalog gravürü: her kategori için tek renk çizim. */
export function Engraving({ category, className }: { category: Category; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ART[category]}
    </svg>
  );
}

const ART: Record<Category, React.ReactNode> = {
  Kulaklık: (
    <>
      <path d="M22 72V58a38 38 0 0 1 76 0v14" />
      <path d="M28 70V58a32 32 0 0 1 64 0v12" />
      <path d="M40 31a38 38 0 0 1 40 0" strokeWidth="5" />
      <rect x="16" y="66" width="20" height="36" rx="9" />
      <rect x="84" y="66" width="20" height="36" rx="9" />
      <path d="M36 70c6 2 8 7 8 14s-2 12-8 14M84 70c-6 2-8 7-8 14s2 12 8 14" />
      <path d="M21 76h10M21 81h10M21 86h10M21 91h10M89 76h10M89 81h10M89 86h10M89 91h10" strokeWidth="1" />
    </>
  ),
  Müzik: (
    <>
      <rect x="30" y="16" width="60" height="88" rx="4" />
      <rect x="38" y="26" width="44" height="46" rx="2" />
      <circle cx="50" cy="49" r="7" />
      <circle cx="70" cy="49" r="7" />
      <path d="M50 45v8M46 49h8M70 45v8M66 49h8M44 64h32" />
      <path d="M38 82h10M55 82h10M72 82h10" strokeWidth="5" />
      <path d="M38 94h44M38 97h44" strokeWidth="1" />
    </>
  ),
  Saat: (
    <>
      <path d="M45 30l3-20h24l3 20M45 90l3 20h24l3-20" />
      <path d="M51 14h18M50 20h20M50 100h20M51 106h18" strokeWidth="1" />
      <circle cx="60" cy="60" r="33" />
      <circle cx="60" cy="60" r="27" />
      <path d="M60 37v5M60 78v5M37 60h5M78 60h5" strokeWidth="3" />
      <path d="M60 60V45M60 60l11 7" strokeWidth="3" />
      <circle cx="60" cy="72" r="5" strokeWidth="1" />
      <path d="M93 56h5v8h-5M87 40l5-4M87 80l5 4" />
    </>
  ),
  Fotoğraf: (
    <>
      <path d="M14 40h92v52H14zM14 52h92M14 82h92" />
      <path d="M38 40l5-12h34l5 12M22 40v-6h10v6M88 40v-5h10v5" />
      <rect x="50" y="31" width="20" height="7" />
      <circle cx="60" cy="67" r="21" fill="var(--color-sheet)" />
      <circle cx="60" cy="67" r="15" />
      <circle cx="60" cy="67" r="7" />
      <path d="M18 56h18M18 60h16M18 64h15M18 68h15M18 72h15M18 76h16M84 56h18M86 60h16M87 64h15M87 68h15M87 72h15M86 76h16" strokeWidth="1" />
    </>
  ),
  Oyun: (
    <>
      <path d="M32 12h56v84a12 12 0 0 1-12 12H32z" />
      <rect x="39" y="20" width="42" height="36" rx="2" />
      <rect x="46" y="25" width="28" height="26" />
      <path d="M43 68h6v6h6v6h-6v6h-6v-6h-6v-6h6z" />
      <circle cx="78" cy="71" r="4.5" />
      <circle cx="67" cy="78" r="4.5" />
      <path d="M50 96l6-2M60 96l6-2M72 102l5-8M77 102l4-7" />
    </>
  ),
  Ayakkabı: (
    <>
      <path d="M14 46c6 5 14 4 20-2l8-6 30 26c8 6 22 6 30 12 4 3 4 8 4 12H14z" />
      <path d="M14 80h92M14 88v6h92v-6" />
      <path d="M46 42l-7 8M53 48l-7 8M60 54l-7 8M67 60l-7 8" />
      <path d="M14 62c14 0 20 6 22 18M84 69c-4 3-6 7-6 11" />
    </>
  ),
  Diğer: (
    <>
      <path d="M18 44l42-18 42 18-42 18zM18 44v42l42 18 42-18V44M60 62v42" />
      <path d="M39 35l42 18v16l-8-4-6 8V59" />
      <path d="M24 80l14 6M24 75l10 4" strokeWidth="1" />
    </>
  ),
};
