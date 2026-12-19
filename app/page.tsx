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
  encodeFunctionData,
  formatEther,
  http,
  isAddress,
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
    duration: 180,
    titles: ["Sıcak Simit • Merkez Fırın", "Ekşi Mayalı Ekmek • Talas Fırını", "Pastırmalı Börek • Kocasinan", "Kayseri Yağlaması • Melikgazi"],
  },
  closing: {
    mode: 1,
    start: 0.5,
    floor: 0.2,
    qty: 5,
    duration: 90,
    titles: ["Kayseri Mantısı (porsiyon) • Lokanta", "Günün Çorbası + Pide • Esnaf", "Künefe Kutusu • Tatlıcı", "Sandviç Paketi • Kampüs Kafe"],
  },
} as const;
const SCALES = [1, 0.1, 0.01];

const MODE = [
  {
    label: "Taze Fazla",
    icon: "🥖",
    badge: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/40",
    bar: "bg-emerald-400",
    btn: "bg-emerald-500 hover:bg-emerald-400 text-emerald-950",
    glow: "hover:border-emerald-500/50",
  },
  {
    label: "Akşam Fırsatı",
    icon: "🌆",
    badge: "bg-amber-500/15 text-amber-300 ring-amber-500/40",
    bar: "bg-amber-400",
    btn: "bg-amber-400 hover:bg-amber-300 text-amber-950",
    glow: "hover:border-amber-500/50",
  },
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

async function sendLocal(
  account: PrivateKeyAccount,
  req: { to: Address; data?: Hex; value?: bigint; gas: bigint },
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
  const hash = await publicClient.sendRawTransaction({ serializedTransaction });
  return { hash, t0 };
}

async function sendTx(actor: Actor, wallet: WalletClient | null, req: { to: Address; data?: Hex; value?: bigint; gas?: bigint }) {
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

  const [form, setForm] = useState({ title: "Simit Tablası • Fırın", mode: 0, start: "0.1", floor: "0.05", duration: "120", qty: "10" });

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
    publicClient
      .readContract({ address: contract, abi: DROPT_ABI, functionName: "owner" })
      .then(setOwner)
      .catch(() => toast("err", "Kontrat okunamadı", "Adres Monad Testnet'te DroptDutch mi?"));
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
  const deploy = async () => {
    if (!account || !walletRef.current) return toast("err", "Önce MetaMask'ı bağla");
    if (wrongChain) return toast("err", "Yanlış ağ", "Monad Testnet'e geç.");
    setBusy("deploy");
    try {
      const hash = await walletRef.current.deployContract({ abi: DROPT_ABI, bytecode: DROPT_BYTECODE, account, chain: CHAIN });
      const { receipt, ms } = await confirm(hash, performance.now(), account);
      if (!receipt.contractAddress) throw new Error("Kontrat adresi alınamadı");
      localStorage.setItem(LS.contract, receipt.contractAddress);
      setContract(receipt.contractAddress);
      toast("ok", `Kontrat yayında • ${ms}ms`, receipt.contractAddress);
    } catch (e) {
      toast("err", "Deploy başarısız", humanError(e));
    } finally {
      setBusy(null);
    }
  };

  const useAddress = () => {
    const a = addrInput.trim();
    if (!isAddress(a)) return toast("err", "Geçersiz adres");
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
      toast("err", "İlan açılamadı", humanError(e));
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
          return { to: contract, data, value, gas };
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
      toast("err", "Alım başarısız", humanError(e));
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
      toast("err", "Yükleme başarısız", humanError(e));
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
      if (total > 0n && burnerBal < total + 50_000n * fees.maxFeePerGas * BigInt(toFund.length)) {
        throw new Error(`Hızlı cüzdanda ~${mon(total, 3)} MON gerekli, ${mon(burnerBal, 3)} var. 'Yükle' ile artır ya da ölçeği küçült.`);
      }
      for (let i = 0; i < toFund.length; i++) {
        setRush((r) => ({ ...r, msg: `Alıcı ${i + 1}/${toFund.length} fonlanıyor (Monad reserve kuralı: her transfer arası 3 blok)…` }));
        const s = await sendGuarded({ kind: "local", account: b }, null, async () => ({ to: toFund[i].x.address, value: toFund[i].amt, gas: 21_000n }), {
          guard: true,
        });
        await s.done;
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

  return (
    <div className="min-h-screen bg-[#07070b] text-zinc-100">
      {/* Arka plan parıltısı */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(131,110,249,0.18),transparent_55%)]" />

      {/* ═══ Header ═══ */}
      <header className="sticky top-0 z-30 border-b border-white/5 bg-[#07070b]/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3">
          <div className="mr-auto flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-emerald-400 to-violet-500 text-xl shadow-lg shadow-violet-500/20">
              🥐
            </div>
            <div>
              <div className="text-lg font-black tracking-tight">
                Drop<span className="text-violet-400">t</span>
              </div>
              <div className="text-[11px] text-zinc-400">Düşen fiyatlı anlık gıda borsası • Monad Testnet</div>
            </div>
          </div>

          <Stat label="Uygulama Geliri (%5)" value={`${mon(treasury, 4)} MON`} accent="text-violet-300" />
          <Stat label="Toplam Ciro" value={`${mon(gross, 3)} MON`} />
          <Stat
            label="Ort. Onay Süresi"
            value={avgMs !== null ? `${avgMs} ms` : "— ms"}
            sub={lastMs !== null ? `son: ${lastMs} ms • ${measured.length} tx` : "henüz ölçüm yok"}
            accent="text-emerald-300"
          />

          {account ? (
            <div className="flex items-center gap-2">
              {wrongChain && (
                <button onClick={switchChain} className="rounded-lg bg-red-500/90 px-3 py-2 text-xs font-bold text-white hover:bg-red-400">
                  Monad Testnet&apos;e geç
                </button>
              )}
              <a
                href={addrUrl(account)}
                target="_blank"
                rel="noreferrer"
                className="rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-right hover:bg-white/10"
              >
                <div className="font-mono text-xs text-zinc-300">🦊 {short(account)}</div>
                <div className="text-sm font-bold tabular-nums">{mmBal !== null ? `${mon(mmBal, 3)} MON` : "…"}</div>
              </a>
            </div>
          ) : (
            <button
              onClick={connect}
              className="rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-violet-500/30 hover:bg-violet-400"
            >
              🦊 Cüzdan Bağla
            </button>
          )}
        </div>
      </header>

      <main className="relative mx-auto max-w-7xl space-y-6 px-4 py-6">
        {/* ═══ 5 saniyede anlaşılır özet ═══ */}
        <section className="grid gap-3 md:grid-cols-3">
          <Pitch icon="⏬" title="Fiyat saniye saniye düşer" text="İşletme fazla ürünü açar; ilk 'Şimdi Kap' diyen o anki fiyattan alır." />
          <Pitch icon="⚡" title="Monad: ~ms onay, paralel yürütme" text="Her ilan ayrı storage slotu → farklı ilanlara gelen alımlar çakışmaz. Aynı ilanda stok biterse gerisi reddedilir." />
          <Pitch icon="💸" title="%95 işletmeye, %5 platforma — anında" text="Bedava token yok. Ödeme MON ile, aynı işlemde bölünür; fazla ödeme otomatik iade." />
        </section>

        {/* ═══ Kurulum: kontrat yoksa ═══ */}
        {mounted && !contract && (
          <section className="rounded-2xl border border-violet-500/30 bg-violet-500/5 p-5">
            <h2 className="text-lg font-bold">🚀 Kontrat Kurulumu</h2>
            <p className="mt-1 text-sm text-zinc-400">
              DroptDutch kontratını tek tıkla Monad Testnet&apos;e yayınla ya da Remix&apos;te deploy ettiğin adresi yapıştır.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {!account ? (
                <button onClick={connect} className="rounded-xl bg-violet-500 px-4 py-2.5 font-bold hover:bg-violet-400">
                  1) Cüzdan Bağla
                </button>
              ) : (
                <button
                  onClick={deploy}
                  disabled={busy === "deploy"}
                  className="rounded-xl bg-violet-500 px-4 py-2.5 font-bold hover:bg-violet-400 disabled:opacity-50"
                >
                  {busy === "deploy" ? "Yayınlanıyor…" : "Kontratı Deploy Et (MetaMask)"}
                </button>
              )}
              <span className="text-zinc-500">veya</span>
              <input
                value={addrInput}
                onChange={(e) => setAddrInput(e.target.value)}
                placeholder="0x… kontrat adresi"
                className="w-96 max-w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2.5 font-mono text-sm outline-none focus:border-violet-400"
              />
              <button onClick={useAddress} className="rounded-xl border border-white/15 px-4 py-2.5 font-semibold hover:bg-white/5">
                Kullan
              </button>
            </div>
          </section>
        )}

        {/* ═══ Kontrol paneli ═══ */}
        <section className="grid gap-4 lg:grid-cols-5">
          {/* İşletme: hızlı demo kurulumu */}
          <div className="self-start rounded-2xl border border-white/10 bg-zinc-900/60 p-5 lg:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold">🏪 İşletme • Hızlı Demo Kurulumu</h2>
              <label className="flex items-center gap-2 text-xs text-zinc-400">
                Fiyat ölçeği
                <select
                  value={scale}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setScale(v);
                    localStorage.setItem(LS.scale, String(v));
                  }}
                  className="rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-zinc-200"
                >
                  {SCALES.map((s) => (
                    <option key={s} value={s}>
                      {s}× {s === 1 ? "(sunum)" : s === 0.1 ? "(önerilen testnet)" : "(çok düşük bakiye)"}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <button
                onClick={() => createLots([presetInput("fresh")], "fresh")}
                disabled={!!busy}
                className="group rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-left transition hover:border-emerald-400 hover:bg-emerald-500/15 disabled:opacity-50"
              >
                <div className="text-sm font-bold text-emerald-300">🥖 Taze Fazla Aç</div>
                <div className="mt-1 font-mono text-xs text-zinc-300">
                  {monNum(PRESETS.fresh.start * scale, 3)} → {monNum(PRESETS.fresh.floor * scale, 3)} MON • {PRESETS.fresh.qty} Adet •{" "}
                  {PRESETS.fresh.duration} sn
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">Gün içi fazla stok: 100 yapıldı, 80 satıldı, 20 kaldı.</div>
                {busy === "fresh" && <div className="mt-1 text-xs text-emerald-300">Açılıyor…</div>}
              </button>
              <button
                onClick={() => createLots([presetInput("closing")], "closing")}
                disabled={!!busy}
                className="group rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-left transition hover:border-amber-400 hover:bg-amber-500/15 disabled:opacity-50"
              >
                <div className="text-sm font-bold text-amber-300">🌆 Akşam 18:00 Fırsatı Aç</div>
                <div className="mt-1 font-mono text-xs text-zinc-300">
                  {monNum(PRESETS.closing.start * scale, 3)} → {monNum(PRESETS.closing.floor * scale, 3)} MON • {PRESETS.closing.qty} Adet •{" "}
                  {PRESETS.closing.duration} sn
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">Kapanış indirimi: kalan ürünler hızla, çok ucuza.</div>
                {busy === "closing" && <div className="mt-1 text-xs text-amber-300">Açılıyor…</div>}
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                onClick={() => createLots([presetInput("fresh", 0), presetInput("fresh", 1), presetInput("closing", 0), presetInput("closing", 1)], "market")}
                disabled={!!busy}
                className="rounded-lg border border-white/15 px-3 py-2 text-xs font-semibold hover:bg-white/5 disabled:opacity-50"
              >
                {busy === "market" ? "Pazar kuruluyor…" : "🏙️ Pazarı Doldur (4 işletme, tek seferde)"}
              </button>
              <span className="text-[11px] text-zinc-500">
                {fastMode ? "Hızlı Mod açık: popup yok, 4 ilan aynı anda zincire gider." : "MetaMask modunda her ilan için onay istenir."}
              </span>
            </div>

            <details className="mt-4 rounded-xl border border-white/5 bg-black/20 p-3">
              <summary className="cursor-pointer text-sm font-semibold text-zinc-300">✍️ Manuel ilan formu</summary>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6">
                <input
                  className="col-span-2 rounded-lg border border-white/10 bg-black/40 px-2 py-2 text-sm sm:col-span-2"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="Ürün adı"
                />
                <select
                  className="rounded-lg border border-white/10 bg-black/40 px-2 py-2 text-sm"
                  value={form.mode}
                  onChange={(e) => setForm({ ...form, mode: Number(e.target.value) })}
                >
                  <option value={0}>Taze Fazla</option>
                  <option value={1}>Akşam Fırsatı</option>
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
                className="mt-3 rounded-lg bg-white/10 px-3 py-2 text-sm font-semibold hover:bg-white/15 disabled:opacity-50"
              >
                {busy === "manual" ? "Açılıyor…" : "İlanı Aç"}
              </button>
            </details>
          </div>

          {/* Monad hız modu + hücum */}
          <div className="space-y-4 lg:col-span-2">
            <div className="rounded-2xl border border-violet-500/25 bg-violet-500/[0.06] p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold">⚡ Hızlı Mod</h2>
                  <p className="text-[11px] text-zinc-400">Popup&apos;sız oturum cüzdanı: tık → imza → ağ. Gerçek Monad hızı.</p>
                </div>
                <button
                  onClick={toggleFast}
                  className={`relative h-7 w-12 rounded-full transition ${fastMode ? "bg-violet-500" : "bg-zinc-700"}`}
                  aria-label="Hızlı modu aç/kapat"
                >
                  <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${fastMode ? "left-6" : "left-1"}`} />
                </button>
              </div>
              {burner && (
                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between rounded-lg bg-black/30 px-3 py-2">
                    <a href={addrUrl(burner.address)} target="_blank" rel="noreferrer" className="font-mono text-zinc-300 hover:text-white">
                      {short(burner.address)}
                    </a>
                    <span className="font-bold tabular-nums">{burnerBal !== null ? `${mon(burnerBal, 4)} MON` : "…"}</span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={topUp}
                      onChange={(e) => setTopUp(e.target.value)}
                      className="w-20 rounded-lg border border-white/10 bg-black/40 px-2 py-1.5 text-right font-mono"
                    />
                    <button
                      onClick={fundBurner}
                      disabled={!!busy}
                      className="flex-1 rounded-lg bg-violet-500/80 px-2 py-1.5 font-semibold hover:bg-violet-500 disabled:opacity-50"
                    >
                      {busy === "fund" ? "Yükleniyor…" : "MON Yükle (MetaMask)"}
                    </button>
                    <button
                      onClick={sweepBurner}
                      disabled={!!busy}
                      className="rounded-lg border border-white/15 px-2 py-1.5 hover:bg-white/5 disabled:opacity-50"
                      title="Kalan bakiyeyi MetaMask'a geri gönder"
                    >
                      ↩︎ Geri
                    </button>
                  </div>
                  <p className="text-[10px] leading-snug text-zinc-500">
                    Anahtar sadece bu tarayıcının localStorage&apos;ında. Yalnızca testnet demo bakiyesi koy.
                  </p>
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-rose-500/25 bg-rose-500/[0.05] p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold">🔥 Akşam 18:00 Hücumu</h2>
                <label className="flex items-center gap-1 text-xs text-zinc-400">
                  Alıcı
                  <select
                    value={botCount}
                    onChange={(e) => setBotCount(Number(e.target.value))}
                    className="rounded-lg border border-white/10 bg-black/40 px-2 py-1 text-zinc-200"
                  >
                    {[4, 6, 8, 12].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="mt-1 text-[11px] text-zinc-400">
                {botCount} farklı cüzdan aynı milisaniyede &quot;Şimdi Kap&quot;a basar. Hızlı cüzdan alıcıları fonlar.
                {botBal !== null && <> Alıcı bakiyeleri: {mon(botBal, 3)} MON.</>}
              </p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  onClick={() => runRush("spread")}
                  disabled={rush.phase === "hazırlık" || rush.phase === "ateş"}
                  className="rounded-xl bg-rose-500 px-3 py-2.5 text-sm font-bold hover:bg-rose-400 disabled:opacity-50"
                >
                  ⚡ Paralel Hücum
                  <div className="text-[10px] font-normal opacity-90">farklı ilanlara aynı anda</div>
                </button>
                <button
                  onClick={() => runRush("single")}
                  disabled={rush.phase === "hazırlık" || rush.phase === "ateş"}
                  className="rounded-xl border border-rose-400/50 px-3 py-2.5 text-sm font-bold text-rose-200 hover:bg-rose-500/10 disabled:opacity-50"
                >
                  🎯 Tek İlana Hücum
                  <div className="text-[10px] font-normal opacity-90">oversell testi (en az stoklu)</div>
                </button>
              </div>
              {storedBotsExist(mounted) && (
                <button onClick={sweepBots} disabled={!!busy} className="mt-2 text-[11px] text-zinc-500 underline hover:text-zinc-300">
                  {busy === "sweepBots" ? "toplanıyor…" : "alıcı cüzdanlarındaki MON'u geri topla"}
                </button>
              )}

              {rush.phase !== "idle" && (
                <div className="mt-3 rounded-xl bg-black/30 p-3 text-xs">
                  {rush.msg && <div className="mb-2 animate-pulse text-rose-200">{rush.msg}</div>}
                  {rush.phase === "bitti" && rush.rows.length > 0 && (
                    <div className="mb-2 grid grid-cols-3 gap-2 text-center">
                      <Mini label="Kapıldı" value={String(rushOk)} cls="text-emerald-300" />
                      <Mini label="Reddedildi" value={String(rushRej)} cls="text-rose-300" />
                      <Mini
                        label="Ort. onay"
                        value={rushMs.length ? `${Math.round(rushMs.reduce((a, b) => a + b, 0) / rushMs.length)}ms` : "—"}
                        cls="text-violet-300"
                      />
                    </div>
                  )}
                  {rushBlocks.length > 0 && (
                    <div className="mb-2 space-y-1">
                      {rushBlocks.map(([bn, e]) => (
                        <div key={bn} className="rounded-md bg-violet-500/10 px-2 py-1 text-violet-200">
                          Blok #{bn}: <b>{e.n} alım</b> • {e.lots.size} farklı ilan • {e.ok} ✓ {e.rej > 0 && <>• {e.rej} ✗</>}
                        </div>
                      ))}
                      {rush.spreadMs !== undefined && (
                        <div className="text-[10px] text-zinc-500">Gönderim penceresi: {rush.spreadMs}ms</div>
                      )}
                    </div>
                  )}
                  <div className="max-h-48 space-y-1 overflow-auto">
                    {rush.rows.map((r, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span className="font-mono text-zinc-400">
                          {i + 1}. {short(r.bot)} → #{r.lotId.toString()}
                        </span>
                        <span className="flex items-center gap-2">
                          {r.ms !== undefined && <span className="tabular-nums text-zinc-300">{r.ms}ms</span>}
                          <RushChip s={r.status} />
                          {r.hash && (
                            <a href={txUrl(r.hash)} target="_blank" rel="noreferrer" className="text-violet-300 hover:underline">
                              tx↗
                            </a>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                  {rush.rows.some((r) => r.note && r.status !== "kapıldı") && (
                    <div className="mt-2 text-[10px] text-zinc-500">✗ = aynı ilana gelen fazla talep; stok bitince kontrat SoldOut ile reddetti (çift satış yok).</div>
                  )}
                </div>
              )}
              <p className="mt-2 text-[10px] leading-snug text-zinc-500">
                Monad reserve balance kuralı: 10 MON altı bir cüzdan 3 blokta yalnızca 1 değer transferi yapabilir — bu yüzden her alıcı ayrı cüzdan.
              </p>
            </div>
          </div>
        </section>

        {/* ═══ Canlı ilanlar ═══ */}
        <section>
          <div className="mb-3 flex items-end justify-between">
            <h2 className="text-xl font-black">
              Canlı Düşen Fiyatlar <span className="ml-2 align-middle text-xs font-normal text-zinc-500">{activeLots.length} aktif ilan</span>
            </h2>
            <span className="text-xs text-zinc-500">
              Alıcı: {buyerAddr ? `${fastMode ? "⚡ Hızlı" : "🦊 MetaMask"} ${short(buyerAddr)}` : "bağlı değil"}
            </span>
          </div>
          {sortedLots.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/10 p-10 text-center text-zinc-500">
              {contract ? "Henüz ilan yok — yukarıdan bir senaryo aç." : "Kontrat kurulunca ilanlar burada canlı akacak."}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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

        {/* ═══ Canlı işlem akışı ═══ */}
        <section className="rounded-2xl border border-white/10 bg-zinc-900/60 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-base font-bold">📡 Canlı İşlem Akışı</h2>
            <span className="text-[11px] text-zinc-500">Onay süresi = tx ağa ulaştığı an → bloğa girip makbuzun okunduğu an</span>
          </div>
          {feed.length === 0 ? (
            <div className="py-6 text-center text-sm text-zinc-500">Henüz alım yok.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-zinc-500">
                  <tr className="border-b border-white/5">
                    <th className="py-2 pr-3 font-medium">Durum</th>
                    <th className="py-2 pr-3 font-medium">İlan</th>
                    <th className="py-2 pr-3 font-medium">Alıcı</th>
                    <th className="py-2 pr-3 text-right font-medium">Fiyat</th>
                    <th className="py-2 pr-3 text-right font-medium">İşletme %95 / Platform %5</th>
                    <th className="py-2 pr-3 text-right font-medium">Onay</th>
                    <th className="py-2 pr-3 text-right font-medium">Blok</th>
                    <th className="py-2 pr-3 font-medium">Kaynak</th>
                    <th className="py-2 font-medium">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {feed.slice(0, 40).map((f) => (
                    <tr key={f.hash} className="border-b border-white/5 last:border-0">
                      <td className="py-2 pr-3">
                        {f.status === "pending" ? (
                          <span className="text-amber-300">⏳ bekliyor</span>
                        ) : f.status === "success" ? (
                          <span className="text-emerald-300">✓ kapıldı</span>
                        ) : (
                          <span className="text-rose-300">✗ reddedildi</span>
                        )}
                      </td>
                      <td className="max-w-[220px] truncate py-2 pr-3 text-zinc-300">{lotTitle(f.lotId)}</td>
                      <td className="py-2 pr-3 font-mono text-zinc-400">{short(f.buyer)}</td>
                      <td className="py-2 pr-3 text-right font-semibold tabular-nums">{f.price !== undefined ? `${mon(f.price, 5)}` : "—"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-zinc-400">
                        {f.price !== undefined && f.fee !== undefined ? (
                          <>
                            <span className="text-emerald-300">{mon(f.price - f.fee, 5)}</span> / <span className="text-violet-300">{mon(f.fee, 5)}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right font-bold tabular-nums text-emerald-300">{f.ms !== undefined ? `${f.ms} ms` : "—"}</td>
                      <td className="py-2 pr-3 text-right tabular-nums text-zinc-400">{f.block !== undefined ? `#${f.block}` : "—"}</td>
                      <td className="py-2 pr-3">
                        <ViaChip via={f.via} />
                      </td>
                      <td className="py-2">
                        <a href={txUrl(f.hash)} target="_blank" rel="noreferrer" className="font-mono text-violet-300 hover:underline">
                          {f.hash.slice(0, 10)}…↗
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ═══ Footer ═══ */}
        {contract && (
          <footer className="flex flex-wrap items-center justify-between gap-3 pb-10 text-xs text-zinc-500">
            <div className="flex flex-wrap items-center gap-3">
              <span>
                Kontrat:{" "}
                <a href={addrUrl(contract)} target="_blank" rel="noreferrer" className="font-mono text-zinc-300 hover:underline">
                  {contract}
                </a>
              </span>
              <button
                onClick={() => {
                  localStorage.removeItem(LS.contract);
                  setContract(null);
                }}
                className="underline hover:text-zinc-300"
              >
                değiştir
              </button>
              <span>Sahip: {short(owner ?? undefined)}</span>
              <span title={RPC_URL}>
                RPC: {CUSTOM_RPC ? "özel" : "public (rate-limit'li)"} • makbuz sorgusu {POLL_MS}ms
              </span>
            </div>
            {isOwner && (
              <button
                onClick={withdraw}
                disabled={busy === "withdraw" || treasury === 0n}
                className="rounded-lg border border-violet-400/40 px-3 py-1.5 font-semibold text-violet-200 hover:bg-violet-500/10 disabled:opacity-40"
              >
                {busy === "withdraw" ? "Çekiliyor…" : `🏦 Kasayı Çek (${mon(treasury, 4)} MON)`}
              </button>
            )}
          </footer>
        )}
      </main>

      {/* ═══ Toast'lar ═══ */}
      <div className="fixed right-4 top-20 z-50 flex w-[380px] max-w-[calc(100vw-2rem)] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-xl border px-4 py-3 shadow-2xl backdrop-blur-xl ${
              t.kind === "ok"
                ? "border-emerald-400/40 bg-emerald-950/90"
                : t.kind === "err"
                  ? "border-rose-400/40 bg-rose-950/90"
                  : "border-violet-400/40 bg-violet-950/90"
            }`}
          >
            <div className="text-sm font-bold">
              {t.kind === "ok" ? "✅ " : t.kind === "err" ? "⛔ " : "⏱ "}
              {t.title}
            </div>
            {t.body && <div className="mt-0.5 break-all text-xs text-zinc-300">{t.body}</div>}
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
    <div
      className={`relative flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900/70 p-4 transition ${m.glow} ${
        live ? "" : "opacity-60"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ${m.badge}`}>
          {m.icon} {m.label}
        </span>
        <span className="font-mono text-[11px] text-zinc-500">#{lot.id.toString()}</span>
      </div>
      <h3 className="mt-2 line-clamp-2 min-h-[2.5rem] text-sm font-semibold leading-tight">{lot.title}</h3>

      <div className="mt-3">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500">{live ? (atFloor ? "Taban fiyatta" : "Şu anki fiyat") : "Son durum"}</div>
        <div className={`font-mono text-3xl font-black tabular-nums ${live ? "text-white" : "text-zinc-400"}`}>
          {monNum(price, dec)}
          <span className="ml-1 text-sm font-bold text-zinc-400">MON</span>
        </div>
        <div className="mt-1 flex justify-between font-mono text-[11px] text-zinc-500">
          <span>Başl. {mon(lot.startPrice, 3)}</span>
          <span>Taban (Floor) {mon(lot.floorPrice, 3)}</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/5">
          <div className={`h-full ${m.bar} transition-[width] duration-200`} style={{ width: `${100 - pct}%` }} />
        </div>
        <div className="mt-1 text-[11px] text-zinc-500">
          {live ? (atFloor ? "Süre doldu • taban fiyattan satışta" : `⏱ ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")} sonra tabana iner`) : ""}
        </div>
      </div>

      <div className="mt-3 flex items-center justify-between text-xs">
        <span className="font-semibold">
          Kalan: <span className="tabular-nums">{lot.remainingQty.toString()}/{lot.initialQty.toString()}</span>
        </span>
        <span className="text-zinc-500">{sold > 0 ? `${sold} satıldı • ciro ${mon(lot.grossSales, 3)}` : "henüz satış yok"}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-white/5">
        <div className="h-full bg-white/40" style={{ width: `${(Number(lot.remainingQty) / Number(lot.initialQty)) * 100}%` }} />
      </div>

      <button
        onClick={onBuy}
        disabled={!live || pending}
        className={`mt-4 rounded-xl px-3 py-3 text-base font-black transition active:scale-[0.98] disabled:cursor-not-allowed ${
          live ? m.btn : "bg-zinc-800 text-zinc-500"
        } ${pending ? "animate-pulse" : ""}`}
      >
        {soldOut ? "TÜKENDİ" : !lot.active ? "KAPANDI" : pending ? "Onaylanıyor…" : `Şimdi Kap • ${monNum(price, dec)} MON`}
      </button>
      <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-500">
        <span>
          Satıcı{" "}
          <a href={addrUrl(lot.seller)} target="_blank" rel="noreferrer" className="font-mono hover:text-zinc-300">
            {short(lot.seller)}
          </a>
        </span>
        {canClose && live && (
          <button onClick={onClose} className="underline hover:text-zinc-300">
            ilanı kapat
          </button>
        )}
      </div>

      {soldOut && (
        <div className="pointer-events-none absolute right-[-38px] top-5 rotate-45 bg-rose-600 px-10 py-0.5 text-[10px] font-black tracking-widest text-white">
          TÜKENDİ
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-1.5">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`text-sm font-bold tabular-nums ${accent ?? ""}`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500">{sub}</div>}
    </div>
  );
}

function Pitch({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-white/10 bg-zinc-900/50 p-4">
      <div className="text-2xl">{icon}</div>
      <div>
        <div className="text-sm font-bold">{title}</div>
        <div className="mt-0.5 text-xs leading-snug text-zinc-400">{text}</div>
      </div>
    </div>
  );
}

function Field({ label, v, on }: { label: string; v: string; on: (v: string) => void }) {
  return (
    <label className="flex flex-col text-[10px] text-zinc-500">
      {label}
      <input value={v} onChange={(e) => on(e.target.value)} className="rounded-lg border border-white/10 bg-black/40 px-2 py-1.5 font-mono text-sm text-zinc-100" />
    </label>
  );
}

function Mini({ label, value, cls }: { label: string; value: string; cls: string }) {
  return (
    <div className="rounded-lg bg-white/5 py-1.5">
      <div className={`text-base font-black ${cls}`}>{value}</div>
      <div className="text-[10px] text-zinc-500">{label}</div>
    </div>
  );
}

function RushChip({ s }: { s: RushRow["status"] }) {
  const map: Record<RushRow["status"], string> = {
    hazır: "bg-zinc-700 text-zinc-200",
    gönderildi: "bg-amber-500/20 text-amber-200",
    kapıldı: "bg-emerald-500/20 text-emerald-200",
    reddedildi: "bg-rose-500/20 text-rose-200",
    hata: "bg-red-600/30 text-red-200",
  };
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${map[s]}`}>{s}</span>;
}

function ViaChip({ via }: { via: Via }) {
  const map: Record<Via, string> = {
    metamask: "bg-orange-500/15 text-orange-200",
    hızlı: "bg-violet-500/20 text-violet-200",
    bot: "bg-rose-500/15 text-rose-200",
    zincir: "bg-zinc-700/60 text-zinc-300",
  };
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${map[via]}`}>{via}</span>;
}

