"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  createPublicClient,
  createWalletClient,
  custom,
  decodeErrorResult,
  encodeDeployData,
  encodeFunctionData,
  formatEther,
  formatTransactionReceipt,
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
import { DROPT_ABI, DROPT_BYTECODE } from "./dropt-artifact";
import { FUNDER_ABI, FUNDER_BYTECODE } from "./funder-artifact";

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

/* ════════════════════════════ Ayarlar ════════════════════════════ */

const CUSTOM_RPC = process.env.NEXT_PUBLIC_MONAD_RPC || "";
const RPC_URL = CUSTOM_RPC || monadTestnet.rpcUrls.default.http[0];
// Chain ID 10143 — özel RPC verildiyse MetaMask'a da o eklenir
const CHAIN = defineChain({ ...monadTestnet, rpcUrls: { default: { http: [RPC_URL] } } });
const EXPLORER = (process.env.NEXT_PUBLIC_EXPLORER || monadTestnet.blockExplorers.default.url).replace(/\/$/, "");
const ENV_CONTRACT = process.env.NEXT_PUBLIC_DROPT_ADDRESS ?? "";

// Public RPC HTTP isteği başına rate-limit uygular (~5 istek/sn) → seyrek ama batch'li sorgu.
// Özel RPC (Alchemy/QuickNode vb.) verilirse makbuzlar 100ms'de bir sorgulanır.
const POLL_MS = CUSTOM_RPC ? 100 : 250; // makbuz sorgu aralığı = onay süresi ölçüm hassasiyeti
const REFRESH_MS = 2000; // ilanlar + bakiyeler + event'ler: tek HTTP batch
const PRICE_SAFETY_SEC = 4n; // fiyatı 4 sn önceki (daha yüksek) değerden gönder; fazlası kontratta anında iade
const SYNC_TIMEOUT_MS = 4000; // eth_sendRawTransactionSync bekleme sınırı; aşılırsa normal makbuz sorgusu devralır
const RESERVE_GAP_BLOCKS = 4n; // Monad reserve balance kuralı: aynı cüzdandan değer transferleri arası ≥ k(3) blok

const LS = {
  contract: "dropt.contract.v1",
  burner: "dropt.burner.v1",
  bots: "dropt.bots.v1",
  fast: "dropt.fast.v1",
  scale: "dropt.scale.v1",
};

const PRESETS = {
  fresh: {
    mode: 0,
    start: 1.0,
    floor: 0.5,
    qty: 20,
    duration: 360,
    titles: ["Sıcak Simit • Merkez Fırın", "Ekşi Mayalı Ekmek • Talas Fırını", "Pastırmalı Börek • Kocasinan", "Kayseri Yağlaması • Melikgazi"],
  },
  closing: {
    mode: 1,
    start: 0.5,
    floor: 0.2,
    qty: 5,
    duration: 180,
    titles: ["Kayseri Mantısı (porsiyon) • Lokanta", "Günün Çorbası + Pide • Esnaf", "Künefe Kutusu • Tatlıcı", "Sandviç Paketi • Kampüs Kafe"],
  },
} as const;
const SCALES = [1, 0.1, 0.01];

const MODE = [
  { label: "Taze fazla", badge: "bg-leaf/15 text-leaf", bar: "bg-leaf" },
  { label: "Akşam fırsatı", badge: "bg-accent/15 text-accent", bar: "bg-accent" },
];

/* ════════════════════════════ Tipler ════════════════════════════ */

type Lot = {
  id: bigint;
  seller: Address;
  title: string;
  mode: number;
  startPrice: bigint;
  floorPrice: bigint;
  startTime: bigint;
  duration: bigint;
  initialQty: bigint;
  remainingQty: bigint;
  grossSales: bigint;
  active: boolean;
};
type Via = "metamask" | "hızlı" | "bot" | "zincir";
type FeedItem = {
  hash: Hash;
  lotId?: bigint;
  buyer?: Address;
  price?: bigint;
  fee?: bigint;
  sent?: bigint;
  ms?: number;
  block?: bigint;
  status: "pending" | "success" | "reverted";
  via: Via;
  at: number;
};
type Toast = { id: number; kind: "ok" | "err" | "info"; title: string; body?: string };
type RushRow = {
  bot: Address;
  lotId: bigint;
  value: bigint;
  hash?: Hash;
  status: "hazır" | "gönderildi" | "kapıldı" | "reddedildi" | "hata";
  ms?: number;
  block?: bigint;
  note?: string;
};
type Rush = { phase: "idle" | "hazırlık" | "ateş" | "bitti"; msg?: string; rows: RushRow[]; spreadMs?: number; kind?: "spread" | "single" };
type Actor = { kind: "mm"; address: Address } | { kind: "local"; account: PrivateKeyAccount };

/* ════════════════════════════ Zincir istemcisi & yardımcılar ════════════════════════════ */

const publicClient = createPublicClient({
  chain: CHAIN,
  transport: http(RPC_URL, { batch: { batchSize: 100, wait: 8 }, retryCount: 3, retryDelay: 200 }),
  pollingInterval: POLL_MS,
  cacheTime: POLL_MS,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const short = (a?: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const mon = (wei: bigint, dec = 4) =>
  Number(formatEther(wei)).toLocaleString("tr-TR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const monNum = (x: number, dec = 4) => x.toLocaleString("tr-TR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
const toWei = (x: number) => parseEther(x.toFixed(8));
const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;
const priceDecimals = (lot: Lot) => (lot.startPrice >= parseEther("1") ? 4 : lot.startPrice >= parseEther("0.1") ? 5 : 6);

/** Kontratla birebir aynı formül (tam sayı, saniye). */
function priceWeiAt(lot: Lot, tSec: bigint): bigint {
  const elapsed = tSec > lot.startTime ? tSec - lot.startTime : 0n;
  if (elapsed >= lot.duration) return lot.floorPrice;
  return lot.startPrice - ((lot.startPrice - lot.floorPrice) * elapsed) / lot.duration;
}
/** Ekranda akıcı gösterim için ondalıklı versiyon (200ms'de bir). */
function priceFloatAt(lot: Lot, tSec: number): number {
  const s = Number(formatEther(lot.startPrice));
  const f = Number(formatEther(lot.floorPrice));
  const d = Number(lot.duration);
  const el = Math.min(Math.max(tSec - Number(lot.startTime), 0), d);
  return s - ((s - f) * el) / d;
}

const ERR_TR: Record<string, string> = {
  SoldOut: "Tükendi — başka biri senden hızlıydı (oversell engellendi)",
  InsufficientPayment: "Fiyat güncellendi, tekrar dene",
  LotNotFound: "İlan bulunamadı",
  NotOwner: "Sadece kontrat sahibi",
  NotSeller: "Sadece ilan sahibi",
  InvalidPrice: "Başlangıç fiyatı taban fiyattan yüksek olmalı",
  InvalidQuantity: "Adet en az 1 olmalı",
  DurationTooShort: "Süre en az 15 saniye olmalı",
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
      const d = decodeErrorResult({ abi: DROPT_ABI, data: raw });
      return ERR_TR[d.errorName] ?? d.errorName;
    } catch {}
  }
  const msg = e instanceof BaseError ? `${e.shortMessage} ${e.details ?? ""}` : e instanceof Error ? e.message : String(e);
  if (/nonce/i.test(msg)) return "İşlem sırası (nonce) çakıştı — tekrar dene";
  if (/insufficient funds/i.test(msg)) return "Bakiye yetersiz (fiyat + gas)";
  return e instanceof BaseError ? e.shortMessage : msg;
}

/** Kullanıcıya gösterilecek ayrıntılı hata metni (MetaMask/RPC mesajı dahil). */
function errorDetail(e: unknown): string {
  const base = humanError(e);
  if (e instanceof BaseError) {
    const extra = [e.details, e.walk()?.message].filter((x): x is string => !!x && !base.includes(x));
    return extra.length ? `${base} — ${extra[0].slice(0, 220)}` : base;
  }
  return base;
}

/* ─── Gönderim katmanı: ölçüm + Monad reserve balance koruması ─── */

const lastBlockOf = new Map<string, bigint>();
const inflightOf = new Map<string, Set<Promise<TransactionReceipt>>>();
const gasCache = new Map<string, bigint>();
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

/** Senkron gönderimle makbuzu zaten gelen tx'ler: confirm() bunları sorgulamadan kullanır. */
const syncReceipts = new Map<Hash, TransactionReceipt>();

/**
 * Monad'ın senkron RPC'si: gönderim ve makbuz tek istekte döner, sorgu aralığı kadar gecikme olmaz.
 * RPC desteklemezse ya da süre dolarsa aynı imzalı tx normal yolla gönderilir (nonce aynı → iki kez çalışamaz).
 */
async function sendRawSync(serializedTransaction: Hex): Promise<Hash> {
  const hash = keccak256(serializedTransaction);
  try {
    // Süre tam sayı olmalı: Monad RPC'si hex değeri "Invalid params" ile reddediyor.
    const raw = await publicClient.request<{ Method: string; Parameters: unknown; ReturnType: unknown }>(
      { method: "eth_sendRawTransactionSync", params: [serializedTransaction, SYNC_TIMEOUT_MS] },
      { retryCount: 0 },
    );
    if (raw) {
      syncReceipts.set(hash, formatTransactionReceipt(raw as Parameters<typeof formatTransactionReceipt>[0]));
      return hash;
    }
  } catch {}
  try {
    await publicClient.sendRawTransaction({ serializedTransaction });
  } catch (e) {
    // Senkron istek tx'i ağa ulaştırmış olabilir: öyleyse makbuz normal sorguyla gelir.
    if (!/already known|known transaction|already exists|nonce too low|lower than the current nonce/i.test(String(e))) throw e;
  }
  return hash;
}

async function sendLocal(
  account: PrivateKeyAccount,
  req: { to?: Address; data?: Hex; value?: bigint; gas: bigint; sync?: boolean },
  nonce?: number,
) {
  const fees = await getFees();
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
  const hash = req.sync ? await sendRawSync(serializedTransaction) : await publicClient.sendRawTransaction({ serializedTransaction });
  return { hash, t0 };
}

async function sendTx(actor: Actor, wallet: WalletClient | null, req: { to?: Address; data?: Hex; value?: bigint; gas?: bigint; sync?: boolean }) {
  if (actor.kind === "mm") {
    if (!wallet) throw new Error("Cüzdan bağlı değil");
    const hash = await wallet.sendTransaction({
      account: actor.address,
      chain: CHAIN,
      to: req.to,
      data: req.data,
      value: req.value,
      gas: req.gas,
    });
    return { hash, t0: performance.now(), from: actor.address }; // ölçüm: MetaMask yayınladığı an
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
  const ready = syncReceipts.get(hash);
  if (ready) {
    syncReceipts.delete(hash);
    return Promise.resolve(ready);
  }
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
  build: () => Promise<{ to?: Address; data?: Hex; value?: bigint; gas?: bigint; sync?: boolean }>,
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

async function buyGas(contract: Address, lot: Lot, from: Address, value: bigint) {
  const key = `${contract}:${lot.id}:${lot.remainingQty === lot.initialQty ? "ilk" : "sonraki"}`;
  const c = gasCache.get(key);
  if (c) return c;
  try {
    const g = await publicClient.estimateContractGas({
      address: contract,
      abi: DROPT_ABI,
      functionName: "buyNow",
      args: [lot.id],
      value,
      account: from,
    });
    const v = (g * 13n) / 10n > 110_000n ? (g * 13n) / 10n : 110_000n;
    gasCache.set(key, v);
    return v;
  } catch {
    return 200_000n;
  }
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
  const [lots, setLots] = useState<Lot[]>([]);
  const [treasury, setTreasury] = useState<bigint>(0n);
  const [owner, setOwner] = useState<Address | null>(null);
  const [mmBal, setMmBal] = useState<bigint | null>(null);

  const [burner, setBurner] = useState<PrivateKeyAccount | null>(null);
  const [burnerBal, setBurnerBal] = useState<bigint | null>(null);
  const [fastMode, setFastMode] = useState(false);
  const [topUp, setTopUp] = useState("1");
  const [scale, setScale] = useState(0.1);

  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [pendingLots, setPendingLots] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const [botCount, setBotCount] = useState(6);
  const [botBal, setBotBal] = useState<bigint | null>(null);
  const [rush, setRush] = useState<Rush>({ phase: "idle", rows: [] });

  const [form, setForm] = useState({ title: "Simit Tablası • Fırın", mode: 0, start: "0.1", floor: "0.05", duration: "240", qty: "10" });

  // Polling fonksiyonları için güncel değerler
  const contractRef = useRef(contract);
  const accountRef = useRef(account);
  const burnerRef = useRef(burner);
  contractRef.current = contract;
  accountRef.current = account;
  burnerRef.current = burner;

  /* ─── Toast ─── */
  const toastId = useRef(0);
  const toast = useCallback((kind: Toast["kind"], title: string, body?: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, kind, title, body }].slice(-5));
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 6500 : 5000);
  }, []);

  /* ─── Feed ─── */
  const upsertFeed = useCallback((hash: Hash, patch: Partial<FeedItem>, via: Via) => {
    setFeed((prev) => {
      const i = prev.findIndex((x) => x.hash === hash);
      if (i === -1) return [{ hash, status: "pending", via, at: Date.now(), ...patch } as FeedItem, ...prev].slice(0, 80);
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
    const id = setInterval(() => setNow(Date.now()), 200);
    const saved = localStorage.getItem(LS.contract) ?? "";
    setContract(isAddress(saved) ? saved : isAddress(ENV_CONTRACT) ? (ENV_CONTRACT as Address) : null);
    const pk = localStorage.getItem(LS.burner) as Hex | null;
    if (pk) setBurner(privateKeyToAccount(pk));
    setFastMode(!!pk && localStorage.getItem(LS.fast) === "1");
    const sc = Number(localStorage.getItem(LS.scale));
    if (SCALES.includes(sc)) setScale(sc);
    return () => clearInterval(id);
  }, []);

  /* ─── Zincir saati senkronu (fiyat sayacı zincirle aynı aksın) ─── */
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

  /* ─── Periyodik yenileme ─── */
  const refreshing = useRef(false);
  const latestRef = useRef<bigint | null>(null); // son bilinen blok
  const logsFromRef = useRef<bigint | null>(null); // event taraması nereden devam edecek
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    const c = contractRef.current;
    const acc = accountRef.current;
    const bu = burnerRef.current;
    // Tüm okumalar aynı anda başlatılır → viem bunları TEK HTTP batch isteğinde yollar
    const bots = storedBots();
    const latestKnown = latestRef.current;
    let from = logsFromRef.current;
    if (latestKnown !== null && (from === null || latestKnown - from > 90n)) from = latestKnown > 90n ? latestKnown - 90n : 0n;
    const logsP =
      c && latestKnown !== null && from !== null && from <= latestKnown
        ? publicClient.getContractEvents({ address: c, abi: DROPT_ABI, eventName: "ItemPurchased", fromBlock: from, toBlock: latestKnown })
        : Promise.resolve([]);
    const bnP = publicClient.getBlockNumber();
    const readsP = Promise.all([
      c ? publicClient.readContract({ address: c, abi: DROPT_ABI, functionName: "getAllLots" }) : Promise.resolve(null),
      c ? publicClient.readContract({ address: c, abi: DROPT_ABI, functionName: "treasuryBalance" }) : Promise.resolve(null),
      acc ? publicClient.getBalance({ address: acc }) : Promise.resolve(null),
      bu ? publicClient.getBalance({ address: bu.address }) : Promise.resolve(null),
      Promise.all(bots.map((b) => publicClient.getBalance({ address: b.address }))),
    ]);
    readsP.catch(() => {}); // aşağıda ele alınıyor; erken hata "unhandled" sayılmasın
    try {
      // Zincirdeki tüm alımlar (başka cihazlardan gelenler dahil)
      const [bnR, logsR] = await Promise.allSettled([bnP, logsP]);
      if (logsR.status === "fulfilled" && latestKnown !== null) {
        logsFromRef.current = latestKnown + 1n;
        for (const l of logsR.value) {
          if (!l.transactionHash) continue;
          upsertFeed(
            l.transactionHash,
            { lotId: l.args.lotId, buyer: l.args.buyer, price: l.args.price, fee: l.args.fee, block: l.blockNumber ?? undefined, status: "success" },
            "zincir",
          );
        }
      }
      if (bnR.status === "fulfilled") latestRef.current = bnR.value;
    } catch {}
    try {
      const [all, tb, mb, bb, botBals] = await readsP;
      if (all) setLots(all.map((l) => ({ ...l })));
      if (tb !== null) setTreasury(tb);
      setMmBal(mb);
      setBurnerBal(bb);
      setBotBal(bots.length ? botBals.reduce((a, b) => a + b, 0n) : null);
    } catch {
      /* RPC anlık hata verebilir; bir sonraki turda tekrar */
    } finally {
      refreshing.current = false;
    }
  }, [upsertFeed]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh, contract, account, burner]);

  useEffect(() => {
    setOwner(null);
    setLots([]);
    logsFromRef.current = null;
    if (!contract) return;
    (async () => {
      try {
        const code = await publicClient.getCode({ address: contract });
        if (!code || code === "0x") {
          // Kod yoksa bu bir kontrat değil (ör. cüzdan adresi yapıştırılmış): bağlantıyı kaldır
          localStorage.removeItem(LS.contract);
          setContract(null);
          toast("err", "Bu adreste kontrat yok", `${short(contract)} bir cüzdan adresi. 'Kontratı yayınla' ile yeni kontrat yayınla.`);
          return;
        }
        setOwner(await publicClient.readContract({ address: contract, abi: DROPT_ABI, functionName: "owner" }));
      } catch {
        toast("err", "Kontrat okunamadı", "RPC yoğun olabilir ya da adres Dropt kontratı değil. Birkaç saniye sonra sayfayı yenile.");
      }
    })();
  }, [contract, toast]);

  /* ════════════════ Eylemler ════════════════ */

  const chainNowSec = () => (Date.now() + offsetRef.current) / 1000;
  const wrongChain = !!account && walletChainId !== null && walletChainId !== CHAIN.id;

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
      toast("err", "Bağlanılamadı", humanError(e));
    }
  };

  const switchChain = async () => {
    const w = walletRef.current;
    if (!w) return;
    try {
      await w.switchChain({ id: CHAIN.id });
    } catch {
      try {
        await w.addChain({ chain: CHAIN });
        await w.switchChain({ id: CHAIN.id });
      } catch (e) {
        toast("err", "Monad Testnet eklenemedi", humanError(e));
      }
    }
  };

  const actor = (): Actor | null => {
    if (fastMode && burner) return { kind: "local", account: burner };
    if (account && walletRef.current) return { kind: "mm", address: account };
    return null;
  };

  const requireReady = (needMM = false): Actor | null => {
    if (!contract) {
      toast("err", "Önce kontratı kur", "Deploy et ya da adres yapıştır.");
      return null;
    }
    if (needMM || !fastMode) {
      if (!account) {
        toast("err", "Cüzdan bağlı değil", "Sağ üstten MetaMask'ı bağla.");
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

  /* ─── Deploy (tek tık, MetaMask) ─── */
  /** MetaMask'ın gerçekten Monad Testnet'te olduğundan emin ol (state'e güvenmeden). */
  const ensureChain = async () => {
    const w = walletRef.current;
    if (!w) throw new Error("Cüzdan bağlı değil");
    const id = await w.getChainId();
    if (id !== CHAIN.id) {
      await switchChain();
      const id2 = await w.getChainId();
      if (id2 !== CHAIN.id) throw new Error(`MetaMask şu an chain ${id2} üzerinde; Monad Testnet'e (10143) geç.`);
    }
    setWalletChainId(CHAIN.id);
  };

  const deploy = async () => {
    if (!account || !walletRef.current) return toast("err", "Önce MetaMask'ı bağla");
    if (wrongChain) return toast("err", "Yanlış ağ", "Monad Testnet'e geç.");
    setBusy("deploy");
    try {
      const w = walletRef.current;
      await ensureChain();
      // Gas'ı biz tahmin edip veriyoruz: MetaMask'ın kendi tahmini public RPC limitine takılmasın
      let gas = 1_400_000n;
      try {
        gas = ((await publicClient.estimateGas({ account, data: DROPT_BYTECODE })) * 12n) / 10n;
      } catch {}
      const hash = await w.deployContract({ abi: DROPT_ABI, bytecode: DROPT_BYTECODE, account, chain: CHAIN, gas });
      const { receipt, ms } = await confirm(hash, performance.now(), account);
      if (!receipt.contractAddress) throw new Error("Kontrat adresi alınamadı");
      localStorage.setItem(LS.contract, receipt.contractAddress);
      setContract(receipt.contractAddress);
      toast("ok", `Kontrat yayında • ${ms}ms`, receipt.contractAddress);
    } catch (e) {
      console.error("Deploy hatası:", e);
      toast("err", "Deploy başarısız", errorDetail(e));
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

  /* ─── İlan aç ─── */
  type LotInput = { title: string; mode: number; start: bigint; floor: bigint; duration: bigint; qty: bigint };

  const createLots = async (items: LotInput[], label: string) => {
    const act = requireReady();
    if (!act || !contract) return;
    setBusy(label);
    try {
      const datas = items.map((it) =>
        encodeFunctionData({
          abi: DROPT_ABI,
          functionName: "createLot",
          args: [it.title, it.mode, it.start, it.floor, it.duration, it.qty],
        }),
      );
      const dones: Promise<{ receipt: TransactionReceipt; ms: number }>[] = [];
      if (act.kind === "local") {
        // Popup'sız: hepsi aynı anda (sadece gas harcar → reserve kuralına takılmaz)
        const from = act.account.address;
        const sent = await withLock(from, async () => {
          const est = await publicClient.estimateGas({ account: from, to: contract, data: datas[0] });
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
        parseEventLogs({ abi: DROPT_ABI, logs: receipt.logs, eventName: "LotCreated" }).map((l) => `#${l.args.lotId}`),
      );
      const avg = Math.round(results.reduce((a, r) => a + r.ms, 0) / results.length);
      toast("ok", `İlan açıldı ${ids.join(", ")} • ${avg}ms`, items.map((i) => i.title).join(" · "));
      refresh();
    } catch (e) {
      console.error("İlan hatası:", e);
      toast("err", "İlan açılamadı", errorDetail(e));
    } finally {
      setBusy(null);
    }
  };

  const presetInput = (kind: "fresh" | "closing", n = 0): LotInput => {
    const p = PRESETS[kind];
    return {
      title: p.titles[(n + Math.floor(Math.random() * p.titles.length)) % p.titles.length],
      mode: p.mode,
      start: toWei(p.start * scale),
      floor: toWei(p.floor * scale),
      duration: BigInt(p.duration),
      qty: BigInt(p.qty),
    };
  };

  const createManual = () => {
    try {
      const it: LotInput = {
        title: form.title.trim() || "Ürün",
        mode: form.mode,
        start: parseEther(form.start.replace(",", ".")),
        floor: parseEther(form.floor.replace(",", ".")),
        duration: BigInt(form.duration),
        qty: BigInt(form.qty),
      };
      createLots([it], "manual");
    } catch {
      toast("err", "Form değerleri geçersiz");
    }
  };

  /* ─── Şimdi Kap ─── */
  const buy = async (lot: Lot) => {
    const act = requireReady();
    if (!act || !contract) return;
    const key = lot.id.toString();
    setPendingLots((p) => ({ ...p, [key]: true }));
    const via: Via = act.kind === "mm" ? "metamask" : "hızlı";
    try {
      const from = act.kind === "mm" ? act.address : act.account.address;
      const data = encodeFunctionData({ abi: DROPT_ABI, functionName: "buyNow", args: [lot.id] });
      const { hash, req, done } = await sendGuarded(
        act,
        walletRef.current,
        async () => {
          // fiyat, bekleme bittikten SONRA hesaplanır (daha taze = daha az iade)
          const value = priceWeiAt(lot, BigInt(Math.floor(chainNowSec())) - PRICE_SAFETY_SEC);
          const gas = act.kind === "local" ? await buyGas(contract, lot, from, value) : undefined;
          return { to: contract, data, value, gas, sync: true };
        },
        { guard: true, onWait: () => toast("info", "Monad reserve kuralı", "Aynı cüzdandan ardışık alım: 3 blok (~1 sn) sıraya alındı…") },
      );
      const value = req.value ?? 0n;
      upsertFeed(hash, { lotId: lot.id, buyer: from, sent: value, status: "pending" }, via);
      const { receipt, ms } = await done;
      if (receipt.status === "success") {
        const ev = parseEventLogs({ abi: DROPT_ABI, logs: receipt.logs, eventName: "ItemPurchased" })[0]?.args;
        upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber, price: ev?.price, fee: ev?.fee }, via);
        if (ev) {
          toast(
            "ok",
            `Kapıldı! ${ms}ms • ${mon(ev.price, priceDecimals(lot))} MON • %95 İşletme / %5 Platform`,
            `İşletmeye ${mon(ev.price - ev.fee, 5)} • Platforma ${mon(ev.fee, 5)} • Sana iade ${mon(value - ev.price, 5)} MON • Blok #${receipt.blockNumber}`,
          );
        }
      } else {
        upsertFeed(hash, { status: "reverted", ms, block: receipt.blockNumber }, via);
        toast("err", `Kaçırdın! ${ms}ms`, "İşlem reddedildi — stok bitti ya da fiyat değişti. Çift satış yok.");
      }
      refresh();
    } catch (e) {
      console.error("Alım hatası:", e);
      toast("err", "Alım başarısız", errorDetail(e));
    } finally {
      setPendingLots((p) => ({ ...p, [key]: false }));
    }
  };

  const closeLot = async (lot: Lot) => {
    const act = requireReady();
    if (!act || !contract) return;
    try {
      const data = encodeFunctionData({ abi: DROPT_ABI, functionName: "closeLot", args: [lot.id] });
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      await s.done;
      toast("info", `#${lot.id} kapatıldı`);
      refresh();
    } catch (e) {
      toast("err", "Kapatılamadı", humanError(e));
    }
  };

  const withdraw = async () => {
    const act = requireReady(true);
    if (!act || !contract) return;
    setBusy("withdraw");
    try {
      const data = encodeFunctionData({ abi: DROPT_ABI, functionName: "withdrawTreasury" });
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: contract, data }), { guard: false });
      const { ms } = await s.done;
      toast("ok", `Kasa çekildi • ${ms}ms`, `${mon(treasury, 5)} MON → ${short(account!)}`);
      refresh();
    } catch (e) {
      toast("err", "Çekilemedi", humanError(e));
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
      const value = parseEther(topUp.replace(",", "."));
      const s = await sendGuarded(act, walletRef.current, async () => ({ to: b.address, value }), { guard: true });
      const { ms } = await s.done;
      toast("ok", `Hızlı cüzdan yüklendi • ${ms}ms`, `${topUp} MON → ${short(b.address)}`);
      refresh();
    } catch (e) {
      console.error("Yükleme hatası:", e);
      toast("err", "Yükleme başarısız", errorDetail(e));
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
      toast("err", "Geri gönderilemedi", humanError(e));
    } finally {
      setBusy(null);
    }
  };

  /* ─── 18:00 Hücumu: N farklı alıcı aynı anda ─── */
  const activeLots = lots.filter((l) => l.active && l.remainingQty > 0n);

  const pickTargets = (kind: "spread" | "single", n: number): Lot[] => {
    const act = [...activeLots].sort((a, b) => Number(b.id - a.id));
    if (!act.length) return [];
    if (kind === "single") {
      const hot = [...act].sort((a, b) => Number(a.remainingQty - b.remainingQty))[0];
      return Array.from({ length: n }, () => hot);
    }
    return Array.from({ length: n }, (_, i) => act[i % act.length]);
  };

  const runRush = async (kind: "spread" | "single") => {
    if (!contract) return toast("err", "Önce kontratı kur");
    const b = burner;
    if (!b || !burnerBal) return toast("err", "Hızlı cüzdan boş", "Hücum alıcılarını hızlı cüzdan fonlar: önce 'Yükle'.");
    const targets = pickTargets(kind, botCount);
    if (!targets.length) return toast("err", "Aktif ilan yok", "Önce bir ilan aç.");
    const tNowStart = BigInt(Math.floor(chainNowSec()));
    setRush({ phase: "hazırlık", msg: "Alıcı cüzdanları hazırlanıyor…", rows: [], kind });
    try {
      const fees = await getFees(true);
      const bots = loadBots(botCount);
      // 1) Hazırlık: her alıcı cüzdanına en fazla 1 alımlık MON + gas
      const needs = targets.map((lot) => priceWeiAt(lot, tNowStart) + 220_000n * fees.maxFeePerGas);
      const bals = await Promise.all(bots.map((x) => publicClient.getBalance({ address: x.address })));
      const toFund = bots
        .map((x, i) => ({ x, amt: bals[i] < needs[i] ? (needs[i] * 12n) / 10n - bals[i] : 0n }))
        .filter((y) => y.amt > 0n);
      const total = toFund.reduce((a, y) => a + y.amt, 0n);
      if (total > 0n && burnerBal < total + (150_000n + 65_000n * BigInt(toFund.length)) * fees.maxFeePerGas) {
        throw new Error(`Hızlı cüzdanda ~${mon(total, 3)} MON gerekli, ${mon(burnerBal, 3)} var. 'Yükle' ile artır ya da ölçeği küçült.`);
      }
      if (toFund.length) {
        // Tek işlem: N ayrı transfer reserve kuralı yüzünden her biri için 3 blok beklerdi
        setRush((r) => ({ ...r, msg: `${toFund.length} alıcı tek işlemde fonlanıyor…` }));
        const data = encodeDeployData({
          abi: FUNDER_ABI,
          bytecode: FUNDER_BYTECODE,
          args: [toFund.map((y) => y.x.address), toFund.map((y) => y.amt)],
        });
        const s = await sendGuarded({ kind: "local", account: b }, null, async () => ({ data, value: total, sync: true }), { guard: true });
        const { receipt } = await s.done;
        if (receipt.status !== "success") throw new Error("Alıcılar fonlanamadı, MON hızlı cüzdanda kaldı. Tekrar dene.");
      }

      // 2) İmzala: hepsi önceden imzalanır, sonra aynı anda ağa basılır
      setRush((r) => ({ ...r, msg: "İşlemler imzalanıyor…" }));
      const tNow = BigInt(Math.floor(chainNowSec())) - PRICE_SAFETY_SEC;
      const signed = await Promise.all(
        bots.map(async (bot, i) => {
          const lot = targets[i];
          await reserveGuard(bot.address); // önceki hücumdan bu yana ≥3 blok geçsin
          const value = priceWeiAt(lot, tNow);
          const gas = await buyGas(contract, lot, bot.address, value);
          const nonce = await publicClient.getTransactionCount({ address: bot.address, blockTag: "pending" });
          const serializedTransaction = await bot.signTransaction({
            chainId: CHAIN.id,
            type: "eip1559",
            to: contract,
            data: encodeFunctionData({ abi: DROPT_ABI, functionName: "buyNow", args: [lot.id] }),
            value,
            gas,
            nonce,
            maxFeePerGas: fees.maxFeePerGas,
            maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
          });
          return { bot, lot, value, serializedTransaction };
        }),
      );
      const rows: RushRow[] = signed.map((s) => ({ bot: s.bot.address, lotId: s.lot.id, value: s.value, status: "hazır" }));
      setRush({ phase: "ateş", msg: `${rows.length} alıcı aynı anda saldırıyor!`, rows, kind });

      // 3) ATEŞ: tüm tx'ler aynı anda
      const setRow = (i: number, patch: Partial<RushRow>) =>
        setRush((r) => ({ ...r, rows: r.rows.map((row, j) => (j === i ? { ...row, ...patch } : row)) }));
      const sendTimes: number[] = [];
      await Promise.all(
        signed.map(async (s, i) => {
          try {
            const t0 = performance.now();
            sendTimes.push(t0);
            const hash = await publicClient.sendRawTransaction({ serializedTransaction: s.serializedTransaction });
            setRow(i, { hash, status: "gönderildi" });
            upsertFeed(hash, { lotId: s.lot.id, buyer: s.bot.address, sent: s.value, status: "pending" }, "bot");
            const { receipt, ms } = await confirm(hash, t0, s.bot.address);
            if (receipt.status === "success") {
              const ev = parseEventLogs({ abi: DROPT_ABI, logs: receipt.logs, eventName: "ItemPurchased" })[0]?.args;
              setRow(i, { status: "kapıldı", ms, block: receipt.blockNumber, note: ev ? `${mon(ev.price, priceDecimals(s.lot))} MON` : undefined });
              upsertFeed(hash, { status: "success", ms, block: receipt.blockNumber, price: ev?.price, fee: ev?.fee }, "bot");
            } else {
              setRow(i, { status: "reddedildi", ms, block: receipt.blockNumber, note: "Tükendi • oversell engellendi" });
              upsertFeed(hash, { status: "reverted", ms, block: receipt.blockNumber }, "bot");
            }
          } catch (e) {
            setRow(i, { status: "hata", note: humanError(e) });
          }
        }),
      );
      const spreadMs = sendTimes.length ? Math.round(Math.max(...sendTimes) - Math.min(...sendTimes)) : 0;
      setRush((r) => ({ ...r, phase: "bitti", msg: undefined, spreadMs }));
      refresh();
    } catch (e) {
      setRush((r) => ({ ...r, phase: "bitti", msg: humanError(e) }));
      toast("err", "Hücum durdu", humanError(e));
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
      toast("err", "Toplanamadı", humanError(e));
    } finally {
      setBusy(null);
    }
  };

  /* ════════════════ Türetilmiş veriler ════════════════ */

  const chainNow = (now + offsetRef.current) / 1000;
  const gross = lots.reduce((a, l) => a + l.grossSales, 0n);
  const measured = feed.filter((f) => f.ms !== undefined && f.status === "success");
  const avgMs = measured.length ? Math.round(measured.reduce((a, f) => a + (f.ms ?? 0), 0) / measured.length) : null;
  const lastMs = measured[0]?.ms ?? null;
  const lotTitle = (id?: bigint) => lots.find((l) => l.id === id)?.title ?? (id ? `#${id}` : "—");
  const isOwner = !!account && !!owner && account.toLowerCase() === owner.toLowerCase();
  const sortedLots = [
    ...activeLots.sort((a, b) => Number(b.id - a.id)),
    ...lots.filter((l) => !(l.active && l.remainingQty > 0n)).sort((a, b) => Number(b.id - a.id)).slice(0, 6),
  ];
  const buyerAddr = fastMode && burner ? burner.address : account;

  const rushBlocks = (() => {
    const m = new Map<string, { n: number; lots: Set<string>; ok: number; rej: number }>();
    for (const r of rush.rows) {
      if (r.block === undefined) continue;
      const k = r.block.toString();
      const e = m.get(k) ?? { n: 0, lots: new Set(), ok: 0, rej: 0 };
      e.n++;
      e.lots.add(r.lotId.toString());
      if (r.status === "kapıldı") e.ok++;
      if (r.status === "reddedildi") e.rej++;
      m.set(k, e);
    }
    return [...m.entries()].sort((a, b) => Number(BigInt(a[0]) - BigInt(b[0])));
  })();
  const rushOk = rush.rows.filter((r) => r.status === "kapıldı").length;
  const rushRej = rush.rows.filter((r) => r.status === "reddedildi").length;
  const rushMs = rush.rows.filter((r) => r.ms !== undefined).map((r) => r.ms!);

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

  return (
    <div className="min-h-screen bg-bg text-cream">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(247,163,75,0.10),transparent_55%)]" />

      {/* ═══ Üst bar ═══ */}
      <header className="sticky top-0 z-30 border-b border-line/60 bg-bg/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4">
          <div className="font-display text-2xl font-extrabold tracking-tight">
            Drop<span className="text-accent">t</span>
          </div>
          <HeadStat label="Platform kasası (%5)" value={`${mon(treasury, 2)} MON`} />
          <HeadStat label="Toplam ciro" value={`${mon(gross, 2)} MON`} />
          <HeadStat
            label="Ortalama onay"
            value={avgMs !== null ? `${avgMs} ms` : "Henüz alım yok"}
            sub={lastMs !== null ? `son ${lastMs} ms · ${measured.length} alım` : undefined}
          />
          <div className="ml-auto flex items-center gap-2">
            {wrongChain && (
              <button onClick={switchChain} className="rounded-xl bg-red-500/90 px-3 py-2.5 text-sm font-bold text-white hover:bg-red-400">
                Monad Testnet&apos;e geç
              </button>
            )}
            {account ? (
              <a
                href={addrUrl(account)}
                target="_blank"
                rel="noreferrer"
                className="rounded-xl border border-line px-4 py-2 text-right transition hover:border-accent/60"
              >
                <div className="font-mono text-xs text-muted">{short(account)}</div>
                <div className="text-sm font-bold tabular-nums">{mmBal !== null ? `${mon(mmBal, 2)} MON` : "…"}</div>
              </a>
            ) : (
              <button
                onClick={connect}
                className="rounded-xl border border-line px-5 py-3 text-sm font-bold transition hover:border-accent hover:text-accent"
              >
                MetaMask bağla
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="relative mx-auto max-w-6xl space-y-8 px-5 pb-16 pt-10">
        {/* ═══ Hero ═══ */}
        <section className="grid items-end gap-8 lg:grid-cols-[1.4fr_1fr]">
          <div>
            <h1 className="font-display text-5xl font-extrabold leading-[1.02] tracking-tight sm:text-6xl lg:text-7xl">
              Fiyat her saniye düşüyor. İlk basan kapar.
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted">
              Fırın ve kafelerin elinde kalan taze ürünler. Beklersen ucuzlar, çok beklersen başkası alır.
            </p>
            <div className="mt-5 flex flex-wrap gap-2 text-xs text-muted">
              <Chip>%95 işletmeye, %5 platforma — aynı işlemde</Chip>
              <Chip>Fazla ödeme anında iade</Chip>
              <Chip>Stok bitince gerisi reddedilir, çift satış yok</Chip>
            </div>
          </div>

          {/* Hızlı Cüzdan */}
          <div className="rounded-2xl bg-card p-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-baseline gap-3">
                <span className="text-lg font-bold">Hızlı Cüzdan</span>
                <span className="text-lg font-bold tabular-nums text-accent">{burnerBal !== null ? `${mon(burnerBal, 2)} MON` : "0,00 MON"}</span>
              </div>
              <button
                onClick={toggleFast}
                className={`relative h-7 w-12 shrink-0 rounded-full transition ${fastMode ? "bg-accent" : "bg-line"}`}
                aria-label="Hızlı cüzdanı aç/kapat"
                title={fastMode ? "Açık: alımlar onay penceresi açmadan" : "Kapalı: alımlar MetaMask ile"}
              >
                <span className={`absolute top-1 h-5 w-5 rounded-full bg-cream transition-all ${fastMode ? "left-6" : "left-1"}`} />
              </button>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Tek dokunuşla alır, onay penceresi açmaz. Anahtarı bu tarayıcıda durur, yalnızca testnet MON&apos;u koy.
            </p>
            {burner ? (
              <>
                <button onClick={copyBurner} className="mt-3 border-b border-cream/40 pb-0.5 text-sm font-semibold hover:border-accent hover:text-accent">
                  {short(burner.address)} adresini kopyala
                </button>
                <div className="mt-4 flex gap-2">
                  <input
                    value={topUp}
                    onChange={(e) => setTopUp(e.target.value)}
                    className="w-20 rounded-xl border border-line bg-bg px-3 py-2 text-right font-mono text-sm outline-none focus:border-accent"
                    aria-label="Yüklenecek MON"
                  />
                  <button
                    onClick={fundBurner}
                    disabled={!!busy}
                    className="flex-1 rounded-xl bg-accent px-3 py-2 text-sm font-bold text-bg hover:brightness-110 disabled:opacity-50"
                  >
                    {busy === "fund" ? "Yükleniyor…" : "MetaMask'tan yükle"}
                  </button>
                  <button
                    onClick={sweepBurner}
                    disabled={!!busy}
                    className="rounded-xl border border-line px-3 py-2 text-sm hover:border-accent/60 disabled:opacity-50"
                    title="Kalan bakiyeyi MetaMask'a geri gönder"
                  >
                    Geri al
                  </button>
                </div>
              </>
            ) : (
              <button onClick={toggleFast} className="mt-3 border-b border-cream/40 pb-0.5 text-sm font-semibold hover:border-accent hover:text-accent">
                Hızlı cüzdanı oluştur
              </button>
            )}
          </div>
        </section>

        {/* ═══ Kontratı bağla ═══ */}
        {mounted && !contract && (
          <section className="rounded-2xl border border-dashed border-line p-7">
            <h2 className="font-display text-2xl font-bold">Kontratı bağla</h2>
            <p className="mt-2 text-muted">Kontratı buradan Monad Testnet&apos;e yayınla ya da Remix&apos;te yayınladığın adresi yapıştır.</p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                onClick={account ? deploy : connect}
                disabled={busy === "deploy"}
                className="rounded-xl bg-accent px-5 py-3 font-bold text-bg hover:brightness-110 disabled:opacity-50"
              >
                {busy === "deploy" ? "Yayınlanıyor…" : account ? "Kontratı yayınla" : "Önce MetaMask bağla"}
              </button>
              <span className="text-muted">ya da</span>
              <input
                value={addrInput}
                onChange={(e) => setAddrInput(e.target.value)}
                placeholder="0x… kontrat adresi"
                className="w-96 max-w-full rounded-xl border border-line bg-bg px-4 py-3 font-mono text-sm outline-none focus:border-accent"
              />
              <button onClick={useAddress} className="rounded-xl border border-line px-5 py-3 font-semibold hover:border-accent/60">
                Bağla
              </button>
            </div>
          </section>
        )}

        {/* ═══ Şu an düşenler ═══ */}
        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-3xl font-extrabold tracking-tight">Şu an düşenler</h2>
            <span className="text-sm text-muted">
              {activeLots.length} aktif ilan · alıcı {buyerAddr ? `${fastMode ? "hızlı cüzdan" : "MetaMask"} ${short(buyerAddr)}` : "bağlı değil"}
            </span>
          </div>
          {sortedLots.length === 0 ? (
            <div className="rounded-2xl bg-card p-10 text-center text-muted">
              {contract ? "Henüz ilan yok. Aşağıdan elinde kalanı listele." : "Kontrat bağlanınca ilanlar burada canlı akacak."}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {sortedLots.map((lot) => (
                <LotCard
                  key={lot.id.toString()}
                  lot={lot}
                  chainNow={chainNow}
                  ready={mounted && now > 0}
                  pending={!!pendingLots[lot.id.toString()]}
                  onBuy={() => buy(lot)}
                  canClose={!!buyerAddr && buyerAddr.toLowerCase() === lot.seller.toLowerCase()}
                  onClose={() => closeLot(lot)}
                />
              ))}
            </div>
          )}
        </section>

        {/* ═══ İşletme + Hücum ═══ */}
        <section className="grid gap-4 lg:grid-cols-5">
          <div className="self-start rounded-2xl bg-card p-6 lg:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-bold">Elinde kalanı listele</h2>
                <p className="text-sm text-muted">İşletme tarafı. Tek dokunuşla hazır senaryo aç.</p>
              </div>
              <label className="flex items-center gap-2 text-xs text-muted">
                Fiyat ölçeği
                <select
                  value={scale}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setScale(v);
                    localStorage.setItem(LS.scale, String(v));
                  }}
                  className="rounded-lg border border-line bg-bg px-2 py-1 text-cream"
                >
                  {SCALES.map((s) => (
                    <option key={s} value={s}>
                      {s}× {s === 1 ? "(sunum)" : s === 0.1 ? "(testnet)" : "(düşük bakiye)"}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <PresetButton
                tone="leaf"
                title="Taze fazla"
                line={`${monNum(PRESETS.fresh.start * scale, 2)} → ${monNum(PRESETS.fresh.floor * scale, 2)} MON · ${PRESETS.fresh.qty} adet · ${PRESETS.fresh.duration} sn`}
                hint="Gün içinde 100 yapıldı, 80 satıldı, 20 kaldı."
                busy={busy === "fresh"}
                disabled={!!busy}
                onClick={() => createLots([presetInput("fresh")], "fresh")}
              />
              <PresetButton
                tone="accent"
                title="Akşam 18:00 fırsatı"
                line={`${monNum(PRESETS.closing.start * scale, 2)} → ${monNum(PRESETS.closing.floor * scale, 2)} MON · ${PRESETS.closing.qty} adet · ${PRESETS.closing.duration} sn`}
                hint="Kapanışa az kaldı, kalanlar hızla ucuzlar."
                busy={busy === "closing"}
                disabled={!!busy}
                onClick={() => createLots([presetInput("closing")], "closing")}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                onClick={() => createLots([presetInput("fresh", 0), presetInput("fresh", 1), presetInput("closing", 0), presetInput("closing", 1)], "market")}
                disabled={!!busy}
                className="rounded-xl border border-line px-4 py-2 text-sm font-semibold hover:border-accent/60 disabled:opacity-50"
              >
                {busy === "market" ? "Pazar kuruluyor…" : "Pazarı doldur (4 işletme)"}
              </button>
              <span className="text-xs text-muted">{fastMode ? "Hızlı cüzdan açık: 4 ilan aynı anda gider." : "MetaMask'ta her ilan için onay istenir."}</span>
            </div>

            <details className="mt-5 rounded-xl border border-line/70 p-4">
              <summary className="cursor-pointer text-sm font-semibold">Kendi ilanını gir</summary>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6">
                <input
                  className="col-span-2 rounded-lg border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="Ürün adı"
                />
                <select
                  className="rounded-lg border border-line bg-bg px-2 py-2 text-sm"
                  value={form.mode}
                  onChange={(e) => setForm({ ...form, mode: Number(e.target.value) })}
                >
                  <option value={0}>Taze fazla</option>
                  <option value={1}>Akşam fırsatı</option>
                </select>
                <Field label="Başlangıç" v={form.start} on={(v) => setForm({ ...form, start: v })} />
                <Field label="Taban" v={form.floor} on={(v) => setForm({ ...form, floor: v })} />
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Sn" v={form.duration} on={(v) => setForm({ ...form, duration: v })} />
                  <Field label="Adet" v={form.qty} on={(v) => setForm({ ...form, qty: v })} />
                </div>
              </div>
              <button
                onClick={createManual}
                disabled={!!busy}
                className="mt-3 rounded-xl bg-cream px-4 py-2 text-sm font-bold text-bg hover:brightness-95 disabled:opacity-50"
              >
                {busy === "manual" ? "Açılıyor…" : "İlanı aç"}
              </button>
            </details>
          </div>

          {/* 18:00 hücumu */}
          <div className="rounded-2xl bg-card p-6 lg:col-span-2">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">18:00 hücumu</h2>
              <label className="flex items-center gap-1 text-xs text-muted">
                Alıcı
                <select
                  value={botCount}
                  onChange={(e) => setBotCount(Number(e.target.value))}
                  className="rounded-lg border border-line bg-bg px-2 py-1 text-cream"
                >
                  {[4, 6, 8, 12].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="mt-1 text-sm text-muted">
              {botCount} ayrı cüzdan aynı anda &quot;kap&quot;a basar. Hızlı cüzdan alıcıları fonlar.
              {botBal !== null && <> Alıcılarda {mon(botBal, 2)} MON var.</>}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                onClick={() => runRush("spread")}
                disabled={rush.phase === "hazırlık" || rush.phase === "ateş"}
                className="rounded-xl bg-accent px-3 py-3 text-left text-sm font-bold text-bg hover:brightness-110 disabled:opacity-50"
              >
                Paralel hücum
                <div className="text-xs font-medium opacity-80">farklı ilanlara aynı anda</div>
              </button>
              <button
                onClick={() => runRush("single")}
                disabled={rush.phase === "hazırlık" || rush.phase === "ateş"}
                className="rounded-xl border border-accent/60 px-3 py-3 text-left text-sm font-bold text-accent hover:bg-accent/10 disabled:opacity-50"
              >
                Tek ilana hücum
                <div className="text-xs font-medium opacity-80">stoktan fazla alıcı</div>
              </button>
            </div>
            {storedBotsExist(mounted) && (
              <button onClick={sweepBots} disabled={!!busy} className="mt-2 text-xs text-muted underline hover:text-cream">
                {busy === "sweepBots" ? "toplanıyor…" : "alıcılardaki MON'u geri topla"}
              </button>
            )}

            {rush.phase !== "idle" && (
              <div className="mt-4 rounded-xl bg-bg/60 p-4 text-sm">
                {rush.msg && <div className="mb-2 animate-pulse text-accent">{rush.msg}</div>}
                {rush.phase === "bitti" && rush.rows.length > 0 && (
                  <div className="mb-3 grid grid-cols-3 gap-2 text-center">
                    <Mini label="kaptı" value={String(rushOk)} cls="text-leaf" />
                    <Mini label="reddedildi" value={String(rushRej)} cls="text-red-300" />
                    <Mini
                      label="ort. onay"
                      value={rushMs.length ? `${Math.round(rushMs.reduce((a, b) => a + b, 0) / rushMs.length)} ms` : "—"}
                      cls="text-accent"
                    />
                  </div>
                )}
                {rushBlocks.length > 0 && (
                  <div className="mb-3 space-y-1">
                    {rushBlocks.map(([bn, e]) => (
                      <div key={bn} className="rounded-lg bg-accent/10 px-3 py-1.5 text-xs text-cream">
                        Blok #{bn}: <b>{e.n} alım</b> · {e.lots.size} farklı ilan · {e.ok} kaptı
                        {e.rej > 0 && <> · {e.rej} reddedildi</>}
                      </div>
                    ))}
                  </div>
                )}
                <div className="max-h-48 space-y-1 overflow-auto text-xs">
                  {rush.rows.map((r, i) => (
                    <div key={i} className="flex items-center justify-between gap-2">
                      <span className="font-mono text-muted">
                        {short(r.bot)} → #{r.lotId.toString()}
                      </span>
                      <span className="flex items-center gap-2">
                        {r.ms !== undefined && <span className="tabular-nums">{r.ms} ms</span>}
                        <RushChip s={r.status} />
                        {r.hash && (
                          <a href={txUrl(r.hash)} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                            tx
                          </a>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                {rushRej > 0 && (
                  <div className="mt-2 text-xs text-muted">Reddedilenler: stok bitince kontrat geri çevirdi. Kimseye iki kez satılmadı.</div>
                )}
              </div>
            )}
            <p className="mt-4 text-xs leading-relaxed text-muted">
              Monad&apos;da 10 MON altı bir cüzdan 3 blokta tek bir para transferi yapabilir. Bu yüzden her alıcı ayrı cüzdan.
            </p>
          </div>
        </section>

        {/* ═══ Son kapışlar ═══ */}
        <section className="rounded-2xl bg-card p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-xl font-bold">Son kapışlar</h2>
            <span className="text-xs text-muted">Onay süresi: işlem ağa ulaştığı andan bloğa girene kadar</span>
          </div>
          {feed.length === 0 ? (
            <div className="py-6 text-center text-muted">Henüz alım yok.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-line/60">
                    <th className="py-2 pr-3 font-medium">Durum</th>
                    <th className="py-2 pr-3 font-medium">Ürün</th>
                    <th className="py-2 pr-3 font-medium">Alıcı</th>
                    <th className="py-2 pr-3 text-right font-medium">Fiyat</th>
                    <th className="py-2 pr-3 text-right font-medium">İşletme / Platform</th>
                    <th className="py-2 pr-3 text-right font-medium">Onay</th>
                    <th className="py-2 pr-3 text-right font-medium">Blok</th>
                    <th className="py-2 font-medium">İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {feed.slice(0, 40).map((f) => (
                    <tr key={f.hash} className="border-b border-line/40 last:border-0">
                      <td className="py-2.5 pr-3">
                        {f.status === "pending" ? (
                          <span className="text-muted">bekliyor</span>
                        ) : f.status === "success" ? (
                          <span className="font-semibold text-leaf">kaptı</span>
                        ) : (
                          <span className="text-red-300">reddedildi</span>
                        )}
                      </td>
                      <td className="max-w-[220px] truncate py-2.5 pr-3">{lotTitle(f.lotId)}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-muted">
                        {short(f.buyer)} <ViaChip via={f.via} />
                      </td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{f.price !== undefined ? mon(f.price, 4) : "—"}</td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-muted">
                        {f.price !== undefined && f.fee !== undefined ? `${mon(f.price - f.fee, 4)} / ${mon(f.fee, 4)}` : "—"}
                      </td>
                      <td className="py-2.5 pr-3 text-right font-bold tabular-nums text-accent">{f.ms !== undefined ? `${f.ms} ms` : "—"}</td>
                      <td className="py-2.5 pr-3 text-right tabular-nums text-muted">{f.block !== undefined ? `#${f.block}` : "—"}</td>
                      <td className="py-2.5">
                        <a href={txUrl(f.hash)} target="_blank" rel="noreferrer" className="font-mono text-xs text-accent hover:underline">
                          {f.hash.slice(0, 10)}…
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ═══ Alt bilgi ═══ */}
        {contract && (
          <footer className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted">
            <div className="flex flex-wrap items-center gap-4">
              <span>
                Kontrat{" "}
                <a href={addrUrl(contract)} target="_blank" rel="noreferrer" className="font-mono text-cream hover:text-accent">
                  {short(contract)}
                </a>
              </span>
              <button
                onClick={() => {
                  localStorage.removeItem(LS.contract);
                  setContract(null);
                }}
                className="underline hover:text-cream"
              >
                değiştir
              </button>
              <span>Sahip {short(owner ?? undefined)}</span>
              <span title={RPC_URL}>
                RPC {CUSTOM_RPC ? "özel" : "public (yoğun olabilir)"} · makbuz sorgusu {POLL_MS} ms
              </span>
            </div>
            {isOwner && (
              <button
                onClick={withdraw}
                disabled={busy === "withdraw" || treasury === 0n}
                className="rounded-xl border border-accent/60 px-4 py-2 font-semibold text-accent hover:bg-accent/10 disabled:opacity-40"
              >
                {busy === "withdraw" ? "Çekiliyor…" : `Kasayı çek (${mon(treasury, 4)} MON)`}
              </button>
            )}
          </footer>
        )}
      </main>

      {/* ═══ Bildirimler ═══ */}
      <div className="fixed right-4 top-24 z-50 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-2xl border px-4 py-3 shadow-2xl backdrop-blur-xl ${
              t.kind === "ok" ? "border-accent/50 bg-[#2a1f15]/95" : t.kind === "err" ? "border-red-400/40 bg-[#2a1615]/95" : "border-line bg-card/95"
            }`}
          >
            <div className={`text-sm font-bold ${t.kind === "ok" ? "text-accent" : t.kind === "err" ? "text-red-300" : "text-cream"}`}>{t.title}</div>
            {t.body && <div className="mt-0.5 break-all text-xs text-muted">{t.body}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ════════════════════════════ Alt bileşenler ════════════════════════════ */

function storedBotsExist(mounted: boolean) {
  if (!mounted) return false;
  try {
    return JSON.parse(localStorage.getItem(LS.bots) || "[]").length > 0;
  } catch {
    return false;
  }
}

function LotCard({
  lot,
  chainNow,
  ready,
  pending,
  onBuy,
  canClose,
  onClose,
}: {
  lot: Lot;
  chainNow: number;
  ready: boolean;
  pending: boolean;
  onBuy: () => void;
  canClose: boolean;
  onClose: () => void;
}) {
  const m = MODE[lot.mode] ?? MODE[0];
  const soldOut = lot.remainingQty === 0n;
  const live = lot.active && !soldOut;
  const dec = priceDecimals(lot);
  const price = ready ? priceFloatAt(lot, chainNow) : Number(formatEther(lot.startPrice));
  const elapsed = ready ? Math.min(Math.max(chainNow - Number(lot.startTime), 0), Number(lot.duration)) : 0;
  const pct = (elapsed / Number(lot.duration)) * 100;
  const left = Math.max(0, Number(lot.duration) - elapsed);
  const sold = Number(lot.initialQty - lot.remainingQty);
  const atFloor = left <= 0;

  return (
    <div className={`relative flex flex-col overflow-hidden rounded-2xl bg-card p-5 ${live ? "" : "opacity-55"}`}>
      <div className="flex items-start justify-between gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${m.badge}`}>{m.label}</span>
        <span className="font-mono text-xs text-muted">#{lot.id.toString()}</span>
      </div>
      <h3 className="mt-3 line-clamp-2 min-h-[3rem] text-lg font-bold leading-snug">{lot.title}</h3>

      <div className="mt-2">
        <div className="text-xs text-muted">{live ? (atFloor ? "Taban fiyatta" : "Şu anki fiyat") : "Son fiyat"}</div>
        <div className="font-display text-4xl font-extrabold tabular-nums tracking-tight">
          {monNum(price, dec)}
          <span className="ml-1.5 text-base font-bold text-muted">MON</span>
        </div>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line/60">
          <div className={`h-full ${m.bar} transition-[width] duration-200`} style={{ width: `${100 - pct}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-xs text-muted">
          <span>{mon(lot.startPrice, 2)} ile başladı</span>
          <span>taban {mon(lot.floorPrice, 2)}</span>
        </div>
        <div className="mt-1 text-xs text-muted">
          {live ? (atFloor ? "Süre doldu, tabandan satılıyor" : `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")} sonra tabana iner`) : ""}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between text-sm">
        <span className="font-semibold">
          Kalan <span className="tabular-nums">{lot.remainingQty.toString()}/{lot.initialQty.toString()}</span>
        </span>
        <span className="text-xs text-muted">{sold > 0 ? `${sold} satıldı` : "henüz satış yok"}</span>
      </div>

      <button
        onClick={onBuy}
        disabled={!live || pending}
        className={`mt-4 rounded-xl px-3 py-3.5 text-base font-extrabold transition active:scale-[0.98] disabled:cursor-not-allowed ${
          live ? "bg-accent text-bg hover:brightness-110" : "bg-line/60 text-muted"
        } ${pending ? "animate-pulse" : ""}`}
      >
        {soldOut ? "Tükendi" : !lot.active ? "Kapandı" : pending ? "Onaylanıyor…" : `Şimdi kap · ${monNum(price, dec)} MON`}
      </button>
      <div className="mt-2 flex items-center justify-between text-xs text-muted">
        <span>
          Satıcı{" "}
          <a href={addrUrl(lot.seller)} target="_blank" rel="noreferrer" className="font-mono hover:text-cream">
            {short(lot.seller)}
          </a>
        </span>
        {canClose && live && (
          <button onClick={onClose} className="underline hover:text-cream">
            ilanı kapat
          </button>
        )}
      </div>
    </div>
  );
}

function HeadStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className="text-base font-bold tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-muted">{sub}</div>}
    </div>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full border border-line px-3 py-1">{children}</span>;
}

function PresetButton({
  tone,
  title,
  line,
  hint,
  busy,
  disabled,
  onClick,
}: {
  tone: "leaf" | "accent";
  title: string;
  line: string;
  hint: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`rounded-xl border bg-bg/50 p-4 text-left transition disabled:opacity-50 ${
        tone === "leaf" ? "border-leaf/30 hover:border-leaf" : "border-accent/30 hover:border-accent"
      }`}
    >
      <div className={`font-bold ${tone === "leaf" ? "text-leaf" : "text-accent"}`}>{busy ? "Açılıyor…" : `${title} aç`}</div>
      <div className="mt-1 font-mono text-xs">{line}</div>
      <div className="mt-1 text-xs text-muted">{hint}</div>
    </button>
  );
}

function Field({ label, v, on }: { label: string; v: string; on: (v: string) => void }) {
  return (
    <label className="flex flex-col text-[11px] text-muted">
      {label}
      <input value={v} onChange={(e) => on(e.target.value)} className="rounded-lg border border-line bg-bg px-2 py-1.5 font-mono text-sm text-cream outline-none focus:border-accent" />
    </label>
  );
}

function Mini({ label, value, cls }: { label: string; value: string; cls: string }) {
  return (
    <div className="rounded-lg bg-card py-2">
      <div className={`text-lg font-extrabold ${cls}`}>{value}</div>
      <div className="text-[11px] text-muted">{label}</div>
    </div>
  );
}

function RushChip({ s }: { s: RushRow["status"] }) {
  const map: Record<RushRow["status"], string> = {
    hazır: "bg-line text-cream",
    gönderildi: "bg-accent/20 text-accent",
    kapıldı: "bg-leaf/20 text-leaf",
    reddedildi: "bg-red-500/20 text-red-300",
    hata: "bg-red-600/30 text-red-200",
  };
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${map[s]}`}>{s === "kapıldı" ? "kaptı" : s}</span>;
}

function ViaChip({ via }: { via: Via }) {
  const label: Record<Via, string> = { metamask: "MetaMask", hızlı: "hızlı", bot: "hücum", zincir: "zincir" };
  return <span className="ml-1 rounded bg-line/70 px-1.5 py-0.5 font-sans text-[10px] text-muted">{label[via]}</span>;
}
