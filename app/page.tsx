"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  bytesToHex,
  createPublicClient,
  createWalletClient,
  fallback,
  custom,
  decodeErrorResult,
  encodeFunctionData,
  encodePacked,
  formatEther,
  http,
  isAddress,
  keccak256,
  parseEther,
  parseEventLogs,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { defineChain } from "viem";
import { monadTestnet } from "viem/chains";
import { SEALED_ABI, SEALED_BYTECODE } from "./sealed-artifact";
import demoLots from "./demo-lots.json";
import { CATEGORIES, CONDITIONS, Engraving, SAMPLES, lotTitle, parseLot, type Category, type Condition } from "./lots";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/* ════════════════════════════ Ayarlar ════════════════════════════ */

/** Her müzayede: 20 sn mühürlü teklif + 20 sn zarf açma. */
const LOT_SECONDS = 20n;
const CUSTOM_RPC = process.env.NEXT_PUBLIC_MONAD_RPC || "";
/** Anahtarsız Monad Testnet RPC'leri: hepsi zaman zaman hız sınırına takılıyor, o yüzden sırayla denenir. */
const PUBLIC_RPCS = ["https://rpc-testnet.monadinfra.com", "https://testnet-rpc.monad.xyz", "https://monad-testnet.drpc.org"];
// Yerel zincirde yedek yok: yoksa istekler gerçek testnet'e kaçar
const IS_LOCAL_RPC = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i.test(CUSTOM_RPC);
const RPC_URLS = IS_LOCAL_RPC ? [CUSTOM_RPC] : [...new Set([CUSTOM_RPC, ...PUBLIC_RPCS].filter(Boolean))];
// Chain ID 10143 — özel RPC verildiyse MetaMask'a da ilk o eklenir
const CHAIN = defineChain({ ...monadTestnet, rpcUrls: { default: { http: RPC_URLS } } });
const EXPLORER = (process.env.NEXT_PUBLIC_EXPLORER || monadTestnet.blockExplorers.default.url).replace(/\/$/, "");
const ENV_CONTRACT = process.env.NEXT_PUBLIC_DROPT_SEALED_ADDRESS ?? "";
/** `npm run local` ile açıldıysa yerel musluk adresi gelir: yerel gösteri modu. */
const FAUCET = process.env.NEXT_PUBLIC_DROPT_FAUCET ?? "";
const IS_LOCAL = !!FAUCET;
/** Hazır lotun açılma anı (ms): "now" hemen, "HH:MM" bugün o saat, "manual" hiçbir zaman. */
const demoDueAt = (l: { start: string }, now: number) => {
  if (l.start === "now") return 0;
  if (l.start === "manual") return Infinity;
  const [h, m] = l.start.split(":").map(Number);
  const at = new Date(now);
  at.setHours(h, m, 0, 0);
  return at.getTime();
};
type DemoLot = { key: string; name: string; detail: string; condition: Condition; category: Category; min: string; commit: number; reveal: number; start: string };
const DEMO_LOTS = (demoLots.lots as DemoLot[]).map((l) => ({ ...l, title: lotTitle(l) }));

const POLL_MS = 250; // makbuz sorgu aralığı = onay süresi ölçüm hassasiyeti
const REFRESH_MS = 3000; // ihaleler + bakiyeler + event'ler: tek HTTP batch
const RESERVE_GAP_BLOCKS = 4n; // Monad reserve balance kuralı: aynı cüzdandan değer transferleri arası ≥ k(3) blok
const FIRST_LOOKBACK = 2500n; // ilk açılışta geriye dönük event taraması (~15 dk)
const LOG_RANGE = 100n; // ücretsiz RPC'ler tek getLogs sorgusunda en çok 100 blok veriyor
const LOG_CHUNKS = 3; // her yenilemede geçmişten taranan parça sayısı

const LS = {
  contract: "dropt.sealed.contract.v1",
  burner: "dropt.burner.v1",
  bots: "dropt.bots.v1",
  fast: "dropt.fast.v1",
  scale: "dropt.scale.v1",
};
/** Teklif tutarı + gizli anahtar sadece bu tarayıcıda durur. */
const secretKey = (contract: string, dropId: bigint, who: string) => `dropt_secret_${contract.toLowerCase()}_${dropId}_${who.toLowerCase()}`;
type Sealed = { amount: string; secret: Hex; deposit: string };
const loadSealed = (contract: string, dropId: bigint, who: string): Sealed | null => {
  try {
    return JSON.parse(localStorage.getItem(secretKey(contract, dropId, who)) || "null");
  } catch {
    return null;
  }
};

/** Örnek lotların tabanı (MON, ölçekle çarpılır) */
const SAMPLE_MIN = 0.5;
const RUSH_MIN = 0.2;
const SCALES = [1, 0.1, 0.01];

/* ════════════════════════════ Tipler ════════════════════════════ */

type Drop = {
  id: bigint;
  seller: Address;
  title: string;
  minPrice: bigint;
  commitEndTime: bigint;
  revealEndTime: bigint;
  highestBid: bigint;
  highestBidder: Address;
  settled: boolean;
};
type Phase = "commit" | "reveal" | "settle" | "done";
type Mine = { committed: boolean; deposit: bigint; revealed: boolean };
type Via = "metamask" | "hızlı" | "bot" | "zincir";
type FeedKind = "commit" | "reveal" | "settle";
type FeedItem = {
  hash: Hash;
  kind: FeedKind;
  dropId?: bigint;
  who?: Address;
  amount?: bigint; // reveal: teklif · settle: kazanan teklif
  deposit?: bigint; // commit: kilitlenen teminat
  leading?: boolean;
  fee?: bigint;
  ms?: number;
  block?: bigint;
  status: "pending" | "success" | "reverted";
  via: Via;
  at: number;
};
type Toast = { id: number; kind: "ok" | "err" | "info"; title: string; body?: string };
type Step = { hash?: Hash; ms?: number; block?: bigint; status: "bekliyor" | "gönderildi" | "tamam" | "reddedildi" | "hata"; note?: string };
type RushRow = { bot: Address; bid: bigint; deposit: bigint; commit: Step; reveal: Step; leading?: boolean };
type Rush = { phase: "idle" | "hazırlık" | "mühür" | "bekle" | "açılış" | "sonuç" | "bitti"; msg?: string; rows: RushRow[]; dropId?: bigint; winner?: Address; winBid?: bigint };
type Actor = { kind: "mm"; address: Address } | { kind: "local"; account: PrivateKeyAccount };

/* ════════════════════════════ Zincir istemcisi & yardımcılar ════════════════════════════ */

const publicClient = createPublicClient({
  chain: CHAIN,
  // Her adres bir kez denenir, hata verirse hemen sıradakine geçilir; hepsi düşerse baştan 3 kez daha
  transport: fallback(
    RPC_URLS.map((url) => http(url, { batch: { batchSize: 100, wait: 8 }, retryCount: 0 })),
    { retryCount: 3, retryDelay: 200 },
  ),
  pollingInterval: POLL_MS,
  cacheTime: POLL_MS,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
/** Küçük tutarlar 0,00'a yuvarlanmasın: en az 2 anlamlı basamak göster (en fazla 6 ondalık). */
const autoDec = (x: number, dec: number) => {
  const a = Math.abs(x);
  if (a === 0 || a >= 10 ** -dec) return dec;
  return Math.min(6, Math.max(dec, Math.ceil(-Math.log10(a)) + 1));
};
const monNum = (x: number, dec = 4) => {
  const d = autoDec(x, dec);
  return x.toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
};
const mon = (wei: bigint, dec = 4) => monNum(Number(formatEther(wei)), dec);
const toWei = (x: number) => parseEther(x.toFixed(8));
const parseMon = (s: string) => parseEther(s.trim().replace(",", "."));
const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;
const ZERO = "0x0000000000000000000000000000000000000000";
const feeOf = (bid: bigint) => (bid * 500n) / 10_000n;
const newSecret = (): Hex => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
const sealOf = (dropId: bigint, who: Address, amount: bigint, secret: Hex) =>
  keccak256(encodePacked(["uint256", "address", "uint256", "bytes32"], [dropId, who, amount, secret]));
/** Teminat = teklif + rastgele %5–35 pay (yukarı yuvarlanır): zincirde görünen teminattan teklif tahmin edilemesin. */
const padDeposit = (amount: bigint) => {
  const pct = 5n + BigInt(Math.floor(Math.random() * 31));
  return amount + (amount * pct) / 100n;
};
function phaseOf(d: Drop, nowSec: number): Phase {
  if (d.settled) return "done";
  if (nowSec < Number(d.commitEndTime)) return "commit";
  if (nowSec < Number(d.revealEndTime)) return "reveal";
  return "settle";
}
const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const ms = `${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
  if (h >= 24) return `${Math.floor(h / 24)} gün ${h % 24} sa`;
  return h ? `${h}:${ms}` : ms;
};

const ERR_TR: Record<string, string> = {
  NotOwner: "Sadece kontrat sahibi",
  InvalidPrice: "Taban fiyat 0'dan büyük olmalı",
  PhaseTooShort: "Her aşama en az 10 saniye olmalı",
  DropNotFound: "İhale bulunamadı",
  CommitClosed: "Mühür süresi doldu — artık teklif verilemez",
  RevealNotOpen: "Mühür süresi bitmeden zarf açılamaz",
  RevealClosed: "Zarf açma süresi doldu",
  DepositTooLow: "Teklif taban fiyatın altında",
  EmptyHash: "Mühür boş",
  AlreadyCommitted: "Bu ihaleye zaten mühürlü teklif verdin",
  NoCommitment: "Bu ihalede mührün yok",
  AlreadyRevealed: "Zarfın zaten açıldı",
  HashMismatch: "Mühür tutmadı (tutar ya da gizli anahtar farklı)",
  InvalidBid: "Teklif taban fiyatın altında ya da teminattan büyük",
  NotEnded: "İhale henüz bitmedi",
  AlreadySettled: "İhale zaten sonuçlandı",
  NothingToWithdraw: "Geri alınacak tutar yok",
  TransferFailed: "MON transferi başarısız",
};

function findRevertData(e: unknown, depth = 0): Hex | undefined {
  if (!e || typeof e !== "object" || depth > 8) return;
  const o = e as Record<string, unknown>;
  for (const k of ["data", "raw"]) {
    const v = o[k];
    if (typeof v === "string" && v.startsWith("0x") && v.length >= 10) return v as Hex;
    if (v && typeof v === "object") {
      const r = findRevertData(v, depth + 1);
      if (r) return r;
    }
  }
  return findRevertData(o.cause, depth + 1);
}

function humanError(e: unknown): string {
  if (e instanceof BaseError) {
    if (e.walk((x) => x instanceof UserRejectedRequestError)) return "İşlem cüzdanda iptal edildi";
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = rev?.data?.errorName;
    if (name) return ERR_TR[name] ?? name;
  }
  const raw = findRevertData(e);
  if (raw) {
    try {
      const d = decodeErrorResult({ abi: SEALED_ABI, data: raw });
      return ERR_TR[d.errorName] ?? d.errorName;
    } catch {}
  }
  const msg = e instanceof BaseError ? `${e.shortMessage} ${e.details ?? ""}` : e instanceof Error ? e.message : String(e);
  if (/rate limit|exceeds defined limit|too many requests|\b429\b/i.test(msg)) return "Ağ şu an çok yoğun, birkaç saniye sonra tekrar dene";
  if (/already pending|-32002/i.test(msg)) return "MetaMask'te bekleyen bir istek var: MetaMask penceresini açıp onu tamamla ya da reddet";
  if (/insufficient (funds|balance)/i.test(msg)) return "Bakiye yetersiz (teminat + ağ ücreti)";
  if (/nonce/i.test(msg)) return "İşlem sırası (nonce) çakıştı — tekrar dene";
  if (/failed to fetch|network ?error|fetch failed|timed? ?out|took too long/i.test(msg)) return "Ağa ulaşılamadı, bağlantını kontrol edip tekrar dene";
  if (/chain ?id|does not match the target chain|chain mismatch/i.test(msg)) return "MetaMask başka bir ağda: Monad Testnet'e geç";
  return e instanceof BaseError ? e.shortMessage : msg;
}

/** Kullanıcıya gösterilecek ayrıntılı hata metni (MetaMask/RPC mesajı dahil). */
const CANCELLED_BODY = "MetaMask\u2019te iptal ettin. Zincire hiçbir şey gönderilmedi, cüzdanından para çıkmadı.";

/** Kullanıcı MetaMask'te işlemi reddetti mi? (hata değil, vazgeçme) */
function isUserRejected(e: unknown): boolean {
  if (e instanceof BaseError && e.walk((x) => x instanceof UserRejectedRequestError)) return true;
  const code = (e as { code?: number } | null)?.code;
  return code === 4001 || /user (rejected|denied)/i.test(e instanceof Error ? e.message : String(e));
}

function errorDetail(e: unknown): string {
  const base = humanError(e);
  const raw = e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e);
  if (base !== raw) return base; // zaten Türkçe ve anlaşılır
  if (e instanceof BaseError) {
    const extra = [e.details, e.walk()?.message].filter((x): x is string => !!x && !base.includes(x));
    return extra.length ? `${base} — ${extra[0].slice(0, 220)}` : base;
  }
  return base;
}

/* ─── Gönderim katmanı: ölçüm + Monad reserve balance koruması ─── */

const lastBlockOf = new Map<string, bigint>();
const inflightOf = new Map<string, Set<Promise<TransactionReceipt>>>();
let feeCache: { at: number; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null = null;

async function getFees(force = false) {
  if (!force && feeCache && Date.now() - feeCache.at < 15_000) return feeCache;
  const f = await publicClient.estimateFeesPerGas();
  feeCache = { at: Date.now(), maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas };
  return feeCache;
}

/**
 * Monad reserve balance: 10 MON altındaki bir EOA, son k=3 blokta başka tx gönderdiyse
 * değer taşıyan tx'i revert olur. Aynı cüzdandan ardışık alımlarda 4 blok bekleriz.
 */
async function reserveGuard(addr: Address, onWait?: () => void) {
  const k = addr.toLowerCase();
  const pend = inflightOf.get(k);
  if (pend && pend.size) {
    onWait?.();
    await Promise.allSettled([...pend]);
  }
  const last = lastBlockOf.get(k);
  if (last === undefined) return;
  let told = !!(pend && pend.size);
  for (let i = 0; i < 100; i++) {
    const bn = await publicClient.getBlockNumber({ cacheTime: 0 });
    if (bn >= last + RESERVE_GAP_BLOCKS) return;
    if (!told) {
      onWait?.();
      told = true;
    }
    await sleep(POLL_MS);
  }
}

/** Hızlı cüzdan ücreti karşılayamıyorsa RPC'nin anlaşılmaz hatası yerine açık bir mesaj ver. */
async function assertBurnerFunds(addr: Address, gas: bigint, maxFeePerGas: bigint, value = 0n) {
  const need = gas * maxFeePerGas + value;
  const bal = await publicClient.getBalance({ address: addr });
  if (bal < need)
    throw new Error(
      `Hızlı cüzdanda yeterli MON yok: ~${mon(need, 3)} MON gerekli, ${mon(bal, 3)} var. Cüzdan sayfasından 'Yükle' ile MetaMask'tan MON aktar ya da hızlı cüzdanı kapatıp MetaMask'la devam et.`,
    );
}

async function sendLocal(
  account: PrivateKeyAccount,
  req: { to: Address; data?: Hex; value?: bigint; gas: bigint },
  nonce?: number,
) {
  const fees = await getFees();
  await assertBurnerFunds(account.address, req.gas, fees.maxFeePerGas, req.value ?? 0n);
  const n = nonce ?? (await publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }));
  const serializedTransaction = await account.signTransaction({
    chainId: CHAIN.id,
    type: "eip1559",
    to: req.to,
    data: req.data,
    value: req.value ?? 0n,
    gas: req.gas,
    nonce: n,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const t0 = performance.now(); // ölçüm: imzalı tx ağa gönderildiği an
  const hash = await publicClient.sendRawTransaction({ serializedTransaction });
  return { hash, t0 };
}

async function sendTx(actor: Actor, wallet: WalletClient | null, req: { to: Address; data?: Hex; value?: bigint; gas?: bigint }) {
  if (actor.kind === "mm") {
    if (!wallet) throw new Error("Cüzdan bağlı değil");
    // Gas ve ücretleri kendi RPC'mizden önceden doldur: yoksa viem bunları MetaMask'in
    // RPC'sinden (eth_getBlockByNumber / eth_estimateGas) sorar, o da sık sık 429 döner.
    const [fees, gas] = await Promise.all([
      getFees(true),
      req.gas ??
        publicClient
          .estimateGas({ account: actor.address, to: req.to, data: req.data, value: req.value })
          .then((g) => (g * 125n) / 100n),
    ]);
    for (let attempt = 0; ; attempt++) {
      try {
        const hash = await wallet.sendTransaction({
          account: actor.address,
          chain: CHAIN,
          to: req.to,
          data: req.data,
          value: req.value,
          gas,
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        });
        return { hash, t0: performance.now(), from: actor.address }; // ölçüm: MetaMask yayınladığı an
      } catch (e) {
        // MetaMask'in RPC'si hız sınırına takıldıysa kısa bekleyip yeniden dene
        const msg = e instanceof Error ? e.message : String(e);
        if (attempt < 3 && /rate limit|exceeds defined limit|429/i.test(msg)) {
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
  }
  const gas =
    req.gas ??
    ((await publicClient.estimateGas({ account: actor.account.address, to: req.to, data: req.data, value: req.value })) * 125n) / 100n;
  const { hash, t0 } = await sendLocal(actor.account, { ...req, gas });
  return { hash, t0, from: actor.account.address };
}

/**
 * Ortak makbuz poller'ı: bekleyen TÜM tx'lerin makbuzları POLL_MS'de bir, TEK HTTP batch'te sorulur.
 * (Hücumda 12 tx olsa da RPC'ye saniyede ~4 istek gider.)
 */
type Waiter = { resolve: (r: TransactionReceipt) => void; reject: (e: unknown) => void; deadline: number };
const waiters = new Map<Hash, Waiter[]>();
let pollerOn = false;
function waitReceipt(hash: Hash, timeoutMs = 90_000): Promise<TransactionReceipt> {
  return new Promise((resolve, reject) => {
    const arr = waiters.get(hash) ?? [];
    arr.push({ resolve, reject, deadline: Date.now() + timeoutMs });
    waiters.set(hash, arr);
    if (!pollerOn) void runReceiptPoller();
  });
}
async function runReceiptPoller() {
  pollerOn = true;
  try {
    while (waiters.size) {
      const hashes = [...waiters.keys()];
      const res = await Promise.allSettled(hashes.map((hash) => publicClient.getTransactionReceipt({ hash })));
      res.forEach((r, i) => {
        const h = hashes[i];
        const ws = waiters.get(h);
        if (!ws) return;
        if (r.status === "fulfilled" && r.value) {
          waiters.delete(h);
          ws.forEach((w) => w.resolve(r.value));
        } else if (Date.now() > ws[0].deadline) {
          waiters.delete(h);
          ws.forEach((w) => w.reject(new Error("Onay zaman aşımı (RPC yoğun olabilir)")));
        }
      });
      if (waiters.size) await sleep(POLL_MS);
    }
  } finally {
    pollerOn = false;
  }
}

/** Makbuzu bekler, yayın→onay süresini ms olarak döndürür. */
async function confirm(hash: Hash, t0: number, from: Address) {
  const k = from.toLowerCase();
  const p = waitReceipt(hash);
  if (!inflightOf.has(k)) inflightOf.set(k, new Set());
  inflightOf.get(k)!.add(p);
  try {
    const receipt = await p;
    const ms = Math.round(performance.now() - t0);
    const prev = lastBlockOf.get(k) ?? 0n;
    if (receipt.blockNumber > prev) lastBlockOf.set(k, receipt.blockNumber);
    return { receipt, ms };
  } finally {
    inflightOf.get(k)?.delete(p);
  }
}

/** Cüzdan başına gönderim kilidi: aynı cüzdandan eşzamanlı tıklar nonce çakışması yaşamasın. */
const sendLocks = new Map<string, Promise<void>>();
async function withLock<T>(addr: Address, fn: () => Promise<T>): Promise<T> {
  const k = addr.toLowerCase();
  const prev = sendLocks.get(k) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chained = prev.then(() => mine);
  sendLocks.set(k, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (sendLocks.get(k) === chained) sendLocks.delete(k);
  }
}

/** Kilit + (gerekirse) reserve bekleme + gönderim + makbuz takibini başlatır. */
async function sendGuarded(
  actor: Actor,
  wallet: WalletClient | null,
  build: () => Promise<{ to: Address; data?: Hex; value?: bigint; gas?: bigint }>,
  opts: { guard: boolean; onWait?: () => void },
) {
  const from = actor.kind === "mm" ? actor.address : actor.account.address;
  return withLock(from, async () => {
    if (opts.guard) await reserveGuard(from, opts.onWait);
    const req = await build();
    const { hash, t0 } = await sendTx(actor, wallet, req);
    const done = confirm(hash, t0, from);
    return { hash, t0, from, req, done };
  });
}

function loadBots(n: number): PrivateKeyAccount[] {
  let keys: Hex[] = [];
  try {
    keys = JSON.parse(localStorage.getItem(LS.bots) || "[]");
  } catch {}
  while (keys.length < n) keys.push(generatePrivateKey());
  localStorage.setItem(LS.bots, JSON.stringify(keys));
  return keys.slice(0, n).map((k) => privateKeyToAccount(k));
}
function storedBots(): PrivateKeyAccount[] {
  try {
    return (JSON.parse(localStorage.getItem(LS.bots) || "[]") as Hex[]).map((k) => privateKeyToAccount(k));
  } catch {
    return [];
  }
}

/* ════════════════════════════ Sayfa ════════════════════════════ */

export default function Page() {
  const [mounted, setMounted] = useState(false);
  const [now, setNow] = useState(0);
  const offsetRef = useRef(0); // zincir saati - yerel saat (ms)

  const [account, setAccount] = useState<Address | null>(null);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const walletRef = useRef<WalletClient | null>(null);

  const [contract, setContract] = useState<Address | null>(null);
  const [addrInput, setAddrInput] = useState("");
  const [drops, setDrops] = useState<Drop[]>([]);
  /** Lot listesi hangi kontrat için zincirden gerçekten okundu (boş liste ≠ yüklenmedi). */
  const [dropsFor, setDropsFor] = useState<Address | null>(null);
  const [mine, setMine] = useState<Record<string, Mine>>({});
  const [treasury, setTreasury] = useState<bigint>(0n);
  const [stuck, setStuck] = useState<bigint>(0n); // gönderilemeyip kontratta bekleyen ödemem
  const [owner, setOwner] = useState<Address | null>(null);
  const [mmBal, setMmBal] = useState<bigint | null>(null);

  const [burner, setBurner] = useState<PrivateKeyAccount | null>(null);
  const [burnerBal, setBurnerBal] = useState<bigint | null>(null);
  const [fastMode, setFastMode] = useState(false);
  const [topUp, setTopUp] = useState("1");
  const [scale, setScale] = useState(0.1);

  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pendingDrops, setPendingDrops] = useState<Record<string, string>>({});
  const [bidInput, setBidInput] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const [botCount, setBotCount] = useState(6);
  const [botBal, setBotBal] = useState<bigint | null>(null);
  const [rush, setRush] = useState<Rush>({ phase: "idle", rows: [] });

  const [form, setForm] = useState<{ name: string; detail: string; category: Category; condition: Condition; min: string }>({
    name: "",
    detail: "",
    category: "Kulaklık",
    condition: "Kutusu açılmamış",
    min: "0,05",
  });

  const [view, setView] = useState<View>("salon");
  const [menuOpen, setMenuOpen] = useState(false);
  const [cat, setCat] = useState<Category | "Hepsi">("Hepsi");
  const [search, setSearch] = useState("");

  // Polling fonksiyonları için güncel değerler
  const contractRef = useRef(contract);
  const accountRef = useRef(account);
  const burnerRef = useRef(burner);
  const fastRef = useRef(fastMode);
  const dropsRef = useRef(drops);
  contractRef.current = contract;
  accountRef.current = account;
  burnerRef.current = burner;
  fastRef.current = fastMode;
  dropsRef.current = drops;

  /* ─── Toast ─── */
  const toastId = useRef(0);
  const toast = useCallback((kind: Toast["kind"], title: string, body?: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, kind, title, body }].slice(-5));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 6500 : 5500);
  }, []);

  /** Hata bildirimi: MetaMask'te vazgeçme sakin bilgi notu, gerçek hata kırmızı not. */
  const fail = (title: string, e: unknown, cancelledTitle: string) => {
    if (isUserRejected(e)) return toast("info", cancelledTitle, CANCELLED_BODY);
    console.warn(`${title}:`, e);
    toast("err", title, errorDetail(e));
  };

  /* ─── Feed ─── */
  const upsertFeed = useCallback((hash: Hash, patch: Partial<FeedItem>, via: Via) => {
    setFeed((prev) => {
      const i = prev.findIndex((x) => x.hash === hash);
      // Geçmiş sonradan tarandığı için blok sırasına dizilir (bekleyenler en üstte)
      if (i === -1)
        return [{ hash, kind: "commit", status: "pending", via, at: Date.now(), ...patch } as FeedItem, ...prev]
          .sort((a, b) => (a.block === b.block ? 0 : a.block === undefined ? -1 : b.block === undefined ? 1 : b.block > a.block ? 1 : -1))
          .slice(0, 120);
      const copy = prev.slice();
      const merged = { ...copy[i] };
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) (merged as Record<string, unknown>)[k] = v;
      copy[i] = merged;
      return copy;
    });
  }, []);

  /* ─── İlk yükleme: saat, localStorage ─── */
  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    const saved = localStorage.getItem(LS.contract) ?? "";
    if (IS_LOCAL && isAddress(ENV_CONTRACT)) setContract(ENV_CONTRACT as Address);
    else setContract(isAddress(saved) ? saved : isAddress(ENV_CONTRACT) ? (ENV_CONTRACT as Address) : null);
    let pk = localStorage.getItem(LS.burner) as Hex | null;
    if (!pk && IS_LOCAL) {
      pk = generatePrivateKey();
      localStorage.setItem(LS.burner, pk);
    }
    if (pk) setBurner(privateKeyToAccount(pk));
    setFastMode(!!pk && (IS_LOCAL || localStorage.getItem(LS.fast) === "1"));
    const sc = Number(localStorage.getItem(LS.scale));
    if (SCALES.includes(sc)) setScale(sc);
    return () => clearInterval(id);
  }, []);

  /* ─── Yerel gösteri: zincir her açılışta sıfırdan başlar ─── */
  useEffect(() => {
    if (!IS_LOCAL) return;
    publicClient
      .getBlock({ blockNumber: 0n })
      .then((g) => {
        if (localStorage.getItem("dropt.local.genesis") === g.hash) return;
        // Yeni zincir: eski zincirden kalan zarf anahtarları yanlış "teklif verdin" gösterir
        Object.keys(localStorage)
          .filter((k) => k.startsWith("dropt_secret_"))
          .forEach((k) => localStorage.removeItem(k));
        localStorage.setItem("dropt.local.genesis", g.hash!);
      })
      .catch(() => {});
  }, []);
  /* ─── Menü: görünüm adres çubuğundaki #bölüm ile eşleşir (geri tuşu çalışır) ─── */
  useEffect(() => {
    const sync = () => {
      const h = window.location.hash.slice(1);
      setView(isView(h) ? h : h === "kayit" ? "gosteri" : "salon"); // #kayit: eski bağlantılar
      window.scrollTo(0, 0);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  const go = (v: View) => {
    setMenuOpen(false);
    window.location.hash = v;
  };

  /* ─── Güvenlik ağı: hiçbir yerde yakalanmamış bir hata kalırsa ham ekran yerine not göster ─── */
  useEffect(() => {
    const onRejection = (ev: PromiseRejectionEvent) => {
      ev.preventDefault();
      if (isUserRejected(ev.reason)) return toast("info", "İşlem yapılmadı", CANCELLED_BODY);
      console.warn("Yakalanmamış hata:", ev.reason);
      toast("err", "Bir şeyler ters gitti", errorDetail(ev.reason));
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, [toast]);

  /* ─── Zincir saati senkronu (geri sayımlar zincirle aynı aksın) ─── */
  useEffect(() => {
    const sync = async () => {
      try {
        const t1 = Date.now();
        const b = await publicClient.getBlock({ blockTag: "latest" });
        const t2 = Date.now();
        offsetRef.current = Number(b.timestamp) * 1000 + 500 - (t1 + t2) / 2;
      } catch {}
    };
    sync();
    const id = setInterval(sync, 20_000);
    return () => clearInterval(id);
  }, []);

  /* ─── MetaMask dinleyicileri ─── */
  useEffect(() => {
    const eth = window.ethereum;
    if (!eth) return;
    walletRef.current = createWalletClient({ chain: CHAIN, transport: custom(eth) });
    eth.request({ method: "eth_accounts" }).then((a) => a?.[0] && setAccount(a[0])).catch(() => {});
    eth.request({ method: "eth_chainId" }).then((id) => setWalletChainId(parseInt(id, 16))).catch(() => {});
    const onAcc = (a: Address[]) => setAccount(a?.[0] ?? null);
    const onChain = (id: string) => setWalletChainId(parseInt(id, 16));
    eth.on("accountsChanged", onAcc);
    eth.on("chainChanged", onChain);
    return () => {
      eth.removeListener("accountsChanged", onAcc);
      eth.removeListener("chainChanged", onChain);
    };
  }, []);

  /* ─── Periyodik yenileme: tek HTTP batch ─── */
  const refreshing = useRef(false);
  const latestRef = useRef<bigint | null>(null);
  const logsFromRef = useRef<bigint | null>(null); // sıradaki taranmamış blok
  const logGapsRef = useRef<[bigint, bigint][]>([]); // taranacak parçalar, yeniden eskiye
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    const c = contractRef.current;
    const acc = accountRef.current;
    const bu = burnerRef.current;
    const me = fastRef.current && bu ? bu.address : acc;
    const bots = storedBots();
    const latestKnown = latestRef.current;
    // Yeni bloklar kuyruğun başına parça parça eklenir; her turda en yeni birkaç parça sorulur
    if (c && latestKnown !== null) {
      const oldest = latestKnown > FIRST_LOOKBACK ? latestKnown - FIRST_LOOKBACK : 0n;
      const from = logsFromRef.current !== null && logsFromRef.current > oldest ? logsFromRef.current : oldest;
      const fresh: [bigint, bigint][] = [];
      for (let to = latestKnown; to >= from; to -= LOG_RANGE) fresh.push([to - LOG_RANGE + 1n > from ? to - LOG_RANGE + 1n : from, to]);
      logGapsRef.current = [...fresh, ...logGapsRef.current];
      logsFromRef.current = latestKnown + 1n;
    }
    const chunks = c ? logGapsRef.current.splice(0, LOG_CHUNKS) : [];
    const logsP = Promise.allSettled(
      chunks.map(([fromBlock, toBlock]) => publicClient.getContractEvents({ address: c!, abi: SEALED_ABI, fromBlock, toBlock })),
    );
    // Benim teklif durumum: bitmemişler + son 9 + bu tarayıcıdan zarf verdiğim ihaleler
    const settledIds = dropsRef.current.filter((d) => d.settled).map((d) => d.id);
    const watch = dropsRef.current
      .filter((d) => !d.settled)
      .map((d) => d.id)
      .concat(settledIds.filter((id, i) => i >= settledIds.length - 9 || (!!c && !!me && !!loadSealed(c, id, me))));
    const bnP = publicClient.getBlockNumber();
    const readsP = Promise.all([
      c ? publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "getAllDrops" }) : Promise.resolve(null),
      c ? publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "treasuryBalance" }) : Promise.resolve(null),
      acc ? publicClient.getBalance({ address: acc }) : Promise.resolve(null),
      bu ? publicClient.getBalance({ address: bu.address }) : Promise.resolve(null),
      Promise.all(bots.map((b) => publicClient.getBalance({ address: b.address }))),
      c && me
        ? Promise.all(
            watch.map((id) =>
              Promise.all([
                publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "commitments", args: [id, me] }),
                publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "deposits", args: [id, me] }),
                publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "revealed", args: [id, me] }),
              ]),
            ),
          )
        : Promise.resolve(null),
      c && me ? publicClient.readContract({ address: c, abi: SEALED_ABI, functionName: "pendingWithdrawals", args: [me] }) : Promise.resolve(0n),
    ]);
    readsP.catch(() => {});
    try {
      const [bnR, logsR] = await Promise.all([bnP.then((v) => v, () => null), logsP]);
      // Bu sırada kontrat değiştiyse sonuçlar eski kontrata aittir
      if (c === contractRef.current) {
        // Alınamayan parça kaybolmasın: sonraki turda yeniden denenir
        logGapsRef.current = [...chunks.filter((_, i) => logsR[i].status === "rejected"), ...logGapsRef.current];
        for (const l of logsR.flatMap((x) => (x.status === "fulfilled" ? x.value : []))) {
          if (!l.transactionHash) continue;
          const base = { block: l.blockNumber ?? undefined, status: "success" as const };
          if (l.eventName === "BidCommitted")
            upsertFeed(l.transactionHash, { ...base, kind: "commit", dropId: l.args.dropId, who: l.args.bidder, deposit: l.args.deposit }, "zincir");
          else if (l.eventName === "BidRevealed")
            upsertFeed(
              l.transactionHash,
              { ...base, kind: "reveal", dropId: l.args.dropId, who: l.args.bidder, amount: l.args.bidAmount, leading: l.args.leading },
              "zincir",
            );
          else if (l.eventName === "DropSettled")
            upsertFeed(
              l.transactionHash,
              {
                ...base,
                kind: "settle",
                dropId: l.args.dropId,
                who: l.args.winner,
                amount: (l.args.sellerAmount ?? 0n) + (l.args.fee ?? 0n),
                fee: l.args.fee,
              },
              "zincir",
            );
        }
      }
      if (bnR !== null) latestRef.current = bnR;
    } catch {}
    try {
      const [all, tb, mb, bb, botBals, my, waiting] = await readsP;
      if (all && c === contractRef.current) {
        setDrops(all.map((d) => ({ ...d })));
        setDropsFor(c);
      }
      if (tb !== null) setTreasury(tb);
      setMmBal(mb);
      setBurnerBal(bb);
      setStuck(waiting);
      setBotBal(bots.length ? botBals.reduce((a, b) => a + b, 0n) : null);
      if (my) {
        const m: Record<string, Mine> = {};
        watch.forEach((id, i) => {
          const [h, dep, rev] = my[i];
          m[id.toString()] = { committed: h !== "0x" + "00".repeat(32), deposit: dep, revealed: rev };
        });
        setMine(m);
      } else setMine({});
    } catch {
      /* RPC anlık hata verebilir; bir sonraki turda tekrar */
    } finally {
      refreshing.current = false;
    }
  }, [upsertFeed]);

  const fundingRef = useRef(false);
  const startDemoRef = useRef<(l: (typeof DEMO_LOTS)[number]) => Promise<boolean>>(async () => false);
  const autoTriedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!IS_LOCAL || !burner || burnerBal === null || burnerBal >= parseEther("5") || fundingRef.current) return;
    fundingRef.current = true;
    // Musluk zincirle birlikte açılır; sayfa ondan önce yüklendiyse birkaç kez yeniden dener
    const tryFund = (attempt: number) =>
      fetch(`${FAUCET}/fund?to=${burner.address}&amt=100`)
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          fundingRef.current = false;
          refresh();
        })
        .catch(() => {
          if (attempt < 20) setTimeout(() => tryFund(attempt + 1), 1500);
          else fundingRef.current = false;
        });
    tryFund(0);
  }, [burner, burnerBal, refresh]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh, contract, account, burner, fastMode]);

  useEffect(() => {
    setOwner(null);
    setDrops([]);
    setDropsFor(null);
    setFeed([]);
    logsFromRef.current = null;
    logGapsRef.current = [];
    if (!contract) return;
    (async () => {
      try {
        const code = await publicClient.getCode({ address: contract });
        if (!code || code === "0x") {
          localStorage.removeItem(LS.contract);
          setContract(null);
          toast("err", "Bu adreste kontrat yok", `${short(contract)} bir cüzdan adresi. 'Kontratı yayınla' ile yeni kontrat yayınla.`);
          return;
        }
        await publicClient.readContract({ address: contract, abi: SEALED_ABI, functionName: "nextDropId" });
        setOwner(await publicClient.readContract({ address: contract, abi: SEALED_ABI, functionName: "owner" }));
      } catch {
        toast("err", "Kontrat okunamadı", "Bu adres mühürlü ihale (DroptSealed) kontratı olmayabilir ya da RPC yoğun. Kurallar ve kontrat sayfasından değiştirebilirsin.");
      }
    })();
  }, [contract, toast]);

  /* ════════════════ Eylemler ════════════════ */

  const chainNowSec = () => (Date.now() + offsetRef.current) / 1000;
  const wrongChain = !!account && walletChainId !== null && walletChainId !== CHAIN.id;

  const switchChain = async (quiet = false) => {
    const w = walletRef.current;
    if (!w) return false;
    try {
      await w.switchChain({ id: CHAIN.id });
      return true;
    } catch (e) {
      if (isUserRejected(e)) {
        if (!quiet) toast("info", "Ağ değiştirilmedi", "MetaMask'te iptal ettin. İşlem yapmak için Monad Testnet'e geçmen gerekiyor.");
        return false;
      }
      try {
        await w.addChain({ chain: CHAIN });
        await w.switchChain({ id: CHAIN.id });
        return true;
      } catch (e2) {
        fail("Monad Testnet eklenemedi", e2, "Monad Testnet eklenmedi");
        return false;
      }
    }
  };

  const connect = async () => {
    const eth = window.ethereum;
    if (!eth) return toast("err", "MetaMask bulunamadı", "Tarayıcına MetaMask eklentisini kur.");
    const w = createWalletClient({ chain: CHAIN, transport: custom(eth) });
    walletRef.current = w;
    try {
      const [a] = await w.requestAddresses();
      setAccount(a);
      await switchChain();
    } catch (e) {
      fail("Bağlanılamadı", e, "MetaMask bağlanmadı");
    }
  };

  const actor = (): Actor | null => {
    if (fastMode && burner) return { kind: "local", account: burner };
    if (account && walletRef.current) return { kind: "mm", address: account };
    return null;
  };
  const addrOf = (a: Actor) => (a.kind === "mm" ? a.address : a.account.address);

  const requireReady = (needMM = false): Actor | null => {
    if (!contract) {
      toast("err", "Önce kontratı kur", "Yayınla ya da adres yapıştır.");
      return null;
    }
    if (needMM || !fastMode) {
      if (!account) {
        toast("err", "Cüzdan bağlı değil", "Cüzdan sayfasından MetaMask'ı bağla ya da hızlı cüzdanı aç.");
        return null;
      }
      if (wrongChain) {
        toast("err", "Yanlış ağ", "MetaMask'ı Monad Testnet'e geçir.");
        return null;
      }
    }
    if (needMM) return { kind: "mm", address: account! };
    return actor();
  };

  /** MetaMask'ın gerçekten Monad Testnet'te olduğundan emin ol (state'e güvenmeden). */
  const ensureChain = async () => {
    const w = walletRef.current;
    if (!w) throw new Error("Cüzdan bağlı değil");
    const id = await w.getChainId();
    if (id !== CHAIN.id) {
      // Ağ değişimini reddederse bu bir vazgeçmedir: çağıran "iptal edildi" notu gösterir
      if (!(await switchChain(true))) throw Object.assign(new Error("User rejected the chain switch"), { code: 4001 });
      const id2 = await w.getChainId();
      if (id2 !== CHAIN.id) throw new Error(`MetaMask şu an chain ${id2} üzerinde; Monad Testnet'e (10143) geç.`);
    }
    setWalletChainId(CHAIN.id);
  };

  /* ─── Deploy: MetaMask ya da (hızlı cüzdan açıksa) popup'sız ─── */
  const deploy = async () => {
    const useBurner = fastMode && burner;
    if (!useBurner && (!account || !walletRef.current)) return toast("err", "Önce MetaMask'ı bağla");
    setBusy("deploy");
    try {
      let gas = 1_700_000n;
      const from = useBurner ? burner!.address : account!;
      try {
        gas = ((await publicClient.estimateGas({ account: from, data: SEALED_BYTECODE })) * 12n) / 10n;
      } catch {}
      let hash: Hash;
      let t0 = performance.now();
      if (useBurner) {
        const fees = await getFees(true);
        await assertBurnerFunds(from, gas, fees.maxFeePerGas);
        const nonce = await publicClient.getTransactionCount({ address: from, blockTag: "pending" });
        const serializedTransaction = await burner!.signTransaction({
          chainId: CHAIN.id,
          type: "eip1559",
          data: SEALED_BYTECODE,
          gas,
          nonce,
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        });
        t0 = performance.now();
        hash = await publicClient.sendRawTransaction({ serializedTransaction });
      } else {
        await ensureChain();
        hash = await walletRef.current!.deployContract({ abi: SEALED_ABI, bytecode: SEALED_BYTECODE, account: account!, chain: CHAIN, gas });
        t0 = performance.now();
      }
      const { receipt, ms } = await confirm(hash, t0, from);
      if (!receipt.contractAddress) throw new Error("Kontrat adresi alınamadı");
      localStorage.setItem(LS.contract, receipt.contractAddress);
      setContract(receipt.contractAddress);
      toast("ok", `Mühürlü ihale kontratı yayında • ${ms}ms`, receipt.contractAddress);
    } catch (e) {
      fail("Deploy başarısız", e, "Kontrat yayınlanmadı");
    } finally {
      setBusy(null);
    }
  };

  const useAddress = async () => {
    const a = addrInput.trim();
    if (!isAddress(a)) return toast("err", "Geçersiz adres");
    try {
      const code = await publicClient.getCode({ address: a });
      if (!code || code === "0x")
        return toast("err", "Bu bir kontrat adresi değil", "Cüzdan adresi yapıştırılmış olabilir. Önce 'Kontratı yayınla' ile yayınla.");
    } catch {
      return toast("err", "Adres kontrol edilemedi", "RPC yoğun olabilir, birkaç saniye sonra tekrar dene.");
    }
    localStorage.setItem(LS.contract, a);
    setContract(a);
  };

  /* ─── İhale aç ─── */
  type DropInput = { title: string; min: bigint; commit: bigint; reveal: bigint };

  const sendCreates = async (act: Actor, items: DropInput[]) => {
    if (!contract) throw new Error("Kontrat yok");
    const datas = items.map((it) =>
      encodeFunctionData({ abi: SEALED_ABI, functionName: "createDrop", args: [it.title, it.min, it.commit, it.reveal] }),
    );
    const dones: Promise<{ receipt: TransactionReceipt; ms: number }>[] = [];
    if (act.kind === "local") {
      // Popup'sız: hepsi aynı anda (sadece gas harcar → reserve kuralına takılmaz)
      const from = act.account.address;
      // Gas başlık uzunluğuyla artar: tahmin en uzun başlığa göre yapılır
      const longest = datas.reduce((a, b) => (b.length > a.length ? b : a));
      const sent = await withLock(from, async () => {
        const est = await publicClient.estimateGas({ account: from, to: contract, data: longest });
        const gas = (est * 13n) / 10n + 20_000n;
        const nonce = await publicClient.getTransactionCount({ address: from, blockTag: "pending" });
        const res = await Promise.all(datas.map((data, i) => sendLocal(act.account, { to: contract, data, gas }, nonce + i)));
        return res.map((r) => confirm(r.hash, r.t0, from));
      });
      dones.push(...sent);
    } else {
      for (const data of datas) {
        const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
        dones.push(s.done);
      }
    }
    const results = await Promise.all(dones);
    const ids = results.flatMap(({ receipt }) =>
      parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "DropCreated" }).map((l) => l.args.dropId),
    );
    const avg = Math.round(results.reduce((a, r) => a + r.ms, 0) / results.length);
    return { ids, avg };
  };

  const createDrops = async (items: DropInput[], label: string): Promise<boolean> => {
    const act = requireReady();
    if (!act) return false;
    setBusy(label);
    try {
      const { ids, avg } = await sendCreates(act, items);
      toast("ok", `Lot ${ids.join(", ")} müzayedede • ${avg}ms`, items.map((i) => parseLot(i.title).name).join(", "));
      refresh();
      return true;
    } catch (e) {
      fail("Lot açılamadı", e, "Lot açılmadı");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const startDemo = (l: (typeof DEMO_LOTS)[number]) =>
    createDrops([{ title: l.title, min: parseEther(l.min), commit: BigInt(l.commit), reveal: BigInt(l.reveal) }], `demo-${l.key}`);
  startDemoRef.current = startDemo;

  const fillMarket = async () => {
    const start = Math.floor(Math.random() * SAMPLES.length);
    const items = Array.from({ length: 4 }, (_, i) => ({
      title: lotTitle(SAMPLES[(start + i) % SAMPLES.length]),
      min: toWei(SAMPLE_MIN * scale),
      commit: LOT_SECONDS,
      reveal: LOT_SECONDS,
    }));
    if (await createDrops(items, "market")) go("salon");
  };

  const changeScale = (v: number) => {
    setScale(v);
    localStorage.setItem(LS.scale, String(v));
  };

  const createManual = async () => {
    let item: DropInput;
    try {
      item = { title: lotTitle(form), min: parseMon(form.min), commit: LOT_SECONDS, reveal: LOT_SECONDS };
    } catch {
      return toast("err", "Taban fiyat geçersiz", "Örnek: 0,05");
    }
    if (item.min <= 0n) return toast("err", "Taban fiyat 0'dan büyük olmalı");
    if (await createDrops([item], "manual")) {
      setForm((f) => ({ ...f, name: "", detail: "" }));
      go("salon");
    }
  };

  const markPending = (d: Drop, v: string | null) =>
    setPendingDrops((p) => {
      const c = { ...p };
      if (v) c[d.id.toString()] = v;
      else delete c[d.id.toString()];
      return c;
    });

  /* ─── Faz 1: Mühürlü teklif (commit) ─── */
  const commit = async (d: Drop) => {
    const act = requireReady();
    if (!act || !contract) return;
    const raw = bidInput[d.id.toString()] ?? monNum(Number(formatEther((d.minPrice * 12n) / 10n)), 4).replace(/\./g, "");
    let amount: bigint;
    try {
      amount = parseMon(raw);
    } catch {
      return toast("err", "Teklif tutarı geçersiz");
    }
    if (amount < d.minPrice) return toast("err", "Teklif taban fiyatın altında", `En az ${mon(d.minPrice)} MON`);
    const me = addrOf(act);
    const via: Via = act.kind === "mm" ? "metamask" : "hızlı";
    const secret = newSecret();
    const deposit = padDeposit(amount);
    // Anahtar, işlem gönderilmeden ÖNCE kaydedilir: sekme kapansa bile zarf açılabilir
    localStorage.setItem(secretKey(contract, d.id, me), JSON.stringify({ amount: amount.toString(), secret, deposit: deposit.toString() } satisfies Sealed));
    markPending(d, "commit");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "commitBid", args: [d.id, sealOf(d.id, me, amount, secret)] });
      const { hash, done } = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data, value: deposit }), {
        guard: true,
        onWait: () => toast("info", "Monad reserve kuralı", "Aynı cüzdandan ardışık para transferi: 3 blok (~1 sn) sıraya alındı…"),
      });
      upsertFeed(hash, { kind: "commit", dropId: d.id, who: me, deposit }, via);
      const { receipt, ms } = await done;
      if (receipt.status !== "success") throw new Error("İşlem reddedildi");
      upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber }, via);
      toast("ok", `Teklifin mühürlendi • ${ms}ms`, `Kimse göremez — kurucu bile. Teminat ${mon(deposit)} MON kilitlendi (fazlası açınca iade). Blok #${receipt.blockNumber}`);
      refresh();
    } catch (e) {
      const m = humanError(e);
      if (!/zaten mühürlü/.test(m)) localStorage.removeItem(secretKey(contract, d.id, me));
      fail("Teklif yapılamadı", e, "Teklif verilmedi");
    } finally {
      markPending(d, null);
    }
  };

  /* ─── Faz 2: Zarfı aç (reveal) ─── */
  const reveal = async (d: Drop) => {
    const act = requireReady();
    if (!act || !contract) return;
    const me = addrOf(act);
    const s = loadSealed(contract, d.id, me);
    if (!s) return toast("err", "Gizli anahtar bu tarayıcıda yok", "Zarf, mührü veren tarayıcıdan açılabilir.");
    const via: Via = act.kind === "mm" ? "metamask" : "hızlı";
    markPending(d, "reveal");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "revealBid", args: [d.id, BigInt(s.amount), s.secret] });
      const { hash, done } = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      upsertFeed(hash, { kind: "reveal", dropId: d.id, who: me, amount: BigInt(s.amount) }, via);
      const { receipt, ms } = await done;
      if (receipt.status !== "success") throw new Error("İşlem reddedildi");
      const ev = parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "BidRevealed" })[0]?.args;
      upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber, leading: ev?.leading }, via);
      const refund = BigInt(s.deposit) - (ev?.leading ? BigInt(s.amount) : 0n);
      toast(
        "ok",
        `Zarf açıldı • ${ms}ms • ${mon(BigInt(s.amount))} MON`,
        ev?.leading
          ? `Şu an lidersin! Fazla teminat ${mon(refund)} MON anında iade edildi.`
          : `Lider değilsin — teminatın ${mon(refund)} MON anında iade edildi.`,
      );
      refresh();
    } catch (e) {
      fail("Zarf açılamadı", e, "Zarf açılmadı");
    } finally {
      markPending(d, null);
    }
  };

  /* ─── Faz 3: Sonuçlandır (settle) — herkes çağırabilir ─── */
  const settle = async (d: Drop) => {
    const act = requireReady();
    if (!act || !contract) return;
    const via: Via = act.kind === "mm" ? "metamask" : "hızlı";
    markPending(d, "settle");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "settleDrop", args: [d.id] });
      const { hash, done } = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      upsertFeed(hash, { kind: "settle", dropId: d.id }, via);
      const { receipt, ms } = await done;
      if (receipt.status !== "success") throw new Error("İşlem reddedildi");
      const ev = parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "DropSettled" })[0]?.args;
      const bid = ev ? ev.sellerAmount + ev.fee : 0n;
      upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber, who: ev?.winner, amount: bid, fee: ev?.fee }, via);
      toast(
        "ok",
        bid > 0n ? `İhale sonuçlandı • ${ms}ms • Kazanan ${short(ev?.winner)}` : `İhale teklifsiz kapandı • ${ms}ms`,
        bid > 0n ? `${mon(bid)} MON → Satıcıya %95 ${mon(ev!.sellerAmount)} · Dropt'a %5 ${mon(ev!.fee)}` : undefined,
      );
      refresh();
    } catch (e) {
      fail("Sonuçlandırılamadı", e, "Çekiç indirilmedi");
    } finally {
      markPending(d, null);
    }
  };

  const reclaim = async (d: Drop) => {
    const act = requireReady();
    if (!act || !contract) return;
    markPending(d, "reclaim");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "reclaimDeposit", args: [d.id] });
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      const { ms } = await s.done;
      toast("ok", `Teminat geri alındı • ${ms}ms`);
      refresh();
    } catch (e) {
      fail("Teminat geri alınamadı", e, "Teminat geri alınmadı");
    } finally {
      markPending(d, null);
    }
  };

  const withdrawStuck = async () => {
    const act = requireReady();
    if (!act || !contract) return;
    setBusy("stuck");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "withdrawPending" });
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      const { receipt, ms } = await s.done;
      if (receipt.status !== "success") throw new Error("İşlem reddedildi");
      toast("ok", `Bekleyen ödemen geldi • ${ms}ms`, `${mon(stuck)} MON → ${short(addrOf(act))}`);
      setStuck(0n);
      refresh();
    } catch (e) {
      fail("Ödeme çekilemedi", e, "Ödeme çekilmedi");
    } finally {
      setBusy(null);
    }
  };

  const withdraw = async () => {
    const act = requireReady(true);
    if (!act || !contract) return;
    setBusy("withdraw");
    try {
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "withdrawTreasury" });
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      const { ms } = await s.done;
      toast("ok", `Kasa çekildi • ${ms}ms`, `${mon(treasury, 5)} MON → ${short(account!)}`);
      refresh();
    } catch (e) {
      fail("Kasa çekilemedi", e, "Kasa çekilmedi");
    } finally {
      setBusy(null);
    }
  };

  /* ─── Hızlı Mod (popup'sız oturum cüzdanı) ─── */
  const ensureBurner = () => {
    if (burner) return burner;
    const pk = generatePrivateKey();
    localStorage.setItem(LS.burner, pk);
    const acc = privateKeyToAccount(pk);
    setBurner(acc);
    return acc;
  };

  const toggleFast = () => {
    const next = !fastMode;
    if (next) ensureBurner();
    setFastMode(next);
    localStorage.setItem(LS.fast, next ? "1" : "0");
  };

  const fundBurner = async () => {
    const act = requireReady(true);
    if (!act) return;
    const b = ensureBurner();
    setBusy("fund");
    try {
      const value = parseMon(topUp);
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: b.address, value }), { guard: true });
      const { ms } = await s.done;
      toast("ok", `Hızlı cüzdan yüklendi • ${ms}ms`, `${topUp} MON → ${short(b.address)}`);
      refresh();
    } catch (e) {
      fail("Yükleme başarısız", e, "Yükleme yapılmadı");
    } finally {
      setBusy(null);
    }
  };

  const sweepBurner = async () => {
    if (!burner || !account) return toast("err", "MetaMask bağlı olmalı (para oraya döner)");
    setBusy("sweep");
    try {
      const fees = await getFees(true);
      const bal = await publicClient.getBalance({ address: burner.address });
      const cost = 21_000n * fees.maxFeePerGas;
      if (bal <= cost) throw new Error("Bakiye gas için bile yetersiz");
      const s = await sendGuarded({ kind: "local", account: burner }, null, async () => ({ to: account, value: bal - cost, gas: 21_000n }), {
        guard: true,
      });
      const { ms } = await s.done;
      toast("ok", `Hızlı cüzdan boşaltıldı • ${ms}ms`, `${mon(bal - cost)} MON → MetaMask`);
      refresh();
    } catch (e) {
      fail("Geri gönderilemedi", e, "Geri gönderilmedi");
    } finally {
      setBusy(null);
    }
  };

  /* ─── Kapalı zarf hücumu: N alıcı aynı blokta mühürler, aynı blokta açar ─── */
  const runRush = async () => {
    if (!contract) return toast("err", "Önce kontratı kur");
    const b = burner;
    if (!b || !burnerBal) return toast("err", "Hızlı cüzdan boş", "Alıcıları hızlı cüzdan fonlar: önce Cüzdan sayfasından yükle.");
    const local: Actor = { kind: "local", account: b };
    const setRow = (i: number, patch: Partial<RushRow>) =>
      setRush((r) => ({ ...r, rows: r.rows.map((row, j) => (j === i ? { ...row, ...patch } : row)) }));
    const setStep = (i: number, which: "commit" | "reveal", patch: Partial<Step>) =>
      setRush((r) => ({ ...r, rows: r.rows.map((row, j) => (j === i ? { ...row, [which]: { ...row[which], ...patch } } : row)) }));
    setRush({ phase: "hazırlık", msg: "Alıcı cüzdanları hazırlanıyor…", rows: [] });
    try {
      const fees = await getFees(true);
      const bots = loadBots(botCount);
      const min = toWei(RUSH_MIN * scale);
      // Her alıcı farklı, gizli bir teklif: taban × 1,00–2,00
      const bids = bots.map(() => min + (min * BigInt(Math.floor(Math.random() * 100))) / 100n);
      const deposits = bids.map(padDeposit);
      const COMMIT_GAS = 130_000n;
      const REVEAL_GAS = 200_000n;
      const needs = deposits.map((dep) => dep + (COMMIT_GAS + REVEAL_GAS) * fees.maxFeePerGas);
      const bals = await Promise.all(bots.map((x) => publicClient.getBalance({ address: x.address })));
      const toFund = bots
        .map((x, i) => ({ x, amt: bals[i] < needs[i] ? (needs[i] * 11n) / 10n - bals[i] : 0n }))
        .filter((y) => y.amt > 0n);
      const total = toFund.reduce((a, y) => a + y.amt, 0n);
      const createCost = 400_000n * fees.maxFeePerGas;
      if (burnerBal < total + createCost + 30_000n * fees.maxFeePerGas * BigInt(toFund.length)) {
        throw new Error(`Hızlı cüzdanda ~${mon(total + createCost, 3)} MON gerekli, ${mon(burnerBal, 3)} var. 'Yükle' ile artır ya da ölçeği küçült.`);
      }
      for (let i = 0; i < toFund.length; i++) {
        setRush((r) => ({ ...r, msg: `Alıcı ${i + 1}/${toFund.length} fonlanıyor (Monad reserve kuralı: her transfer arası 3 blok)…` }));
        const s = await sendGuarded(local, null, async () => ({ to: toFund[i].x.address, value: toFund[i].amt, gas: 21_000n }), { guard: true });
        await s.done;
      }

      // 1) Satıcı 20+20 sn'lik kapalı zarf ihalesi açar
      setRush((r) => ({ ...r, msg: "Satıcı lotu kürsüye çıkarıyor…" }));
      const title = lotTitle(SAMPLES[Math.floor(Math.random() * SAMPLES.length)]);
      const { ids } = await sendCreates(local, [{ title, min, commit: LOT_SECONDS, reveal: LOT_SECONDS }]);
      const dropId = ids[0];
      if (!dropId) throw new Error("İhale açılamadı");
      const drop = (await publicClient.readContract({ address: contract, abi: SEALED_ABI, functionName: "drops", args: [dropId] })) as readonly unknown[];
      const commitEnd = Number(drop[4] as bigint);
      const revealEnd = Number(drop[5] as bigint);

      // 2) Hepsi önceden imzalanır, sonra aynı anda ağa basılır (mühürler)
      const secrets = bots.map(() => newSecret());
      bots.forEach((bot, i) =>
        localStorage.setItem(
          secretKey(contract, dropId, bot.address),
          JSON.stringify({ amount: bids[i].toString(), secret: secrets[i], deposit: deposits[i].toString() } satisfies Sealed),
        ),
      );
      const rows: RushRow[] = bots.map((bot, i) => ({
        bot: bot.address,
        bid: bids[i],
        deposit: deposits[i],
        commit: { status: "bekliyor" },
        reveal: { status: "bekliyor" },
      }));
      setRush({ phase: "mühür", msg: `#${dropId} · ${rows.length} alıcı aynı anda mühürlüyor…`, rows, dropId });
      const signAll = async (fn: "commitBid" | "revealBid", gas: bigint, value: (i: number) => bigint | undefined) =>
        Promise.all(
          bots.map(async (bot, i) => {
            if (value(i)) await reserveGuard(bot.address);
            const nonce = await publicClient.getTransactionCount({ address: bot.address, blockTag: "pending" });
            const data =
              fn === "commitBid"
                ? encodeFunctionData({ abi: SEALED_ABI, functionName: "commitBid", args: [dropId, sealOf(dropId, bot.address, bids[i], secrets[i])] })
                : encodeFunctionData({ abi: SEALED_ABI, functionName: "revealBid", args: [dropId, bids[i], secrets[i]] });
            return bot.signTransaction({
              chainId: CHAIN.id,
              type: "eip1559",
              to: contract,
              data,
              value: value(i) ?? 0n,
              gas,
              nonce,
              maxFeePerGas: fees.maxFeePerGas,
              maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
            });
          }),
        );
      const fire = async (which: "commit" | "reveal", signed: Hex[]) =>
        Promise.all(
          signed.map(async (serializedTransaction, i) => {
            try {
              const t0 = performance.now();
              const hash = await publicClient.sendRawTransaction({ serializedTransaction });
              setStep(i, which, { hash, status: "gönderildi" });
              upsertFeed(
                hash,
                which === "commit"
                  ? { kind: "commit", dropId, who: bots[i].address, deposit: deposits[i] }
                  : { kind: "reveal", dropId, who: bots[i].address, amount: bids[i] },
                "bot",
              );
              const { receipt, ms } = await confirm(hash, t0, bots[i].address);
              if (receipt.status === "success") {
                const ev =
                  which === "reveal" ? parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "BidRevealed" })[0]?.args : undefined;
                setStep(i, which, { status: "tamam", ms, block: receipt.blockNumber });
                if (ev) setRow(i, { leading: ev.leading });
                upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber, leading: ev?.leading }, "bot");
              } else {
                setStep(i, which, { status: "reddedildi", ms, block: receipt.blockNumber });
                upsertFeed(hash, { status: "reverted", ms, block: receipt.blockNumber }, "bot");
              }
            } catch (e) {
              setStep(i, which, { status: "hata", note: humanError(e) });
            }
          }),
        );
      await fire("commit", await signAll("commitBid", COMMIT_GAS, (i) => deposits[i]));

      // 3) Mühür süresinin bitmesini bekle (zincir saatiyle)
      setRush((r) => ({ ...r, phase: "bekle", msg: "Mühürler kilitli. Teklifler zincirde ama kimse göremez — süre dolunca zarflar açılacak…" }));
      while (chainNowSec() < commitEnd + 1) await sleep(250);
      // Zincir de bu zamana geçmiş olmalı: son bloğun zaman damgasını kontrol et
      for (let i = 0; i < 40; i++) {
        const blk = await publicClient.getBlock({ blockTag: "latest" });
        if (Number(blk.timestamp) >= commitEnd) break;
        await sleep(250);
      }

      // 4) Zarflar aynı anda açılır
      setRush((r) => ({ ...r, phase: "açılış", msg: `${rows.length} zarf aynı anda açılıyor…` }));
      await fire("reveal", await signAll("revealBid", REVEAL_GAS, () => undefined));

      // 5) Reveal bitince sonuçlandır (%95 satıcı / %5 Dropt)
      setRush((r) => ({ ...r, phase: "sonuç", msg: "Zarf açma süresi doluyor, ardından ihale sonuçlandırılacak…" }));
      while (chainNowSec() < revealEnd + 1) await sleep(250);
      for (let i = 0; i < 40; i++) {
        const blk = await publicClient.getBlock({ blockTag: "latest" });
        if (Number(blk.timestamp) >= revealEnd) break;
        await sleep(250);
      }
      const data = encodeFunctionData({ abi: SEALED_ABI, functionName: "settleDrop", args: [dropId] });
      const s = await sendGuarded(local, null, async () => ({ to: contract, data }), { guard: false });
      upsertFeed(s.hash, { kind: "settle", dropId }, "hızlı");
      const { receipt, ms } = await s.done;
      const ev = parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "DropSettled" })[0]?.args;
      const winBid = ev ? ev.sellerAmount + ev.fee : 0n;
      upsertFeed(s.hash, { status: "success", ms, block: receipt.blockNumber, who: ev?.winner, amount: winBid, fee: ev?.fee }, "hızlı");
      setRush((r) => ({ ...r, phase: "bitti", msg: undefined, winner: ev?.winner, winBid }));
      if (ev) toast("ok", `İhale #${dropId} sonuçlandı • ${ms}ms`, `Kazanan ${short(ev.winner)} · ${mon(winBid)} MON → Satıcıya %95, Dropt'a %5`);
      refresh();
    } catch (e) {
      setRush((r) => ({ ...r, phase: "bitti", msg: humanError(e) }));
      fail("Gösteri durdu", e, "Gösteri durduruldu");
    }
  };

  const sweepBots = async () => {
    const dest = burner?.address ?? account;
    if (!dest) return;
    setBusy("sweepBots");
    try {
      const fees = await getFees(true);
      const bots = storedBots();
      const cost = 21_000n * fees.maxFeePerGas;
      const res = await Promise.all(
        bots.map(async (bot) => {
          const bal = await publicClient.getBalance({ address: bot.address });
          if (bal <= cost * 2n) return 0n;
          const s = await sendGuarded({ kind: "local", account: bot }, null, async () => ({ to: dest, value: bal - cost, gas: 21_000n }), {
            guard: true,
          });
          await s.done;
          return bal - cost;
        }),
      );
      toast("ok", "Alıcı cüzdanları boşaltıldı", `${mon(res.reduce((a, b) => a + b, 0n))} MON → ${short(dest)}`);
      refresh();
    } catch (e) {
      fail("Toplanamadı", e, "Toplanmadı");
    } finally {
      setBusy(null);
    }
  };

  /* ════════════════ Türetilmiş veriler ════════════════ */

  const chainNow = (now + offsetRef.current) / 1000;
  const volume = drops.filter((d) => d.settled).reduce((a, d) => a + d.highestBid, 0n);
  const measured = feed.filter((f) => f.ms !== undefined && f.status === "success");
  const avgMs = measured.length ? Math.round(measured.reduce((a, f) => a + (f.ms ?? 0), 0) / measured.length) : null;
  const dropTitle = (id?: bigint) => {
    const d = drops.find((x) => x.id === id);
    return d ? `${d.id}. ${parseLot(d.title).name}` : id ? `Lot ${id}` : "—";
  };
  const isOwner = !!account && !!owner && account.toLowerCase() === owner.toLowerCase();
  const me = fastMode && burner ? burner.address : account;
  const activeBal = fastMode && burner ? burnerBal : mmBal;
  const countOf = (id: bigint, kind: FeedKind) => feed.filter((f) => f.dropId === id && f.kind === kind && f.status !== "reverted").length;
  const liveDrops = drops.filter((d) => phaseOf(d, chainNow) !== "done").sort((a, b) => Number(b.id - a.id));

  const rushCommitBlocks = new Set(rush.rows.map((r) => r.commit.block?.toString()).filter(Boolean));
  const rushRevealBlocks = new Set(rush.rows.map((r) => r.reveal.block?.toString()).filter(Boolean));
  const rushMs = rush.rows.flatMap((r) => [r.commit.ms, r.reveal.ms]).filter((x): x is number => x !== undefined);

  /* ════════════════ Arayüz ════════════════ */

  const copyBurner = async () => {
    if (!burner) return;
    try {
      await navigator.clipboard.writeText(burner.address);
      toast("info", "Adres kopyalandı", burner.address);
    } catch {
      toast("err", "Kopyalanamadı", burner.address);
    }
  };

  const ready = mounted && now > 0;
  const dropsLoaded = !!contract && dropsFor === contract;
  // Yerelde "now" lotlarını betik açar; testnette hepsi buradan açılır
  const demoPending = dropsLoaded ? DEMO_LOTS.filter((l) => !(IS_LOCAL && l.start === "now") && !drops.some((d) => d.title === l.title)) : [];
  // Testnet: vakti gelen hazır lotu, hızlı cüzdan doluysa kendiliğinden aç (her lot için bir kez dener)
  const demoDue = !IS_LOCAL && fastMode && !!burner && (burnerBal ?? 0n) > parseEther("0.1") && !busy
    ? demoPending.find((l) => demoDueAt(l, now) <= now && !autoTriedRef.current.has(`${contract}:${l.key}`))
    : undefined;
  useEffect(() => {
    if (!demoDue) return;
    autoTriedRef.current.add(`${contract}:${demoDue.key}`);
    void startDemoRef.current(demoDue);
  }, [demoDue, contract]);
  const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const sealedOf = (d: Drop) => (contract && me && mounted ? loadSealed(contract, d.id, me) : null);
  const newestFirst = (a: Drop, b: Drop) => Number(b.id - a.id);

  const doneDrops = drops.filter((d) => d.settled).sort(newestFirst);
  const myBids = drops.filter((d) => mine[d.id.toString()]?.committed || sealedOf(d) || same(d.highestBidder, me)).sort(newestFirst);
  const mySales = drops.filter((d) => same(d.seller, me)).sort(newestFirst);
  const toOpen = myBids.filter((d) => phaseOf(d, chainNow) === "reveal" && sealedOf(d) && !mine[d.id.toString()]?.revealed);
  const otherBids = myBids.filter((d) => !toOpen.includes(d));

  const q = search.trim().toLocaleLowerCase("tr");
  const matches = (d: Drop) => (cat === "Hepsi" || parseLot(d.title).category === cat) && (!q || d.title.toLocaleLowerCase("tr").includes(q));
  const shownLive = liveDrops.filter(matches);
  // Kürsü: teklife açık olanlar içinde süresi en yakın dolacak lot
  const podium =
    shownLive.filter((d) => phaseOf(d, chainNow) === "commit").sort((a, b) => Number(a.commitEndTime - b.commitEndTime))[0] ?? shownLive[0];

  const lotCard = (d: Drop, big = false) => {
    const k = d.id.toString();
    return (
      <LotCard
        key={k}
        d={d}
        big={big}
        chainNow={chainNow}
        ready={ready}
        mine={mine[k]}
        sealed={sealedOf(d)}
        commits={countOf(d.id, "commit")}
        reveals={countOf(d.id, "reveal")}
        pending={pendingDrops[k]}
        bid={bidInput[k]}
        onBid={(v) => setBidInput((b) => ({ ...b, [k]: v }))}
        onCommit={() => commit(d)}
        onReveal={() => reveal(d)}
        onSettle={() => settle(d)}
        onReclaim={() => reclaim(d)}
        me={me}
      />
    );
  };
  const lotGrid = (list: Drop[]) => <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{list.map((d) => lotCard(d))}</div>;

  const badges: Partial<Record<View, number>> = { salon: liveDrops.length, teklif: toOpen.length };

  const menu = (
    <nav aria-label="Ana menü" className="flex h-full flex-col overflow-y-auto bg-felt px-4 py-6 text-paper">
      <button onClick={() => go("salon")} className="px-3 text-left">
        <span className="block font-display text-4xl leading-none text-brass">Dropt</span>
        <span className="mt-1 block text-sm text-paper/75">Kapalı zarf müzayedesi</span>
      </button>
      <button onClick={() => go("yeni")} className={`${BTN_BRASS} mt-6 w-full`}>
        + Yeni lot ekle
      </button>
      {MENU.map((g) => (
        <div key={g.title} className="mt-6">
          <div className="px-3 pb-1 text-xs text-paper/70">{g.title}</div>
          {g.items.map((v) => (
            <button
              key={v}
              onClick={() => go(v)}
              aria-current={view === v ? "page" : undefined}
              className={`flex w-full items-center justify-between rounded-sm px-3 py-2.5 text-left text-[15px] transition-colors ${
                view === v ? "bg-paper font-bold text-ink" : "text-paper hover:bg-felt-deep"
              }`}
            >
              {VIEWS[v].menu}
              {!!badges[v] && (
                <span className={`min-w-6 rounded-sm px-1.5 text-center font-mono text-sm font-bold ${v === "teklif" ? "bg-stamp text-sheet" : "bg-brass text-ink"}`}>
                  {badges[v]}
                </span>
              )}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">{menu}</aside>
      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menü">
          <button className="absolute inset-0 h-full w-full bg-ink/60" onClick={() => setMenuOpen(false)} aria-label="Menüyü kapat" />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw]">{menu}</div>
        </div>
      )}

      {/* ═══ Üst bar ═══ */}
      <header className="sticky top-0 z-20 flex items-center gap-3 border-b-2 border-ink bg-paper px-4 py-3 sm:px-8">
        <button onClick={() => setMenuOpen(true)} aria-expanded={menuOpen} className={`${BTN_LINE} relative lg:hidden`}>
          Menü
          {toOpen.length > 0 && <span className="absolute -right-1.5 -top-1.5 h-3.5 w-3.5 rounded-full bg-stamp" />}
        </button>
        <span className="hidden font-display text-2xl sm:inline lg:hidden">Dropt</span>
        <div className="hidden gap-8 lg:flex">
          <HeadStat label="Satılan toplam" value={`${mon(volume, 2)} MON`} />
          <HeadStat label="Sonuçlanan" value={`${doneDrops.length} lot`} />
          <HeadStat label="Ortalama onay" value={avgMs !== null ? `${avgMs} ms` : "Ölçülmedi"} />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {wrongChain && (
            <button onClick={() => switchChain()} className={BTN_STAMP}>
              Monad Testnet&apos;e geç
            </button>
          )}
          {me ? (
            <button onClick={() => go("cuzdan")} className={`${BTN_LINE} !py-1.5 text-right leading-tight`}>
              <span className="block font-mono text-xs font-normal">
                {fastMode ? "hızlı" : "MetaMask"} {short(me)}
              </span>
              <span className="block tabular-nums">{activeBal !== null ? `${mon(activeBal, 2)} MON` : "…"}</span>
            </button>
          ) : (
            <button onClick={connect} className={BTN_INK}>
              MetaMask bağla
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-8">
        <h1 className="font-display text-4xl leading-tight sm:text-5xl">{VIEWS[view].title}</h1>
        <p className="mt-2 max-w-2xl text-soft">{VIEWS[view].lead}</p>

        {/* Açılacak zarf uyarısı: süre kaçarsa teklif geçersiz kalır */}
        {toOpen.length > 0 && view !== "teklif" && (
          <button onClick={() => go("teklif")} className={`${BTN_STAMP} mt-5 w-full text-left`}>
            {toOpen.length} zarfın açılmayı bekliyor. Süre dolmadan aç, yoksa teklifin sayılmaz.
          </button>
        )}

        {stuck > 0n && (
          <div className={`${PANEL} mt-5 flex flex-wrap items-center justify-between gap-3`}>
            <p>
              <b>{mon(stuck)} MON</b> ödemen cüzdanına gönderilemedi, kontratta seni bekliyor.
            </p>
            <button onClick={withdrawStuck} disabled={!!busy} className={BTN_INK}>
              {busy === "stuck" ? "Çekiliyor…" : "Cüzdanıma çek"}
            </button>
          </div>
        )}

        {/* ═══ Kontratı bağla ═══ */}
        {mounted && !contract && view !== "nasil" && view !== "cuzdan" && (
          <section className={`${PANEL} mt-6`}>
            <h2 className="text-lg font-bold">Salonu aç</h2>
            <p className="mt-1 text-soft">
              Müzayede bir kontrat üzerinde yürür. Yenisini Monad Testnet&apos;e yayınla ya da elindeki adresi yapıştır.
              {fastMode && burner ? " Hızlı cüzdan açık, onay penceresi çıkmaz." : ""}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button onClick={account || (fastMode && burner) ? deploy : connect} disabled={busy === "deploy"} className={BTN_INK}>
                {busy === "deploy" ? "Yayınlanıyor…" : account || (fastMode && burner) ? "Kontratı yayınla" : "Önce MetaMask bağla"}
              </button>
              <input
                value={addrInput}
                onChange={(e) => setAddrInput(e.target.value)}
                placeholder="0x… kontrat adresi"
                aria-label="Kontrat adresi"
                className={`${INPUT} max-w-96 font-mono text-sm`}
              />
              <button onClick={useAddress} className={BTN_LINE}>
                Adresi bağla
              </button>
            </div>
          </section>
        )}

        <div className="mt-8">
          {view === "salon" && (
            <>
              {demoPending.length > 0 && (
                <section className="mb-10">
                  <h2 className="mb-4 font-display text-2xl">Sıradaki lotlar</h2>
                  <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                    {demoPending.map((l) => (
                      <DemoCard
                        key={l.key}
                        lot={l}
                        now={now}
                        busy={busy === `demo-${l.key}`}
                        canStart={l.start === "manual" || (!IS_LOCAL && demoDueAt(l, now) <= now)}
                        onStart={() => startDemo(l)}
                      />
                    ))}
                  </div>
                </section>
              )}
              {liveDrops.length > 0 && (
                <div className="mb-6 flex flex-wrap items-center gap-2">
                  {(["Hepsi", ...CATEGORIES] as const).map((c) => (
                    <button
                      key={c}
                      onClick={() => setCat(c)}
                      aria-pressed={cat === c}
                      className={`rounded-sm border px-3 py-1.5 text-sm transition-colors ${cat === c ? "border-ink bg-ink text-sheet" : "border-rule bg-sheet hover:border-ink"}`}
                    >
                      {c}
                    </button>
                  ))}
                  <div className="w-full sm:ml-auto sm:w-44">
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Lot ara" aria-label="Lot ara" className={`${INPUT} !py-1.5 text-sm`} />
                  </div>
                </div>
              )}
              {podium ? (
                <>
                  {lotCard(podium, true)}
                  {shownLive.length > 1 && (
                    <>
                      <h2 className="mb-4 mt-10 font-display text-2xl">Salondaki diğer lotlar</h2>
                      {lotGrid(shownLive.filter((d) => d !== podium))}
                    </>
                  )}
                </>
              ) : liveDrops.length ? (
                <Empty
                  text="Bu aramaya uyan lot yok."
                  action="Filtreyi temizle"
                  onAction={() => {
                    setCat("Hepsi");
                    setSearch("");
                  }}
                />
              ) : (
                <Empty art="Kulaklık" text="Kürsü şu an boş. Sende tükenmiş bir parça varsa ilk lotu sen çıkar." action="Yeni lot ekle" onAction={() => go("yeni")} />
              )}
            </>
          )}

          {view === "yeni" && (
            <div className="grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
              <form
                className={`${PANEL} space-y-5`}
                onSubmit={(e) => {
                  e.preventDefault();
                  createManual();
                }}
              >
                <Labeled label="Parçanın adı">
                  <input
                    className={INPUT}
                    required
                    maxLength={60}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Marka ve model"
                  />
                </Labeled>
                <Labeled label="Seri, yıl ya da ayırt edici özellik">
                  <input
                    className={INPUT}
                    maxLength={60}
                    value={form.detail}
                    onChange={(e) => setForm({ ...form, detail: e.target.value })}
                    placeholder="Sınırlı seri, 214/500"
                  />
                </Labeled>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Labeled label="Kategori">
                    <select className={INPUT} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as Category })}>
                      {CATEGORIES.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </Labeled>
                  <Labeled label="Kondisyon">
                    <select className={INPUT} value={form.condition} onChange={(e) => setForm({ ...form, condition: e.target.value as Condition })}>
                      {CONDITIONS.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </Labeled>
                </div>
                <div className="grid gap-5 sm:grid-cols-3">
                  <Labeled label="Taban fiyat (MON)">
                    <input className={`${INPUT} font-mono`} required inputMode="decimal" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value })} />
                  </Labeled>
                  <Labeled label="Teklif süresi">
                    <div className={`${INPUT} font-mono text-soft`}>{Number(LOT_SECONDS)} saniye</div>
                  </Labeled>
                  <Labeled label="Zarf açma süresi">
                    <div className={`${INPUT} font-mono text-soft`}>{Number(LOT_SECONDS)} saniye</div>
                  </Labeled>
                </div>
                <p className="text-sm text-soft">
                  Her müzayede 20 saniye teklif, ardından 20 saniye zarf açma sürer. Alıcılar bu sürede geri gelip zarfını açmalı.
                </p>
                <button type="submit" disabled={!!busy || !form.name.trim()} className={`${BTN_INK} w-full py-3.5`}>
                  {busy === "manual" ? "Lot açılıyor…" : "Lotu müzayedeye çıkar"}
                </button>
              </form>

              <div className="space-y-6">
                <div className="border-2 border-ink bg-sheet">
                  <div className="flex justify-center border-b border-rule bg-paper/60 py-5">
                    <Engraving category={form.category} className="h-32 w-32" />
                  </div>
                  <div className="p-4">
                    <div className="font-display text-2xl leading-tight [overflow-wrap:anywhere]">{form.name.trim() || "Parçanın adı"}</div>
                    <div className="mt-1 text-sm text-soft [overflow-wrap:anywhere]">{form.detail.trim()}</div>
                    <dl className="mt-3 space-y-1 border-t border-rule pt-3 text-sm">
                      <Row k="Kondisyon" v={form.condition} />
                      <Row k="Taban fiyat" v={`${form.min || "0"} MON`} />
                    </dl>
                  </div>
                </div>
              </div>
            </div>
          )}

          {view === "teklif" &&
            (myBids.length === 0 ? (
              <Empty text="Henüz zarf vermedin. Mühürlediğin her teklif burada durur." action="Salona git" onAction={() => go("salon")} />
            ) : (
              <>
                {toOpen.length > 0 && (
                  <>
                    <h2 className="mb-4 font-display text-2xl text-stamp">Şimdi aç</h2>
                    {lotGrid(toOpen)}
                  </>
                )}
                {otherBids.length > 0 && (
                  <>
                    <h2 className={`mb-4 font-display text-2xl ${toOpen.length ? "mt-10" : ""}`}>Verdiğin zarflar</h2>
                    {lotGrid(otherBids)}
                  </>
                )}
              </>
            ))}

          {view === "satis" &&
            (mySales.length === 0 ? (
              <Empty text="Bu cüzdandan açılmış lot yok." action="Yeni lot ekle" onAction={() => go("yeni")} />
            ) : (
              lotGrid(mySales)
            ))}

          {view === "arsiv" &&
            (doneDrops.length === 0 ? (
              <Empty text="Henüz sonuçlanan lot yok." action="Salona git" onAction={() => go("salon")} />
            ) : (
              <div className="overflow-x-auto border-2 border-ink bg-sheet">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead className="border-b-2 border-ink">
                    <tr>
                      {["Lot", "Parça", "Kondisyon", "Kazanan"].map((h) => (
                        <th key={h} className="px-4 py-3 font-bold">
                          {h}
                        </th>
                      ))}
                      <th className="px-4 py-3 text-right font-bold">Çekiç fiyatı</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doneDrops.map((d) => {
                      const l = parseLot(d.title);
                      const sold = d.highestBidder !== ZERO;
                      return (
                        <tr key={d.id.toString()} className="border-b border-rule last:border-0">
                          <td className="px-4 py-3 font-mono">{d.id.toString()}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold">{l.name}</span>
                            {l.detail && <span className="block text-soft">{l.detail}</span>}
                          </td>
                          <td className="px-4 py-3 text-soft">{l.condition ?? "Belirtilmedi"}</td>
                          <td className="px-4 py-3 font-mono text-xs">
                            {sold ? `${short(d.highestBidder)}${same(d.highestBidder, me) ? " (sen)" : ""}` : "Teklif gelmedi"}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 text-right font-mono font-bold">{sold ? `${mon(d.highestBid)} MON` : "Satılmadı"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ))}

          {view === "gosteri" && (
            <div className="grid items-start gap-6 lg:grid-cols-[1fr_20rem]">
            <div className={PANEL}>
              <div className="flex flex-wrap items-center gap-5">
                <label className="flex items-center gap-2 text-sm">
                  Alıcı sayısı
                  <select value={botCount} onChange={(e) => setBotCount(Number(e.target.value))} className={SELECT_SM}>
                    {[4, 6, 8].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  Fiyat ölçeği
                  <ScaleSelect scale={scale} on={changeScale} />
                </label>
                {botBal !== null && <span className="text-sm text-soft">Alıcılarda {mon(botBal, 2)} MON var</span>}
              </div>
              <button onClick={runRush} disabled={!["idle", "bitti"].includes(rush.phase)} className={`${BTN_INK} mt-4 w-full py-3.5`}>
                Gösteriyi başlat
              </button>
              <p className="mt-2 text-sm text-soft">Alıcı cüzdanlarını hızlı cüzdanın fonlar. Yaklaşık bir dakika sürer.</p>
              {storedBotsExist(mounted) && (
                <button onClick={sweepBots} disabled={!!busy} className="mt-2 text-sm underline hover:text-stamp">
                  {busy === "sweepBots" ? "Toplanıyor…" : "Alıcılardaki MON'u geri topla"}
                </button>
              )}

              {rush.phase !== "idle" && (
                <div className="mt-5 border-t border-rule pt-5 text-sm">
                  {rush.msg && (
                    <div className="mb-4 font-bold text-stamp" role="status">
                      {rush.msg}
                    </div>
                  )}
                  {rush.rows.length > 0 && (
                    <div className="mb-4 grid gap-3 sm:grid-cols-3">
                      <HeadStat label="Mühür bloğu" value={rushCommitBlocks.size ? [...rushCommitBlocks].map((b) => `#${b}`).join(" ") : "Bekliyor"} />
                      <HeadStat label="Açılış bloğu" value={rushRevealBlocks.size ? [...rushRevealBlocks].map((b) => `#${b}`).join(" ") : "Bekliyor"} />
                      <HeadStat label="Ortalama onay" value={rushMs.length ? `${Math.round(rushMs.reduce((a, b) => a + b, 0) / rushMs.length)} ms` : "Bekliyor"} />
                    </div>
                  )}
                  {rush.phase === "bitti" && rush.winner && rush.winner !== ZERO && rush.winBid !== undefined && (
                    <div className="mb-4 bg-felt px-4 py-3 text-paper">
                      <b className="text-brass">Lot {rush.dropId?.toString()} satıldı.</b> {short(rush.winner)}, {mon(rush.winBid)} MON verdi. Satıcıya{" "}
                      {mon(rush.winBid - feeOf(rush.winBid))}, Dropt&apos;a {mon(feeOf(rush.winBid))} MON geçti.
                    </div>
                  )}
                  <div className="divide-y divide-rule">
                    {rush.rows.map((r, i) => (
                      <div key={i} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="font-mono">{short(r.bot)}</span>
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-mono">
                            {rush.phase === "mühür" || rush.phase === "bekle" || r.reveal.status === "bekliyor" ? "gizli" : `${mon(r.bid)} MON`}
                          </span>
                          <StepChip label="mühür" s={r.commit} />
                          <StepChip label="açılış" s={r.reveal} />
                          {rush.phase === "bitti" && same(rush.winner, r.bot) && <b className="text-stamp">kazandı</b>}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className={PANEL}>
              <h2 className="font-bold">Salonu örnek lotlarla doldur</h2>
              <p className="mt-1 text-sm text-soft">Koleksiyoncuların aradığı modellerden dört lot açar, teklif ve açılış süresi 20&apos;şer saniye. Parçalar temsilidir.</p>
              <button onClick={fillMarket} disabled={!!busy} className={`${BTN_LINE} mt-3 w-full`}>
                {busy === "market" ? "Lotlar açılıyor…" : "Dört örnek lot aç"}
              </button>
            </div>
            </div>
          )}

          {view === "gosteri" && (
            <>
              <h2 className="mb-1 mt-10 font-display text-2xl">Zincir kaydı</h2>
              <p className="mb-4 text-soft">Salondaki son hareketler. Zarf kapalıyken yalnızca teminat görünür.</p>
              {feed.length === 0 ? (
              <Empty text="Henüz işlem yok. Mühürler, açılışlar ve satışlar buraya düşer." action="Salona git" onAction={() => go("salon")} />
            ) : (
              <div className="overflow-x-auto border-2 border-ink bg-sheet">
                <table className="w-full min-w-[860px] text-left text-sm">
                  <thead className="border-b-2 border-ink">
                    <tr>
                      {["Olay", "Lot", "Kim", "Tutar", "Onay", "Blok", "İşlem"].map((h, i) => (
                        <th key={h} className={`px-3 py-3 font-bold ${i > 2 && i < 6 ? "text-right" : ""}`}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {feed.slice(0, 60).map((f) => (
                      <tr key={f.hash} className="border-b border-rule last:border-0">
                        <td className="whitespace-nowrap px-3 py-2.5 font-bold">
                          {f.status === "pending" ? (
                            <span className="font-normal text-soft">Bekliyor</span>
                          ) : f.status === "reverted" ? (
                            <span className="text-stamp">Reddedildi</span>
                          ) : f.kind === "commit" ? (
                            "Mühürlendi"
                          ) : f.kind === "reveal" ? (
                            `Zarf açıldı${f.leading ? ", lider" : ""}`
                          ) : (
                            <span className="text-stamp">Sonuçlandı</span>
                          )}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-2.5">{dropTitle(f.dropId)}</td>
                        <td className="whitespace-nowrap px-3 py-2.5 font-mono text-xs">
                          {f.who === ZERO ? "kazanan yok" : short(f.who)} <span className="text-soft">({VIA_LABEL[f.via]})</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">
                          {f.kind === "commit"
                            ? `gizli, teminat ${f.deposit !== undefined ? mon(f.deposit) : "…"}`
                            : f.amount
                              ? `${mon(f.amount)} MON`
                              : f.kind === "settle"
                                ? "teklifsiz"
                                : "…"}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono">{f.ms !== undefined ? `${f.ms} ms` : ""}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-soft">{f.block !== undefined ? `#${f.block}` : ""}</td>
                        <td className="px-3 py-2.5">
                          <a href={txUrl(f.hash)} target="_blank" rel="noreferrer" className="font-mono text-xs underline hover:text-stamp">
                            {f.hash.slice(0, 10)}…
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            </>
          )}

          {view === "cuzdan" && (
            <div className="grid items-start gap-6 lg:grid-cols-2">
              <section className={PANEL}>
                <h2 className="text-lg font-bold">MetaMask</h2>
                {IS_LOCAL ? (
                  <p className="mt-1 text-soft">
                    Bu sayfa yerel test zincirinde çalışıyor; MetaMask&apos;taki gerçek testnet MON&apos;u burada görünmez ve kullanılmaz. Teklifleri
                    otomatik dolan hızlı cüzdan verir. MetaMask ile gerçek testnet için <span className="font-mono">npm run dev</span> sürümünü aç.
                  </p>
                ) : account ? (
                  <>
                    <div className="mt-3 font-display text-4xl tabular-nums">{mmBal !== null ? `${mon(mmBal, 2)} MON` : "…"}</div>
                    <a href={addrUrl(account)} target="_blank" rel="noreferrer" className="mt-2 inline-block font-mono text-sm underline hover:text-stamp">
                      {short(account)}
                    </a>
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-soft">Her teklif için cüzdanın onay ister.</p>
                    <button onClick={connect} className={`${BTN_INK} mt-4`}>
                      MetaMask bağla
                    </button>
                  </>
                )}
              </section>
              <section className={PANEL}>
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-lg font-bold">Hızlı cüzdan</h2>
                  <button role="switch" aria-checked={fastMode} aria-label="Hızlı cüzdanı kullan" onClick={toggleFast} className="flex items-center gap-2 text-sm font-bold">
                    {fastMode ? "Açık" : "Kapalı"}
                    <span className={`relative h-7 w-12 rounded-full border-2 border-ink transition-colors ${fastMode ? "bg-brass" : "bg-sheet"}`}>
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-ink transition-all ${fastMode ? "left-[22px]" : "left-0.5"}`} />
                    </span>
                  </button>
                </div>
                <p className="mt-1 text-soft">Onay penceresi açmadan mühürler. Anahtarı bu tarayıcıda durur, yalnızca testnet MON&apos;u koy.</p>
                {burner && (
                  <>
                    <div className="mt-3 font-display text-4xl tabular-nums">{mon(burnerBal ?? 0n, 2)} MON</div>
                    <button onClick={copyBurner} className="mt-2 text-sm underline hover:text-stamp">
                      <span className="font-mono">{short(burner.address)}</span> adresini kopyala
                    </button>
                    {IS_LOCAL ? (
                      <p className="mt-4 text-sm text-soft">Yerel test MON&apos;u kendiliğinden yüklenir.</p>
                    ) : (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <input value={topUp} onChange={(e) => setTopUp(e.target.value)} className={`${INPUT} max-w-20 text-right font-mono`} aria-label="Yüklenecek MON" />
                      <button onClick={fundBurner} disabled={!!busy} className={BTN_INK}>
                        {busy === "fund" ? "Yükleniyor…" : "MetaMask'tan yükle"}
                      </button>
                      <button onClick={sweepBurner} disabled={!!busy} className={BTN_LINE} title="Kalan bakiyeyi MetaMask'a geri gönder">
                        {busy === "sweep" ? "Gönderiliyor…" : "Geri gönder"}
                      </button>
                    </div>
                    )}
                  </>
                )}
              </section>
            </div>
          )}

          {view === "nasil" && (
            <div className="grid items-start gap-6 lg:grid-cols-[1.4fr_1fr]">
              <ol className={`${PANEL} space-y-6`}>
                {RULES.map((r, i) => (
                  <li key={r.title} className="flex gap-4">
                    <span className="w-8 shrink-0 font-display text-4xl leading-none text-stamp">{i + 1}</span>
                    <div>
                      <h2 className="text-lg font-bold">{r.title}</h2>
                      <p className="mt-1 text-soft">{r.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <section className={PANEL}>
                <h2 className="text-lg font-bold">Kontrat</h2>
                {contract ? (
                  <>
                    <div className="mt-3 space-y-3">
                      <div>
                        <div className="text-xs text-soft">Adres</div>
                        <a href={addrUrl(contract)} target="_blank" rel="noreferrer" className="break-all font-mono text-sm underline hover:text-stamp">
                          {contract}
                        </a>
                      </div>
                      <HeadStat label="Sahibi" value={owner ? short(owner) : "Okunuyor…"} />
                      <HeadStat label="Dropt kasası (%5 pay)" value={`${mon(treasury, 4)} MON`} />
                      <HeadStat label="Ağ bağlantısı" value={CUSTOM_RPC ? "Özel RPC" : "Herkese açık RPC"} />
                    </div>
                    <div className="mt-5 flex flex-wrap gap-2">
                      {isOwner && (
                        <button onClick={withdraw} disabled={busy === "withdraw" || treasury === 0n} className={BTN_INK}>
                          {busy === "withdraw" ? "Çekiliyor…" : "Kasayı çek"}
                        </button>
                      )}
                      <button
                        onClick={() => {
                          localStorage.removeItem(LS.contract);
                          setContract(null);
                          go("salon");
                        }}
                        className={BTN_LINE}
                      >
                        Başka kontrat bağla
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="mt-1 text-soft">Henüz bağlı kontrat yok. Salon sayfasından bağlayabilirsin.</p>
                )}
              </section>
            </div>
          )}
        </div>
      </main>

      {/* ═══ Bildirimler ═══ */}
      <div className="fixed bottom-4 right-4 z-50 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`border-2 px-4 py-3 ${t.kind === "err" ? "border-stamp bg-sheet text-ink" : "border-brass bg-felt-deep text-paper"}`}>
            <div className={`text-sm font-bold ${t.kind === "err" ? "text-stamp" : t.kind === "ok" ? "text-brass" : ""}`}>{t.title}</div>
            {t.body && <div className="mt-0.5 text-xs [overflow-wrap:anywhere]">{t.body}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ════════════════════════════ Menü ve metinler ════════════════════════════ */

const VIEWS = {
  salon: {
    menu: "Müzayede salonu",
    title: "Tükenmiş parçalar, mühürlü teklifler",
    lead: "Üretimi bitmiş kulaklıklar, saatler, kameralar. Teklifini zarfa koy; süre dolana kadar içini kimse göremez, biz bile.",
  },
  yeni: { menu: "Yeni lot ekle", title: "Yeni lot ekle", lead: "Elindeki parçayı tanıt, taban fiyatını koy. Gerisini zarflar belirler." },
  arsiv: { menu: "Geçmiş satışlar", title: "Geçmiş satışlar", lead: "Çekicin indiği lotlar ve ödenen son fiyatlar." },
  teklif: { menu: "Tekliflerim", title: "Tekliflerim", lead: "Mühürlediğin zarflar. Teklif süresi bitince buradan açman gerekir." },
  satis: { menu: "Sattıklarım", title: "Sattıklarım", lead: "Bu cüzdanla müzayedeye çıkardığın lotlar." },
  cuzdan: { menu: "Cüzdan", title: "Cüzdan", lead: "Teklif verirken hangi cüzdanı kullanacağını buradan seç." },
  gosteri: {
    menu: "Gösteri ve zincir kaydı",
    title: "Canlı gösteri",
    lead: "Ayrı cüzdanlar aynı lota aynı anda zarf verir, birlikte açar ve lot satılır. Monad'ın hızını göstermek için.",
  },
  nasil: { menu: "Kurallar ve kontrat", title: "Kurallar ve kontrat", lead: "Kapalı zarf müzayedesi nasıl işler, para nereye gider." },
} as const;
type View = keyof typeof VIEWS;
const isView = (s: string): s is View => Object.prototype.hasOwnProperty.call(VIEWS, s);

const MENU: { title: string; items: View[] }[] = [
  { title: "Müzayede", items: ["salon", "arsiv"] },
  { title: "Benim", items: ["teklif", "satis", "cuzdan"] },
  { title: "Perde arkası", items: ["nasil", "gosteri"] },
];

const RULES = [
  {
    title: "Teklifini mühürle",
    body: "Tutarı yazarsın, tarayıcın onu gizli bir anahtarla mühürler. Zincire yalnızca mühür ve teminat gider. Teminat, teklifinden biraz fazladır ki tutar tahmin edilemesin.",
  },
  {
    title: "Zarfını aç",
    body: "Teklif süresi bitince zarfını aynı tarayıcıdan açarsın. Açmazsan teklifin sayılmaz, teminatını süre sonunda geri alırsın.",
  },
  { title: "En yüksek teklif kazanır", body: "Geçilen herkesin parası anında döner. Kazanan teklifin %95'i satıcıya, %5'i Dropt kasasına gider." },
  {
    title: "Teslimat taraflar arasında",
    body: "Kontrat parayı dağıtır, parçanın kendisini taşımaz. Gönderim ve orijinallik kontrolü şimdilik satıcı ile alıcı arasındadır.",
  },
];

const VIA_LABEL: Record<Via, string> = { metamask: "MetaMask", hızlı: "hızlı", bot: "gösteri", zincir: "zincir" };

/* ════════════════════════════ Ortak stiller ════════════════════════════ */

const BTN = "rounded-sm border-2 px-4 py-2.5 text-sm font-bold transition-colors disabled:opacity-50";
const BTN_INK = `${BTN} border-ink bg-ink text-sheet hover:bg-felt`;
const BTN_LINE = `${BTN} border-ink bg-sheet text-ink hover:bg-paper`;
const BTN_BRASS = `${BTN} border-brass bg-brass text-ink hover:border-paper hover:bg-paper`;
const BTN_STAMP = `${BTN} border-stamp bg-stamp text-sheet hover:border-ink hover:bg-ink`;
const PANEL = "border-2 border-ink bg-sheet p-5 sm:p-6";
const INPUT = "w-full rounded-sm border border-ink/60 bg-white px-3 py-2.5 text-ink placeholder:text-soft/80";
const SELECT_SM = "rounded-sm border border-ink/60 bg-white px-2 py-1 text-ink";

/* ════════════════════════════ Alt bileşenler ════════════════════════════ */

function storedBotsExist(mounted: boolean) {
  if (!mounted) return false;
  try {
    return JSON.parse(localStorage.getItem(LS.bots) || "[]").length > 0;
  } catch {
    return false;
  }
}

const PHASE_LABEL: Record<Phase, string> = {
  commit: "Teklife açık",
  reveal: "Zarflar açılıyor",
  settle: "Çekiç bekliyor",
  done: "Kapandı",
};

/** Katalog sayfasından bir lot. `big`: kürsüdeki lot. */
/** Henüz zincirde olmayan gösteri lotu: saatinde kendiliğinden açılır ya da Başlat'la açılır. */
function DemoCard({
  lot,
  now,
  busy,
  canStart,
  onStart,
}: {
  lot: (typeof DEMO_LOTS)[number];
  now: number;
  busy: boolean;
  canStart: boolean;
  onStart: () => void;
}) {
  const timed = lot.start !== "manual" && lot.start !== "now";
  const left = timed ? Math.max(0, Math.ceil((demoDueAt(lot, now) - now) / 1000)) : 0;
  const dur = (s: number) => (s >= 3600 ? `${s / 3600} saat` : s >= 60 ? `${s / 60} dk` : `${s} sn`);
  return (
    <article className="flex flex-col border-2 border-dashed border-ink bg-sheet">
      <div className="relative flex items-center justify-center border-b border-rule bg-paper/60 py-5">
        <Engraving category={lot.category} className="h-28 w-28" />
        <span className="absolute left-0 top-0 bg-brass px-3 py-1.5 font-mono text-sm font-bold text-ink">{timed && left > 0 ? "Yakında" : "Hazır"}</span>
      </div>
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="font-bold">{timed && left > 0 ? `Saat ${lot.start}'da açılır` : lot.start === "manual" ? "Başlatılmayı bekliyor" : "Açılmayı bekliyor"}</span>
          {timed && <span className="font-mono text-lg font-bold tabular-nums">{left > 0 ? clock(left) : "açılıyor…"}</span>}
        </div>
        <h3 className="mt-2 font-display text-2xl leading-tight [overflow-wrap:anywhere]">{lot.name}</h3>
        <p className="mt-1 text-sm text-soft [overflow-wrap:anywhere]">{lot.detail}</p>
        <dl className="mb-4 mt-4 space-y-1 border-t border-rule pt-3 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-soft">Taban fiyat</dt>
            <dd className="font-mono">{lot.min.replace(".", ",")} MON</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-soft">Süre</dt>
            <dd className="font-mono">
              {dur(lot.commit)} teklif + {dur(lot.reveal)} açılış
            </dd>
          </div>
        </dl>
        {canStart && (
          <button onClick={onStart} disabled={busy} className={`${BTN_STAMP} mt-auto w-full py-3`}>
            {busy ? "Başlatılıyor…" : "Müzayedeyi başlat"}
          </button>
        )}
      </div>
    </article>
  );
}

function LotCard({
  d,
  big,
  chainNow,
  ready,
  mine,
  sealed,
  commits,
  reveals,
  pending,
  bid,
  onBid,
  onCommit,
  onReveal,
  onSettle,
  onReclaim,
  me,
}: {
  d: Drop;
  big: boolean;
  chainNow: number;
  ready: boolean;
  mine?: Mine;
  sealed: Sealed | null;
  commits: number;
  reveals: number;
  pending?: string;
  bid?: string;
  onBid: (v: string) => void;
  onCommit: () => void;
  onReveal: () => void;
  onSettle: () => void;
  onReclaim: () => void;
  me: Address | null;
}) {
  const lot = parseLot(d.title);
  const phase = ready ? phaseOf(d, chainNow) : d.settled ? "done" : "commit";
  const left = phase === "commit" ? Number(d.commitEndTime) - chainNow : phase === "reveal" ? Number(d.revealEndTime) - chainNow : 0;
  const hasBid = d.highestBidder !== ZERO;
  const iCommitted = !!mine?.committed || !!sealed;
  const iRevealed = !!mine?.revealed;
  const iWon = !!me && hasBid && d.highestBidder.toLowerCase() === me.toLowerCase();
  const fee = feeOf(d.highestBid);
  const defaultBid = monNum(Number(formatEther((d.minPrice * 12n) / 10n)), 4).replace(/\./g, "");
  const note = "border-l-4 px-3 py-2.5 text-sm";

  const reclaimBtn = mine && mine.deposit > 0n && !mine.revealed && (
    <button onClick={onReclaim} disabled={!!pending} className={`${BTN_LINE} w-full`}>
      {pending === "reclaim" ? "Geri alınıyor…" : `Teminatını geri al (${mon(mine.deposit)} MON)`}
    </button>
  );

  return (
    <article className={`relative flex flex-col border-2 border-ink bg-sheet ${big ? "lg:flex-row" : ""}`}>
      <div
        className={`relative flex items-center justify-center ${
          big ? "bg-felt py-8 text-brass [--color-sheet:var(--color-felt)] lg:w-2/5" : "border-b border-rule bg-paper/60 py-5"
        }`}
      >
        <Engraving category={lot.category} className={big ? "h-44 w-44 lg:h-64 lg:w-64" : "h-28 w-28"} />
        <span className={`absolute left-0 top-0 px-3 py-1.5 font-mono text-sm font-bold ${big ? "bg-brass text-ink" : "bg-ink text-paper"}`}>Lot {d.id.toString()}</span>
        {phase === "done" && (
          <span className="absolute -rotate-12 border-4 border-stamp bg-sheet/85 px-4 py-1 font-display text-2xl text-stamp">{hasBid ? "Satıldı" : "Satılmadı"}</span>
        )}
      </div>

      <div className={`flex min-w-0 flex-1 flex-col ${big ? "p-5 sm:p-8" : "p-4"}`}>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className={phase === "commit" ? "font-bold" : phase === "done" ? "text-soft" : "font-bold text-stamp"}>{PHASE_LABEL[phase]}</span>
          {(phase === "commit" || phase === "reveal") && (
            <span className={`font-mono font-bold tabular-nums ${left < 10 ? "text-stamp" : ""} ${big ? "text-3xl" : "text-lg"}`}>{ready ? clock(left) : "…"}</span>
          )}
        </div>
        <h3 className={`mt-2 font-display leading-tight [overflow-wrap:anywhere] ${big ? "text-3xl sm:text-4xl" : "text-2xl"}`}>{lot.name}</h3>
        <p className="mt-1 text-sm text-soft [overflow-wrap:anywhere]">{lot.detail}</p>

        <dl className="mb-4 mt-4 space-y-1 border-t border-rule pt-3 text-sm">
          {lot.condition && <Row k="Kondisyon" v={lot.condition} />}
          <Row k="Taban fiyat" v={`${mon(d.minPrice)} MON`} />
          {phase === "commit" ? (
            <Row k="Teklifler" v="Zarfta, gizli" />
          ) : (
            <Row k={phase === "done" ? "Çekiç fiyatı" : "En yüksek"} v={hasBid ? `${mon(d.highestBid)} MON` : phase === "done" ? "Yok" : "Açılan zarf yok"} strong />
          )}
          {phase !== "commit" && hasBid && <Row k={phase === "done" ? "Kazanan" : "Önde"} v={iWon ? "Sen" : short(d.highestBidder)} />}
          {phase !== "done" && commits > 0 && <Row k="Son görülen zarf" v={phase === "commit" ? `${commits}` : `${reveals} / ${commits} açıldı`} />}
          {phase === "done" && hasBid && <Row k="Satıcıya / Dropt'a" v={`${mon(d.highestBid - fee)} / ${mon(fee)}`} />}
          <div className="flex justify-between gap-3">
            <dt className="text-soft">Satıcı</dt>
            <dd>
              <a href={addrUrl(d.seller)} target="_blank" rel="noreferrer" className="font-mono underline hover:text-stamp">
                {short(d.seller)}
              </a>
            </dd>
          </div>
        </dl>

        {/* Eylemler */}
        <div className="mt-auto space-y-2">
          {phase === "commit" &&
            (pending !== "commit" && iCommitted ? (
              <div className={`${note} border-brass bg-paper/70`}>
                <b>Zarfın mühürlendi.</b>
                {sealed && (
                  <span className="block text-soft">
                    Teklifin {mon(BigInt(sealed.amount))} MON, teminat {mon(BigInt(sealed.deposit))} MON. Süre bitince zarfını açmayı unutma.
                  </span>
                )}
              </div>
            ) : (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  onCommit();
                }}
              >
                <input
                  value={bid ?? defaultBid}
                  onChange={(e) => onBid(e.target.value)}
                  inputMode="decimal"
                  className={`${INPUT} min-w-0 flex-1 text-right font-mono`}
                  aria-label="Teklifin (MON)"
                />
                <button type="submit" disabled={!!pending} className={`${big ? BTN_STAMP : BTN_INK} shrink-0`}>
                  {pending ? "Mühürleniyor…" : "Teklifi mühürle"}
                </button>
              </form>
            ))}

          {phase === "reveal" &&
            (iRevealed ? (
              <div className={`${note} ${iWon ? "border-brass bg-felt text-paper" : "border-rule bg-paper/70"}`}>
                {iWon ? "Zarfın açıldı, şu an öndesin." : "Zarfın açıldı ama geçildin. Teminatın iade edildi."}
              </div>
            ) : sealed ? (
              <button onClick={onReveal} disabled={!!pending} className={`${BTN_STAMP} w-full py-3`}>
                {pending ? "Açılıyor…" : `Zarfımı aç: ${mon(BigInt(sealed.amount))} MON`}
              </button>
            ) : mine?.committed ? (
              <div className={`${note} border-stamp bg-paper/70`}>Zarfın var ama anahtarı bu tarayıcıda değil. Teklifi verdiğin tarayıcıdan aç.</div>
            ) : (
              <div className={`${note} border-rule bg-paper/70`}>Teklif süresi doldu, zarflar açılıyor.</div>
            ))}

          {phase === "settle" && (
            <>
              <button onClick={onSettle} disabled={!!pending} className={`${BTN_INK} w-full`}>
                {pending === "settle" ? "Sonuçlanıyor…" : "Çekici indir"}
              </button>
              {reclaimBtn}
            </>
          )}

          {phase === "done" && (
            <>
              {iWon ? (
                <div className={`${note} border-brass bg-felt font-bold text-paper`}>Kazandın. Parça senin.</div>
              ) : (
                iCommitted && (
                  <div className={`${note} border-rule bg-paper/70`}>{mine && mine.deposit > 0n ? "Zarfını açmadın, teklifin sayılmadı." : "Bu lotu kazanamadın."}</div>
                )
              )}
              {reclaimBtn}
            </>
          )}
        </div>
      </div>
    </article>
  );
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-soft">{k}</dt>
      <dd className={`text-right font-mono tabular-nums ${strong ? "text-base font-bold" : ""}`}>{v}</dd>
    </div>
  );
}

function Empty({ art, text, action, onAction }: { art?: Category; text: string; action: string; onAction: () => void }) {
  return (
    <div className="flex flex-col items-center border-2 border-dashed border-ink/50 px-6 py-12 text-center">
      {art && <Engraving category={art} className="mb-5 h-40 w-40 text-felt" />}
      <p className="max-w-md text-lg">{text}</p>
      <button onClick={onAction} className={`${BTN_INK} mt-5`}>
        {action}
      </button>
    </div>
  );
}

function StepChip({ label, s }: { label: string; s: Step }) {
  const cls =
    s.status === "tamam" ? "bg-felt text-paper" : s.status === "gönderildi" ? "bg-brass text-ink" : s.status === "bekliyor" ? "bg-paper text-soft" : "bg-stamp text-sheet";
  const text = s.status === "tamam" && s.ms !== undefined ? `${label} ${s.ms} ms` : s.status === "bekliyor" ? label : `${label} ${s.status}`;
  const chip = (
    <span className={`rounded-sm px-1.5 py-0.5 text-xs font-bold tabular-nums ${cls}`} title={s.note}>
      {text}
    </span>
  );
  return s.hash ? (
    <a href={txUrl(s.hash)} target="_blank" rel="noreferrer">
      {chip}
    </a>
  ) : (
    chip
  );
}

function HeadStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-soft">{label}</div>
      <div className="font-bold tabular-nums">{value}</div>
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm font-bold">
      <span className="mb-1.5 block">{label}</span>
      <span className="block font-normal">{children}</span>
    </label>
  );
}

function ScaleSelect({ scale, on }: { scale: number; on: (v: number) => void }) {
  return (
    <select value={scale} onChange={(e) => on(Number(e.target.value))} className={SELECT_SM}>
      {SCALES.map((s) => (
        <option key={s} value={s}>
          {s}×
        </option>
      ))}
    </select>
  );
}
