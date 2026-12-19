# Dropt — Kapalı Zarf Gıda İhalesi (Monad Blitz Kayseri)

Fırın, kafe ve restoranların elinde kalan ürünler **commit-reveal mühürlü teklif ihalesiyle** satılır.
Alıcı önce teklifinin mührünü (hash) ve bir teminat kilitler; süre dolunca zarfını açar. En yüksek açılan
teklif kazanır: **%95'i işletmeye, %5'i Dropt kasasına** gider. Kaybedenin teminatı anında iade edilir.

**Neden zincir?** Web2'de sunucu sahibi teklifleri görüp hile yapabilir; botlar son saniyede kopyalayabilir.
Burada mühür aşamasında teklif tutarı hiçbir yerde yok — **uygulamanın kurucusu bile göremez**.

**Neden Monad?** Commit-reveal her alıcı için 2 işlem demek. Yavaş ağlarda 60 saniyelik bir kapalı zarf
ihalesi kullanılamaz; Monad'da mühür ve açılış ~300 ms'de onaylanıyor, aynı ihaleye gelen mühürler paralel işleniyor.

```
contracts/DroptSealed.sol            ← ana kontrat (commit-reveal)
contracts/test/DroptSealed.test.mjs  ← 41 test (mühür, açılış, iade, %95/%5, aynı blokta 6 mühür + 6 açılış, yetki)
contracts/DroptDutch.sol             ← önceki sürüm (düşen fiyat), referans için
app/page.tsx                         ← tek sayfa arayüz (Next.js 16 + Tailwind 4 + viem 2.58)
app/sealed-artifact.ts               ← `npm run compile` üretir (ABI + bytecode)
```

## Akış

| Faz | Kim | Kontrat | Arayüz |
|-----|-----|---------|--------|
| 1. Mühür | Alıcı | `commitBid(dropId, hash)` + teminat | Teklifi yaz → **Mühürlü Teklif Ver**. Gizli anahtar tarayıcıda üretilir, `localStorage`'a yazılır. Teminat = teklif + rastgele %5–35 pay (teminattan teklif tahmin edilemesin) |
| 2. Açılış | Alıcı | `revealBid(dropId, tutar, anahtar)` | **Zarfı Aç** tek tık. Lider değişirse önceki lidere kilitli tutarı anında iade; fazla teminat iade |
| 3. Sonuç | Herkes | `settleDrop(dropId)` | **İhaleyi Sonuçlandır** → %95 işletmeye, %5 kasaya |
| — | Açmayan | `reclaimDeposit(dropId)` | Süre bitince teminatını geri alır |

Mühür = `keccak256(abi.encodePacked(dropId, msg.sender, tutar, anahtar))`. İhale ve adres mühre dahil:
başkasının mührünü kopyalamak işe yaramaz.

## Çalıştır

```bash
npm install
npm run dev              # http://localhost:3000
npm run compile          # kontratı derle → app/sealed-artifact.ts
npm i -D ganache && npm run test:contract
```

`.env.local`:

```bash
NEXT_PUBLIC_MONAD_RPC=https://monad-testnet.drpc.org   # public RPC salonda rate-limit'e takılıyor
NEXT_PUBLIC_DROPT_SEALED_ADDRESS=0x...                  # yayınlanan DroptSealed (yoksa arayüzden yayınla)
```

## Deploy

Arayüzde **Kontratı bağla → Kontratı yayınla** (MetaMask onayı; Hızlı Cüzdan açıksa onaysız). Adres tarayıcıya kaydedilir.

## Demo (90 sn)

Hazırlık: kontratı yayınla, Hızlı Cüzdan'ı aç ve ~2 MON yükle (0.1× ölçek).

| sn | Ne gösterilir |
|----|---------------|
| 0–15 | Problem: Web2 ihalede sunucu teklifleri görür. Çözüm: mühür |
| 15–35 | **Akşam 18:00 ihalesi aç** → teklif yaz → **Mühürlü Teklif Ver**: "kimse göremez" rozeti, ~300 ms. Zincir kaydında yalnızca teminat görünür |
| 35–70 | **Kapalı zarf hücumunu başlat**: 6 alıcı aynı blokta mühürler, süre dolunca aynı blokta açar, kazanan ve %95/%5 dağıtım ekranda |
| 70–90 | Header: kasa, hacim, ortalama onay ms. Bir tx'i explorer'da aç |

## Monad'a özel notlar

- **Paralel yürütme:** `commitBid` yalnızca `commitments[ihale][adres]` ve `deposits[ihale][adres]` slotlarına yazar;
  global sayaç, global kilit yok. Aynı ihaleye aynı blokta gelen mühürler bile ortak slot paylaşmaz.
  Global yazım (`treasuryBalance`) yalnızca `settleDrop`'ta, ihale başına bir kez.
- **Reserve balance kuralı:** 10 MON altındaki bir EOA, son 3 blokta başka tx gönderdiyse değer taşıyan tx'i revert olur.
  Arayüz aynı cüzdandan ardışık teminatları otomatik 4 blok sıraya alır; hücumda her alıcı ayrı cüzdandır.
- **Gas limit üzerinden ücret:** Monad gas limit'i ücretlendirir; gas tahmin edilip dar verilir.
- **Ödeme güvenliği:** İadeler 50k gas sınırıyla gönderilir; başarısız olursa `pendingWithdrawals`'a yazılır
  (kötü niyetli bir alıcı başkasının açılışını ya da sonuçlandırmayı kilitleyemez).

## Ekip

- Akın Aslanoğlu — [@akinaslanoglu](https://github.com/akinaslanoglu)
- Mustafa Ateş — [@Atomusti](https://github.com/Atomusti)
