# Dropt — Düşen Fiyatlı Anlık Gıda & Stok Borsası (Monad Blitz Kayseri)

Fırın/kafe/restoranların elinde kalan ürünler için **Dutch auction**: fiyat saniye saniye düşer,
ilk "Şimdi Kap" diyen o anki fiyattan alır. Ödeme MON ile aynı işlemde **%95 işletmeye / %5 platforma**
bölünür, fazla gönderilen MON anında iade edilir.

```
contracts/DroptDutch.sol        ← tek kontrat
contracts/out/DroptDutch.json   ← derlenmiş ABI + bytecode (Remix'siz deploy için)
contracts/test/…test.mjs          ← 26 test (fiyat düşüşü, %95/%5, iade, aynı blokta oversell, yetki)
app/page.tsx                      ← tek sayfa arayüz (Next.js 16 + Tailwind 4 + viem 2.58)
app/dropt-artifact.ts           ← `npm run compile` üretir
```

## Çalıştır

```bash
npm install
npm run dev          # http://localhost:3000
```

İsteğe bağlı `.env.local`:

```bash
NEXT_PUBLIC_DROPT_ADDRESS=0x...        # deploy edilen kontrat (yoksa arayüzden deploy/yapıştır)
NEXT_PUBLIC_MONAD_RPC=https://...        # ÖZEL RPC — salonda public RPC rate-limit'e takılır!
NEXT_PUBLIC_EXPLORER=https://testnet.monadvision.com   # explorer linkleri (varsayılan: testnet.monadexplorer.com)
```

> Public RPC (`testnet-rpc.monad.xyz`) HTTP isteği başına ~5 istek/sn sınırı uyguluyor ve salondaki
> herkes aynı IP'yi paylaşıyor. Demo öncesi Alchemy / QuickNode vb. bir Monad Testnet endpoint'i al ve
> `NEXT_PUBLIC_MONAD_RPC` olarak ver. Özel RPC'de makbuz sorgusu 100 ms, public'te 250 ms aralıkla yapılır.

## Deploy — 2 dakika

**A) Arayüzden (en hızlı):** Cüzdan Bağla → "Kontratı Deploy Et (MetaMask)" → onayla. Adres tarayıcıya kaydedilir.

**B) Remix:**
1. remix.ethereum.org → `DroptDutch.sol` oluştur, `contracts/DroptDutch.sol` içeriğini yapıştır.
2. Solidity Compiler → sürüm **0.8.28** (≥0.8.20 olur) → Advanced: optimizer açık (200), EVM **paris** → Compile.
3. MetaMask'ta Monad Testnet: Chain ID **10143**, RPC `https://testnet-rpc.monad.xyz`, sembol **MON**,
   explorer `https://testnet.monadexplorer.com` (arayüzdeki "Cüzdan Bağla" bunu otomatik ekler).
4. Deploy & Run → Environment: **Injected Provider – MetaMask** → `DroptDutch` → Deploy → onayla.
5. Adresi kopyala → arayüzde "0x… kontrat adresi" alanına yapıştır → **Kullan**.

## Demo akışı (90 sn)

Hazırlık (demodan önce): kontratı deploy et, **Hızlı Mod**'u aç, hızlı cüzdana ~2 MON yükle (0.1× ölçek),
bir kez "Tek İlana Hücum" çalıştır ki alıcı cüzdanları fonlansın (hepsi tek işlemde fonlanır:
`contracts/DemoFunder.sol`; bakiyesi yeten alıcı tekrar fonlanmaz).

| sn | Ne gösterilir |
|----|---------------|
| 0–10 | Üstteki 3 kart: problem + çözüm |
| 10–25 | "Taze Fazla Aç" + "Akşam 18:00 Fırsatı Aç" → kartlarda fiyat canlı düşer |
| 25–40 | "Şimdi Kap" → toast: `Kapıldı! 4xx ms • 0,0xx MON • %95 İşletme / %5 Platform` |
| 40–65 | "Tek İlana Hücum": 6 alıcı aynı blokta → N ✓, gerisi ✗ (oversell imkânsız). "Paralel Hücum": farklı ilanlar, tek blok |
| 65–80 | Header: Uygulama Geliri, Ort. Onay ms. Akıştan bir tx'i explorer'da aç |
| 80–90 | Kapanış |

## Monad'a özel notlar

- **Paralel yürütme:** `buyNow` yalnızca `lots[lotId]` slotlarına yazar; global sayaç, global kilit
  (ReentrancyGuard) yok. Kasa ayrı bir storage değişkeni değil, kontratın MON bakiyesi (`treasuryBalance()`).
- **Reserve balance kuralı:** 10 MON altındaki bir EOA, son 3 blokta başka tx gönderdiyse değer taşıyan
  tx'i revert olur. Arayüz aynı cüzdandan ardışık alımları otomatik 4 blok sıraya alır; hücumda her alıcı
  ayrı cüzdandır.
- **Senkron gönderim:** Hızlı cüzdanla alımda `eth_sendRawTransactionSync` kullanılır; gönderim ve makbuz tek
  istekte döner. RPC desteklemezse uygulama kendiliğinden normal gönderim + makbuz sorgusuna düşer.
- **Gas limit üzerinden ücret:** Monad gas limit'i ücretlendirir; alım için gas Monad'da tahmin edilip ×1.3 verilir.
