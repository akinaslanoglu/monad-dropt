# Dropt

**Üretimi bitmiş koleksiyon parçaları için kapalı zarf müzayedesi. Monad Testnet üzerinde çalışır.**

🔗 **Canlı site:** https://monad-dropt-ten.vercel.app

📄 **Kontrat (Monad Testnet):** [`0x0603F617Ae6ec767FB6864E9C27B4EA1C03AbC58`](https://testnet.monadvision.com/address/0x0603F617Ae6ec767FB6864E9C27B4EA1C03AbC58)

Kulaklık, saat, kamera gibi artık üretilmeyen parçalar mühürlü teklifle satılır. Alıcı teklifinin yalnızca mührünü (hash) ve bir teminat gönderir; tutar, zarf açılana kadar kimseye görünmez. Uygulamayı yapanlar da göremez.

Monad Blitz Kayseri hackathonunda (19 Aralık 2026) bir günde geliştirildi. Testnet prototipidir, denetimden geçmedi; gerçek parayla kullanmayın.

`Solidity` · `Next.js 16` · `TypeScript` · `viem` · `Tailwind CSS 4`

**Hemen dene** (MetaMask ve MON gerekmez):

```bash
git clone https://github.com/akinaslanoglu/monad-dropt.git
cd monad-dropt
npm install
npm run local            # http://localhost:3005
```

<details>
<summary><b>English summary</b></summary>

Dropt is a sealed-bid auction for discontinued collectibles, built in one day at the Monad Blitz Kayseri hackathon.

**Commit:** the buyer submits only a hash of the bid plus a deposit. The amount stays hidden, even from us.

**Reveal:** when bidding closes, buyers open their envelopes. When a higher bid is revealed, the previous leader is refunded.

**Settle:** 95% goes to the seller and 5% to the treasury.

The contract (`contracts/DroptSealed.sol`) is covered by 41 checks, including six commits and six reveals in a single block. It is a testnet prototype and has not been audited.

</details>

## Nasıl çalışır?

Üretimi bitmiş kulaklıklar, saatler, kameralar ve koleksiyon parçaları **commit-reveal mühürlü teklif ihalesiyle** satılır.
Alıcı önce teklifinin mührünü (hash) ve bir teminat kilitler; süre dolunca zarfını açar. En yüksek açılan
teklif kazanır: **%95'i satıcıya, %5'i Dropt kasasına** gider. Kaybedenin teminatı anında iade edilir.

**Neden zincir?** Web2'de sunucu sahibi teklifleri görüp hile yapabilir; botlar son saniyede kopyalayabilir.
Burada mühür aşamasında teklif tutarı hiçbir yerde yok — **uygulamanın kurucusu bile göremez**.

**Neden Monad?** Commit-reveal her alıcı için 2 işlem demek. Yavaş ağlarda 60 saniyelik bir kapalı zarf
ihalesi kullanılamaz; Monad'da mühür ve açılış ~300 ms'de onaylanıyor, aynı ihaleye gelen mühürler paralel işleniyor.

```
contracts/DroptSealed.sol            ← ana kontrat (commit-reveal)
contracts/test/DroptSealed.test.mjs  ← 41 test (mühür, açılış, iade, %95/%5, aynı blokta 6 mühür + 6 açılış, yetki)
app/page.tsx                         ← menülü arayüz ve zincir mantığı (Next.js 16 + Tailwind 4 + viem 2.58)
app/lots.tsx                         ← lot başlığı biçimi, kategoriler, gravürler, örnek lotlar
app/sealed-artifact.ts               ← `npm run compile` üretir (ABI + bytecode)
```

## Menüler

| Menü | Adres | Ne var |
|------|-------|--------|
| Yeni lot ekle | `#yeni` | Parça, kategori, kondisyon, taban fiyat, süreler |
| Müzayede salonu | `#salon` | Kürsüdeki lot, diğer açık lotlar, kategori filtresi, arama |
| Geçmiş satışlar | `#arsiv` | Sonuçlanan lotlar ve çekiç fiyatları |
| Tekliflerim / Sattıklarım / Cüzdan | `#teklif` `#satis` `#cuzdan` | Açılması gereken zarflar, kendi lotların, MetaMask ve hızlı cüzdan |
| Kurallar ve kontrat / Gösteri ve zincir kaydı | `#nasil` `#gosteri` | İşleyiş; çok alıcılı demo, örnek lotlar, işlem listesi |

Kontratta yalnızca `title` alanı olduğu için kategori ve kondisyon başlıkta taşınır: `Ad • Detay • Kondisyon • Kategori`.

## Akış

| Faz | Kim | Kontrat | Arayüz |
|-----|-----|---------|--------|
| 1. Mühür | Alıcı | `commitBid(dropId, hash)` + teminat | Teklifi yaz → **Teklifi mühürle**. Gizli anahtar tarayıcıda üretilir, `localStorage`'a yazılır. Teminat = teklif + rastgele %5–35 pay (teminattan teklif tahmin edilemesin) |
| 2. Açılış | Alıcı | `revealBid(dropId, tutar, anahtar)` | **Zarfımı aç** tek tık. Lider değişirse önceki lidere kilitli tutarı anında iade; fazla teminat iade |
| 3. Sonuç | Herkes | `settleDrop(dropId)` | **Çekici indir** → %95 satıcıya, %5 kasaya |
| — | Açmayan | `reclaimDeposit(dropId)` | Süre bitince teminatını geri alır |

Mühür = `keccak256(abi.encodePacked(dropId, msg.sender, tutar, anahtar))`. İhale ve adres mühre dahil:
başkasının mührünü kopyalamak işe yaramaz.

## Çalıştır

```bash
npm install
npm run dev              # http://localhost:3000 (Monad testnet)
npm run local            # http://localhost:3005 (yerel Monad kopyası + hazır lotlar)
npm run compile          # kontratı derle → app/sealed-artifact.ts
npm run test:contract
```

`npm run local` MetaMask ve gerçek MON gerektirmez: yerel zinciri (chainId 10143) açar, kontratı yayınlar,
hızlı cüzdanı test MON'uyla doldurur ve `app/demo-lots.json`'daki lotları getirir. Şu an: Macintosh (2 saat,
hemen açık), Nokia 8110 (saat 16:30'da kendiliğinden açılır), Walkman ("Müzayedeyi başlat" ile, 20 sn).
Testnet sürümünde (`npm run dev`) aynı lotlar "Sıradaki lotlar"da görünür: hızlı cüzdan doluysa vakti gelen lot
kendiliğinden açılır, değilse kartlardaki "Müzayedeyi başlat" ile MetaMask onayıyla açılır.

`.env.local`:

```bash
NEXT_PUBLIC_MONAD_RPC=https://...                       # isteğe bağlı: kendi RPC'n ilk denenir, düşerse herkese açık olanlara geçilir
NEXT_PUBLIC_DROPT_SEALED_ADDRESS=0x...                  # yayınlanan DroptSealed (yoksa arayüzden yayınla)
```

## Deploy

Salonda **Salonu aç → Kontratı yayınla** (MetaMask onayı; Hızlı Cüzdan açıksa onaysız). Adres tarayıcıya kaydedilir.

## Demo (90 sn)

Hazırlık: kontratı yayınla, Hızlı Cüzdan'ı aç ve ~2 MON yükle (0.1× ölçek).

| sn | Ne gösterilir |
|----|---------------|
| 0–15 | Problem: Web2 ihalede sunucu teklifleri görür. Çözüm: mühür |
| 15–35 | **Gösteri ve zincir kaydı → Dört örnek lot aç** → teklif yaz → **Teklifi mühürle**: ~300 ms. Zincir kaydında yalnızca teminat görünür |
| 35–70 | **Gösteri ve zincir kaydı → Gösteriyi başlat**: 6 alıcı aynı blokta mühürler, süre dolunca aynı blokta açar, kazanan ve %95/%5 dağıtım ekranda |
| 70–90 | Üst bar: satılan toplam, ortalama onay ms. Zincir kaydından bir tx'i explorer'da aç |

## Monad'a özel notlar

- **Paralel yürütme:** `commitBid` yalnızca `commitments[ihale][adres]` ve `deposits[ihale][adres]` slotlarına yazar;
  global sayaç, global kilit yok. Aynı ihaleye aynı blokta gelen mühürler bile ortak slot paylaşmaz.
  Global yazım (`treasuryBalance`) yalnızca `settleDrop`'ta, ihale başına bir kez.
- **Reserve balance kuralı:** 10 MON altındaki bir EOA, son 3 blokta başka tx gönderdiyse değer taşıyan tx'i revert olur.
  Arayüz aynı cüzdandan ardışık teminatları otomatik 4 blok sıraya alır; hücumda her alıcı ayrı cüzdandır.
- **Gas limit üzerinden ücret:** Monad gas limit'i ücretlendirir; gas tahmin edilip dar verilir.
- **Ödeme güvenliği:** İadeler 50k gas sınırıyla gönderilir; başarısız olursa `pendingWithdrawals`'a yazılır
  (kötü niyetli bir alıcı başkasının açılışını ya da sonuçlandırmayı kilitleyemez). Arayüz bekleyen tutarı gösterir, **Cüzdanıma çek** ile alınır.
- **Olay taraması:** Ücretsiz RPC'ler tek `getLogs` sorgusunda 100 blok verir; arayüz geçmişi 100'er blokluk parçalarla tarar.

## Ekip

- Akın Aslanoğlu — [@akinaslanoglu](https://github.com/akinaslanoglu)
- Mustafa Ateş — [@Atomusti](https://github.com/Atomusti)

Akın ağırlıklı olarak kontrat ve testler, teklif arayüzü, cüzdan işlemleri ve yerel gösteri ortamı üzerinde; Mustafa müzayede salonu ve menüler, zincir kaydı taraması, bekleyen ödemeler ve yedek RPC'ler üzerinde çalıştı.
