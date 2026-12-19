"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BaseError,
  ContractFunctionRevertedError,
  UserRejectedRequestError,
  bytesToHex,
  createPublicClient,
  createWalletClient,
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
const ENV_CONTRACT = process.env.NEXT_PUBLIC_DROPT_SEALED_ADDRESS ?? "";

const POLL_MS = 250; // makbuz sorgu aralığı = onay süresi ölçüm hassasiyeti
const REFRESH_MS = 3000; // ihaleler + bakiyeler + event'ler: tek HTTP batch
const RESERVE_GAP_BLOCKS = 4n; // Monad reserve balance kuralı: aynı cüzdandan değer transferleri arası ≥ k(3) blok
const FIRST_LOOKBACK = 2500n; // ilk açılışta geriye dönük event taraması (~15 dk)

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

const PRESETS = {
  fresh: {
    tone: "leaf" as const,
    min: 0.5,
    commit: 30,
    reveal: 30,
    titles: ["Sıcak Simit Tablası • Merkez Fırın", "Ekşi Mayalı Ekmek • Talas Fırını", "Pastırmalı Börek • Kocasinan", "Kayseri Yağlaması • Melikgazi"],
  },
  closing: {
    tone: "accent" as const,
    min: 0.2,
    commit: 20,
    reveal: 20,
    titles: ["Kayseri Mantısı (5 porsiyon) • Lokanta", "Günün Çorbası + Pide • Esnaf", "Künefe Kutusu • Tatlıcı", "Sandviç Paketi • Kampüs Kafe"],
  },
};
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
  transport: http(RPC_URL, { batch: { batchSize: 100, wait: 8 }, retryCount: 3, retryDelay: 200 }),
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
const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, "0")}`;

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
  if (/nonce/i.test(msg)) return "İşlem sırası (nonce) çakıştı — tekrar dene";
  if (/insufficient funds/i.test(msg)) return "Bakiye yetersiz (teminat + gas)";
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
  const [mine, setMine] = useState<Record<string, Mine>>({});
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
  const [pendingDrops, setPendingDrops] = useState<Record<string, string>>({});
  const [bidInput, setBidInput] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const [botCount, setBotCount] = useState(6);
  const [botBal, setBotBal] = useState<bigint | null>(null);
  const [rush, setRush] = useState<Rush>({ phase: "idle", rows: [] });

  const [form, setForm] = useState({ title: "Simit Tablası • Fırın", min: "0.05", commit: "30", reveal: "30" });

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

  /* ─── Feed ─── */
  const upsertFeed = useCallback((hash: Hash, patch: Partial<FeedItem>, via: Via) => {
    setFeed((prev) => {
      const i = prev.findIndex((x) => x.hash === hash);
      if (i === -1) return [{ hash, kind: "commit", status: "pending", via, at: Date.now(), ...patch } as FeedItem, ...prev].slice(0, 120);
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
    setContract(isAddress(saved) ? saved : isAddress(ENV_CONTRACT) ? (ENV_CONTRACT as Address) : null);
    const pk = localStorage.getItem(LS.burner) as Hex | null;
    if (pk) setBurner(privateKeyToAccount(pk));
    setFastMode(!!pk && localStorage.getItem(LS.fast) === "1");
    const sc = Number(localStorage.getItem(LS.scale));
    if (SCALES.includes(sc)) setScale(sc);
    return () => clearInterval(id);
  }, []);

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
  const logsFromRef = useRef<bigint | null>(null);
  const refresh = useCallback(async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    const c = contractRef.current;
    const acc = accountRef.current;
    const bu = burnerRef.current;
    const me = fastRef.current && bu ? bu.address : acc;
    const bots = storedBots();
    const latestKnown = latestRef.current;
    let from = logsFromRef.current;
    if (latestKnown !== null && from === null) from = latestKnown > FIRST_LOOKBACK ? latestKnown - FIRST_LOOKBACK : 0n;
    if (latestKnown !== null && from !== null && latestKnown - from > FIRST_LOOKBACK) from = latestKnown - FIRST_LOOKBACK;
    const logsP =
      c && latestKnown !== null && from !== null && from <= latestKnown
        ? publicClient.getContractEvents({ address: c, abi: SEALED_ABI, fromBlock: from, toBlock: latestKnown })
        : Promise.resolve([]);
    // Benim teklif durumum: görünen (bitmemiş + son 9) ihaleler için
    const watch = dropsRef.current
      .filter((d) => !d.settled)
      .concat(dropsRef.current.filter((d) => d.settled).slice(-9))
      .map((d) => d.id);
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
    ]);
    readsP.catch(() => {});
    try {
      const [bnR, logsR] = await Promise.allSettled([bnP, logsP]);
      if (logsR.status === "fulfilled" && latestKnown !== null) {
        logsFromRef.current = latestKnown + 1n;
        for (const l of logsR.value) {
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
      if (bnR.status === "fulfilled") latestRef.current = bnR.value;
    } catch {}
    try {
      const [all, tb, mb, bb, botBals, my] = await readsP;
      if (all) setDrops(all.map((d) => ({ ...d })));
      if (tb !== null) setTreasury(tb);
      setMmBal(mb);
      setBurnerBal(bb);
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

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(id);
  }, [refresh, contract, account, burner, fastMode]);

  useEffect(() => {
    setOwner(null);
    setDrops([]);
    setFeed([]);
    logsFromRef.current = null;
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
        toast("err", "Kontrat okunamadı", "Bu adres mühürlü ihale (DroptSealed) kontratı olmayabilir ya da RPC yoğun. 'değiştir' ile yeni kontrat yayınla.");
      }
    })();
  }, [contract, toast]);

  /* ════════════════ Eylemler ════════════════ */

  const chainNowSec = () => (Date.now() + offsetRef.current) / 1000;
  const wrongChain = !!account && walletChainId !== null && walletChainId !== CHAIN.id;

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
      parseEventLogs({ abi: SEALED_ABI, logs: receipt.logs, eventName: "DropCreated" }).map((l) => l.args.dropId),
    );
    const avg = Math.round(results.reduce((a, r) => a + r.ms, 0) / results.length);
    return { ids, avg };
  };

  const createDrops = async (items: DropInput[], label: string) => {
    const act = requireReady();
    if (!act) return;
    setBusy(label);
    try {
      const { ids, avg } = await sendCreates(act, items);
      toast("ok", `İhale açıldı ${ids.map((i) => `#${i}`).join(", ")} • ${avg}ms`, items.map((i) => i.title).join(" · "));
      refresh();
    } catch (e) {
      console.error("İhale hatası:", e);
      toast("err", "İhale açılamadı", errorDetail(e));
    } finally {
      setBusy(null);
    }
  };

  const presetInput = (kind: keyof typeof PRESETS, n = 0): DropInput => {
    const p = PRESETS[kind];
    return {
      title: p.titles[(n + Math.floor(Math.random() * p.titles.length)) % p.titles.length],
      min: toWei(p.min * scale),
      commit: BigInt(p.commit),
      reveal: BigInt(p.reveal),
    };
  };

  const createManual = () => {
    try {
      createDrops(
        [{ title: form.title.trim() || "Ürün", min: parseMon(form.min), commit: BigInt(form.commit), reveal: BigInt(form.reveal) }],
        "manual",
      );
    } catch {
      toast("err", "Form değerleri geçersiz");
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
      console.error("Mühür hatası:", e);
      const m = humanError(e);
      if (!/zaten mühürlü/.test(m)) localStorage.removeItem(secretKey(contract, d.id, me));
      toast("err", "Mühürlenemedi", errorDetail(e));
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
      console.error("Reveal hatası:", e);
      toast("err", "Zarf açılamadı", errorDetail(e));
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
        bid > 0n ? `${mon(bid)} MON → İşletmeye %95 ${mon(ev!.sellerAmount)} · Dropt'a %5 ${mon(ev!.fee)}` : undefined,
      );
      refresh();
    } catch (e) {
      console.error("Settle hatası:", e);
      toast("err", "Sonuçlandırılamadı", errorDetail(e));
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
      toast("err", "Geri alınamadı", errorDetail(e));
    } finally {
      markPending(d, null);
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
      const value = parseMon(topUp);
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

  /* ─── Kapalı zarf hücumu: N alıcı aynı blokta mühürler, aynı blokta açar ─── */
  const runRush = async () => {
    if (!contract) return toast("err", "Önce kontratı kur");
    const b = burner;
    if (!b || !burnerBal) return toast("err", "Hızlı cüzdan boş", "Hücum alıcılarını hızlı cüzdan fonlar: önce 'Yükle'.");
    const local: Actor = { kind: "local", account: b };
    const setRow = (i: number, patch: Partial<RushRow>) =>
      setRush((r) => ({ ...r, rows: r.rows.map((row, j) => (j === i ? { ...row, ...patch } : row)) }));
    const setStep = (i: number, which: "commit" | "reveal", patch: Partial<Step>) =>
      setRush((r) => ({ ...r, rows: r.rows.map((row, j) => (j === i ? { ...row, [which]: { ...row[which], ...patch } } : row)) }));
    setRush({ phase: "hazırlık", msg: "Alıcı cüzdanları hazırlanıyor…", rows: [] });
    try {
      const fees = await getFees(true);
      const bots = loadBots(botCount);
      const min = toWei(PRESETS.closing.min * scale);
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
      const createCost = 260_000n * fees.maxFeePerGas;
      if (burnerBal < total + createCost + 30_000n * fees.maxFeePerGas * BigInt(toFund.length)) {
        throw new Error(`Hızlı cüzdanda ~${mon(total + createCost, 3)} MON gerekli, ${mon(burnerBal, 3)} var. 'Yükle' ile artır ya da ölçeği küçült.`);
      }
      for (let i = 0; i < toFund.length; i++) {
        setRush((r) => ({ ...r, msg: `Alıcı ${i + 1}/${toFund.length} fonlanıyor (Monad reserve kuralı: her transfer arası 3 blok)…` }));
        const s = await sendGuarded(local, null, async () => ({ to: toFund[i].x.address, value: toFund[i].amt, gas: 21_000n }), { guard: true });
        await s.done;
      }

      // 1) İşletme 20+20 sn'lik kapalı zarf ihalesi açar
      setRush((r) => ({ ...r, msg: "İşletme 18:00 kapalı zarf ihalesini açıyor…" }));
      const title = PRESETS.closing.titles[Math.floor(Math.random() * PRESETS.closing.titles.length)];
      const { ids } = await sendCreates(local, [{ title, min, commit: 20n, reveal: 20n }]);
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

      // 5) Reveal bitince sonuçlandır (%95 işletme / %5 Dropt)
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
      if (ev) toast("ok", `İhale #${dropId} sonuçlandı • ${ms}ms`, `Kazanan ${short(ev.winner)} · ${mon(winBid)} MON → İşletmeye %95, Dropt'a %5`);
      refresh();
    } catch (e) {
      console.error("Hücum hatası:", e);
      setRush((r) => ({ ...r, phase: "bitti", msg: humanError(e) }));
      toast("err", "Hücum durdu", errorDetail(e));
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
  const volume = drops.filter((d) => d.settled).reduce((a, d) => a + d.highestBid, 0n);
  const measured = feed.filter((f) => f.ms !== undefined && f.status === "success");
  const avgMs = measured.length ? Math.round(measured.reduce((a, f) => a + (f.ms ?? 0), 0) / measured.length) : null;
  const lastMs = measured[0]?.ms ?? null;
  const onChainTx = feed.filter((f) => f.status === "success").length;
  const dropTitle = (id?: bigint) => drops.find((d) => d.id === id)?.title ?? (id ? `#${id}` : "—");
  const isOwner = !!account && !!owner && account.toLowerCase() === owner.toLowerCase();
  const me = fastMode && burner ? burner.address : account;
  const countOf = (id: bigint, kind: FeedKind) => feed.filter((f) => f.dropId === id && f.kind === kind && f.status !== "reverted").length;
  const liveDrops = drops.filter((d) => phaseOf(d, chainNow) !== "done").sort((a, b) => Number(b.id - a.id));
  const sortedDrops = [...liveDrops, ...drops.filter((d) => phaseOf(d, chainNow) === "done").sort((a, b) => Number(b.id - a.id)).slice(0, 6)];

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
          <HeadStat label="İhale hacmi" value={`${mon(volume, 2)} MON`} sub={`${drops.filter((d) => d.settled).length} ihale sonuçlandı`} />
          <HeadStat
            label="Ortalama onay"
            value={avgMs !== null ? `${avgMs} ms` : onChainTx ? "—" : "Henüz işlem yok"}
            sub={
              lastMs !== null
                ? `son ${lastMs} ms · ${measured.length} işlem`
                : onChainTx
                  ? `${onChainTx} işlem zincirde · süre işlemi yapan tarayıcıda ölçülür`
                  : undefined
            }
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
              Teklifini mühürle. Kurucu bile göremez.
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted">
              Fırın ve kafelerin elinde kalan ürünler kapalı zarf ihalesiyle satılır. Önce teklifini mühürlersin, süre dolunca zarflar açılır.
              En yüksek teklif kazanır, kaybedenin parası anında geri döner.
            </p>
            <div className="mt-5 flex flex-wrap gap-2 text-xs text-muted">
              <Chip>Mühür = keccak256(ihale, adres, teklif, gizli anahtar)</Chip>
              <Chip>Kazanan teklifin %95&apos;i işletmeye, %5&apos;i Dropt&apos;a</Chip>
              <Chip>Kaybedene anında iade</Chip>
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
                title={fastMode ? "Açık: işlemler onay penceresi açmadan" : "Kapalı: işlemler MetaMask ile"}
              >
                <span className={`absolute top-1 h-5 w-5 rounded-full bg-cream transition-all ${fastMode ? "left-6" : "left-1"}`} />
              </button>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted">
              Tek dokunuşla mühürler ve açar, onay penceresi açmaz. Anahtarı bu tarayıcıda durur, yalnızca testnet MON&apos;u koy.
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
            <p className="mt-2 text-muted">
              Mühürlü ihale kontratını (DroptSealed) buradan Monad Testnet&apos;e yayınla ya da yayınladığın adresi yapıştır.
              {fastMode && burner ? " Hızlı cüzdan açık: onay penceresi açılmadan yayınlanır." : ""}
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                onClick={account || (fastMode && burner) ? deploy : connect}
                disabled={busy === "deploy"}
                className="rounded-xl bg-accent px-5 py-3 font-bold text-bg hover:brightness-110 disabled:opacity-50"
              >
                {busy === "deploy" ? "Yayınlanıyor…" : account || (fastMode && burner) ? "Kontratı yayınla" : "Önce MetaMask bağla"}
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

        {/* ═══ Açık ihaleler ═══ */}
        <section>
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-3xl font-extrabold tracking-tight">Kapalı zarf ihaleleri</h2>
            <span className="text-sm text-muted">
              {liveDrops.length} canlı ihale · teklif veren {me ? `${fastMode ? "hızlı cüzdan" : "MetaMask"} ${short(me)}` : "bağlı değil"}
            </span>
          </div>
          {sortedDrops.length === 0 ? (
            <div className="rounded-2xl bg-card p-10 text-center text-muted">
              {contract ? "Henüz ihale yok. Aşağıdan elinde kalanı ihaleye çıkar." : "Kontrat bağlanınca ihaleler burada canlı akacak."}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {sortedDrops.map((d) => {
                const k = d.id.toString();
                return (
                  <DropCard
                    key={k}
                    d={d}
                    chainNow={chainNow}
                    ready={mounted && now > 0}
                    mine={mine[k]}
                    sealed={contract && me && mounted ? loadSealed(contract, d.id, me) : null}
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
              })}
            </div>
          )}
        </section>

        {/* ═══ İşletme + Hücum ═══ */}
        <section className="grid gap-4 lg:grid-cols-5">
          <div className="self-start rounded-2xl bg-card p-6 lg:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-xl font-bold">Elinde kalanı ihaleye çıkar</h2>
                <p className="text-sm text-muted">İşletme tarafı. Taban fiyatı sen belirlersin, gerisini teklifler belirler.</p>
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
                title="Taze fazla ihalesi"
                line={`taban ${monNum(PRESETS.fresh.min * scale, 2)} MON · ${PRESETS.fresh.commit} sn mühür + ${PRESETS.fresh.reveal} sn açılış`}
                hint="Gün içinde 100 yapıldı, 80 satıldı, 20 kaldı."
                busy={busy === "fresh"}
                disabled={!!busy}
                onClick={() => createDrops([presetInput("fresh")], "fresh")}
              />
              <PresetButton
                tone="accent"
                title="Akşam 18:00 ihalesi"
                line={`taban ${monNum(PRESETS.closing.min * scale, 2)} MON · ${PRESETS.closing.commit} sn mühür + ${PRESETS.closing.reveal} sn açılış`}
                hint="Kapanışa az kaldı, hızlı ihale."
                busy={busy === "closing"}
                disabled={!!busy}
                onClick={() => createDrops([presetInput("closing")], "closing")}
              />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                onClick={() => createDrops([presetInput("fresh", 0), presetInput("fresh", 1), presetInput("closing", 0), presetInput("closing", 1)], "market")}
                disabled={!!busy}
                className="rounded-xl border border-line px-4 py-2 text-sm font-semibold hover:border-accent/60 disabled:opacity-50"
              >
                {busy === "market" ? "Pazar kuruluyor…" : "Pazarı doldur (4 işletme)"}
              </button>
              <span className="text-xs text-muted">{fastMode ? "Hızlı cüzdan açık: 4 ihale aynı anda açılır." : "MetaMask'ta her ihale için onay istenir."}</span>
            </div>

            <details className="mt-5 rounded-xl border border-line/70 p-4">
              <summary className="cursor-pointer text-sm font-semibold">Kendi ihaleni gir</summary>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
                <input
                  className="col-span-2 rounded-lg border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="Ürün adı"
                />
                <Field label="Taban MON" v={form.min} on={(v) => setForm({ ...form, min: v })} />
                <Field label="Mühür sn" v={form.commit} on={(v) => setForm({ ...form, commit: v })} />
                <Field label="Açılış sn" v={form.reveal} on={(v) => setForm({ ...form, reveal: v })} />
              </div>
              <button
                onClick={createManual}
                disabled={!!busy}
                className="mt-3 rounded-xl bg-cream px-4 py-2 text-sm font-bold text-bg hover:brightness-95 disabled:opacity-50"
              >
                {busy === "manual" ? "Açılıyor…" : "İhaleyi aç"}
              </button>
            </details>
          </div>

          {/* Kapalı zarf hücumu */}
          <div className="rounded-2xl bg-card p-6 lg:col-span-2">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">18:00 kapalı zarf hücumu</h2>
              <label className="flex items-center gap-1 text-xs text-muted">
                Alıcı
                <select
                  value={botCount}
                  onChange={(e) => setBotCount(Number(e.target.value))}
                  className="rounded-lg border border-line bg-bg px-2 py-1 text-cream"
                >
                  {[4, 6, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="mt-1 text-sm text-muted">
              İşletme 20+20 sn&apos;lik ihale açar; {botCount} ayrı cüzdan aynı blokta gizli teklif mühürler, süre dolunca aynı blokta açar, ihale
              sonuçlanır. Hızlı cüzdan alıcıları fonlar.
              {botBal !== null && <> Alıcılarda {mon(botBal, 2)} MON var.</>}
            </p>
            <button
              onClick={runRush}
              disabled={!["idle", "bitti"].includes(rush.phase)}
              className="mt-4 w-full rounded-xl bg-accent px-3 py-3 text-left text-sm font-bold text-bg hover:brightness-110 disabled:opacity-50"
            >
              Kapalı zarf hücumunu başlat
              <div className="text-xs font-medium opacity-80">aynı blokta {botCount} mühür → aynı blokta {botCount} zarf → %95 / %5</div>
            </button>
            {storedBotsExist(mounted) && (
              <button onClick={sweepBots} disabled={!!busy} className="mt-2 text-xs text-muted underline hover:text-cream">
                {busy === "sweepBots" ? "toplanıyor…" : "alıcılardaki MON'u geri topla"}
              </button>
            )}

            {rush.phase !== "idle" && (
              <div className="mt-4 rounded-xl bg-bg/60 p-4 text-sm">
                {rush.msg && <div className="mb-2 animate-pulse text-accent">{rush.msg}</div>}
                {rush.rows.length > 0 && (
                  <div className="mb-3 grid grid-cols-3 gap-2 text-center">
                    <Mini label="mühür bloğu" value={rushCommitBlocks.size ? [...rushCommitBlocks].map((b) => `#${b}`).join(" ") : "—"} cls="text-accent text-sm" />
                    <Mini label="açılış bloğu" value={rushRevealBlocks.size ? [...rushRevealBlocks].map((b) => `#${b}`).join(" ") : "—"} cls="text-leaf text-sm" />
                    <Mini
                      label="ort. onay"
                      value={rushMs.length ? `${Math.round(rushMs.reduce((a, b) => a + b, 0) / rushMs.length)} ms` : "—"}
                      cls="text-cream"
                    />
                  </div>
                )}
                {rush.phase === "bitti" && rush.winner && rush.winner !== ZERO && rush.winBid !== undefined && (
                  <div className="mb-3 rounded-lg bg-accent/10 px-3 py-2 text-xs">
                    <b className="text-accent">#{rush.dropId?.toString()} kazanan {short(rush.winner)}</b> · {mon(rush.winBid)} MON → işletmeye{" "}
                    {mon(rush.winBid - feeOf(rush.winBid))} · Dropt&apos;a {mon(feeOf(rush.winBid))}. Diğer {rush.rows.length - 1} alıcıya anında iade.
                  </div>
                )}
                <div className="max-h-56 space-y-1 overflow-auto text-xs">
                  {rush.rows.map((r, i) => (
                    <div key={i} className="flex items-center justify-between gap-2">
                      <span className="font-mono text-muted">{short(r.bot)}</span>
                      <span className="flex items-center gap-1.5">
                        <span className="tabular-nums">
                          {rush.phase === "mühür" || rush.phase === "bekle" || r.reveal.status === "bekliyor" ? "🔒 gizli" : `${mon(r.bid)} MON`}
                        </span>
                        <StepChip label="mühür" s={r.commit} />
                        <StepChip label="açılış" s={r.reveal} />
                        {rush.phase === "bitti" && rush.winner?.toLowerCase() === r.bot.toLowerCase() && (
                          <span className="rounded bg-leaf/20 px-1.5 py-0.5 text-[11px] font-bold text-leaf">kazandı</span>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="mt-4 text-xs leading-relaxed text-muted">
              Mühürler yalnızca kendi slotuna yazar (commitments[ihale][adres]); aynı ihaleye gelen teklifler bile birbirine dokunmaz → Monad paralel yürütür.
            </p>
          </div>
        </section>

        {/* ═══ Zincir kaydı ═══ */}
        <section className="rounded-2xl bg-card p-6">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-xl font-bold">Zincir kaydı</h2>
            <span className="text-xs text-muted">Mühür aşamasında yalnızca teminat görünür, teklif tutarı görünmez</span>
          </div>
          {feed.length === 0 ? (
            <div className="py-6 text-center text-muted">Henüz işlem yok.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr className="border-b border-line/60">
                    <th className="py-2 pr-3 font-medium">Olay</th>
                    <th className="py-2 pr-3 font-medium">İhale</th>
                    <th className="py-2 pr-3 font-medium">Kim</th>
                    <th className="py-2 pr-3 text-right font-medium">Tutar</th>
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
                        ) : f.status === "reverted" ? (
                          <span className="text-red-300">reddedildi</span>
                        ) : f.kind === "commit" ? (
                          <span className="font-semibold text-accent">🔒 mühür</span>
                        ) : f.kind === "reveal" ? (
                          <span className={`font-semibold ${f.leading ? "text-leaf" : "text-cream"}`}>✉ açıldı{f.leading ? " · lider" : ""}</span>
                        ) : (
                          <span className="font-semibold text-leaf">✓ sonuçlandı</span>
                        )}
                      </td>
                      <td className="max-w-[200px] truncate py-2.5 pr-3">{dropTitle(f.dropId)}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-muted">
                        {short(f.who)} <ViaChip via={f.via} />
                      </td>
                      <td className="py-2.5 pr-3 text-right tabular-nums">
                        {f.kind === "commit" ? (
                          <span className="text-muted">teklif gizli · teminat {f.deposit !== undefined ? mon(f.deposit) : "—"}</span>
                        ) : f.kind === "reveal" ? (
                          <b>{f.amount !== undefined ? `${mon(f.amount)} MON` : "—"}</b>
                        ) : f.amount ? (
                          <span>
                            <b>{mon(f.amount)}</b> → %95 {mon(f.amount - (f.fee ?? 0n))} / %5 {mon(f.fee ?? 0n)}
                          </span>
                        ) : (
                          <span className="text-muted">teklifsiz</span>
                        )}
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

const PHASE_UI: Record<Phase, { label: string; badge: string; bar: string }> = {
  commit: { label: "Mühür açık", badge: "bg-accent/15 text-accent", bar: "bg-accent" },
  reveal: { label: "Zarflar açılıyor", badge: "bg-leaf/15 text-leaf", bar: "bg-leaf" },
  settle: { label: "Sonuçlandırılabilir", badge: "bg-cream/15 text-cream", bar: "bg-cream" },
  done: { label: "Sonuçlandı", badge: "bg-line text-muted", bar: "bg-line" },
};

function DropCard({
  d,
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
  const phase = ready ? phaseOf(d, chainNow) : d.settled ? "done" : "commit";
  const ui = PHASE_UI[phase];
  const commitEnd = Number(d.commitEndTime);
  const revealEnd = Number(d.revealEndTime);
  const left = phase === "commit" ? commitEnd - chainNow : phase === "reveal" ? revealEnd - chainNow : 0;
  const total = revealEnd - commitEnd; // hazır ihalelerde mühür ve açılış süreleri eşit
  const pct = phase === "commit" || phase === "reveal" ? Math.max(0, Math.min(100, (left / Math.max(total, left, 1)) * 100)) : 0;
  const hasBid = d.highestBidder !== ZERO;
  const iCommitted = !!mine?.committed || !!sealed;
  const iRevealed = !!mine?.revealed;
  const iWon = !!me && hasBid && d.highestBidder.toLowerCase() === me.toLowerCase();
  const fee = feeOf(d.highestBid);
  const defaultBid = monNum(Number(formatEther((d.minPrice * 12n) / 10n)), 4).replace(/\./g, "");

  return (
    <div className={`relative flex flex-col overflow-hidden rounded-2xl bg-card p-5 ${phase === "done" ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${ui.badge}`}>{ui.label}</span>
        <span className="font-mono text-xs text-muted">#{d.id.toString()}</span>
      </div>
      <h3 className="mt-3 line-clamp-2 min-h-[3rem] text-lg font-bold leading-snug">{d.title}</h3>

      <div className="mt-2">
        {phase === "commit" ? (
          <>
            <div className="text-xs text-muted">Lider teklif</div>
            <div className="font-display text-4xl font-extrabold tracking-tight">🔒 gizli</div>
          </>
        ) : phase === "done" ? (
          <>
            <div className="text-xs text-muted">{hasBid ? `Kazanan ${short(d.highestBidder)}${iWon ? " (sen)" : ""}` : "Teklif gelmedi"}</div>
            <div className="font-display text-4xl font-extrabold tabular-nums tracking-tight">
              {hasBid ? mon(d.highestBid) : "—"}
              {hasBid && <span className="ml-1.5 text-base font-bold text-muted">MON</span>}
            </div>
          </>
        ) : (
          <>
            <div className="text-xs text-muted">{hasBid ? `Lider ${short(d.highestBidder)}${iWon ? " (sen)" : ""}` : "Henüz açılan zarf yok"}</div>
            <div className="font-display text-4xl font-extrabold tabular-nums tracking-tight">
              {hasBid ? mon(d.highestBid) : "—"}
              {hasBid && <span className="ml-1.5 text-base font-bold text-muted">MON</span>}
            </div>
          </>
        )}
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line/60">
          <div className={`h-full ${ui.bar} transition-[width] duration-200`} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-xs text-muted">
          <span>taban {mon(d.minPrice)} MON</span>
          <span>
            {commits} mühür · {reveals} açık
          </span>
        </div>
        <div className="mt-1 text-xs text-muted">
          {phase === "commit"
            ? `Mühür ${clock(left)} sonra kapanır`
            : phase === "reveal"
              ? `Zarf açma ${clock(left)} sonra biter`
              : phase === "settle"
                ? "Süre doldu — herkes sonuçlandırabilir"
                : hasBid
                  ? `İşletmeye %95 ${mon(d.highestBid - fee)} · Dropt'a %5 ${mon(fee)}`
                  : "Satıcıya ödeme yapılmadı"}
        </div>
      </div>

      {/* Eylemler */}
      <div className="mt-4">
        {phase === "commit" &&
          (iCommitted ? (
            <div className="rounded-xl border border-accent/40 bg-accent/10 px-3 py-3 text-sm">
              <div className="font-bold text-accent">Teklifiniz kriptografik olarak mühürlendi — kimse göremez</div>
              {sealed && (
                <div className="mt-1 text-xs text-muted">
                  Teklifin {mon(BigInt(sealed.amount))} MON (sadece bu tarayıcıda) · teminat {mon(BigInt(sealed.deposit))}
                </div>
              )}
            </div>
          ) : (
            <div className="flex gap-2">
              <input
                value={bid ?? defaultBid}
                onChange={(e) => onBid(e.target.value)}
                className="w-28 rounded-xl border border-line bg-bg px-3 py-2 text-right font-mono text-sm outline-none focus:border-accent"
                aria-label="Teklif (MON)"
              />
              <button
                onClick={onCommit}
                disabled={!!pending}
                className={`flex-1 rounded-xl bg-accent px-3 py-3 text-sm font-extrabold text-bg transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60 ${pending ? "animate-pulse" : ""}`}
              >
                {pending ? "Mühürleniyor…" : "Mühürlü Teklif Ver (Commit)"}
              </button>
            </div>
          ))}

        {phase === "reveal" &&
          (iRevealed ? (
            <div className={`rounded-xl px-3 py-3 text-sm ${iWon ? "bg-leaf/15 text-leaf" : "bg-line/50 text-muted"}`}>
              <b>{iWon ? "Zarfın açıldı — şu an lidersin" : "Zarfın açıldı — geçildin, teminatın iade edildi"}</b>
            </div>
          ) : sealed ? (
            <button
              onClick={onReveal}
              disabled={!!pending}
              className={`w-full rounded-xl bg-leaf px-3 py-3.5 text-base font-extrabold text-bg transition hover:brightness-110 active:scale-[0.98] disabled:opacity-60 ${pending ? "animate-pulse" : ""}`}
            >
              {pending ? "Açılıyor…" : `Zarfı Aç (Reveal) · ${mon(BigInt(sealed.amount))} MON`}
            </button>
          ) : mine?.committed ? (
            <div className="rounded-xl bg-red-500/10 px-3 py-3 text-xs text-red-200">Mührün var ama gizli anahtar bu tarayıcıda değil. Mührü verdiğin tarayıcıdan aç.</div>
          ) : (
            <div className="rounded-xl bg-line/50 px-3 py-3 text-center text-sm text-muted">Mühür süresi doldu · zarflar açılıyor</div>
          ))}

        {phase === "settle" && (
          <div className="space-y-2">
            <button
              onClick={onSettle}
              disabled={!!pending}
              className={`w-full rounded-xl bg-cream px-3 py-3.5 text-sm font-extrabold text-bg transition hover:brightness-95 active:scale-[0.98] disabled:opacity-60 ${pending ? "animate-pulse" : ""}`}
            >
              {pending === "settle" ? "Sonuçlandırılıyor…" : "İhaleyi Sonuçlandır (%95 Satıcı / %5 Dropt)"}
            </button>
            {mine && mine.deposit > 0n && !mine.revealed && (
              <button onClick={onReclaim} disabled={!!pending} className="w-full text-xs text-muted underline hover:text-cream">
                Açılmamış zarfının teminatını geri al ({mon(mine.deposit)} MON)
              </button>
            )}
          </div>
        )}

        {phase === "done" && (
          <div className="space-y-2">
            <div className="rounded-xl bg-line/50 px-3 py-3 text-center text-sm text-muted">
              {iWon ? "Kazandın! Ürün senin." : iCommitted ? "Kazanamadın — teminatın iade edildi." : "İhale bitti"}
            </div>
            {mine && mine.deposit > 0n && !mine.revealed && (
              <button onClick={onReclaim} disabled={!!pending} className="w-full text-xs text-muted underline hover:text-cream">
                Açılmamış zarfının teminatını geri al ({mon(mine.deposit)} MON)
              </button>
            )}
          </div>
        )}
      </div>

      <div className="mt-2 flex items-center justify-between text-xs text-muted">
        <span>
          Satıcı{" "}
          <a href={addrUrl(d.seller)} target="_blank" rel="noreferrer" className="font-mono hover:text-cream">
            {short(d.seller)}
          </a>
        </span>
      </div>
    </div>
  );
}

function StepChip({ label, s }: { label: string; s: Step }) {
  const cls =
    s.status === "tamam"
      ? "bg-leaf/20 text-leaf"
      : s.status === "gönderildi"
        ? "bg-accent/20 text-accent"
        : s.status === "bekliyor"
          ? "bg-line text-muted"
          : "bg-red-500/20 text-red-300";
  const body = s.status === "tamam" && s.ms !== undefined ? `${label} ${s.ms}ms` : s.status === "bekliyor" ? label : `${label} ${s.status}`;
  const chip = <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${cls}`} title={s.note}>{body}</span>;
  return s.hash ? (
    <a href={txUrl(s.hash)} target="_blank" rel="noreferrer">
      {chip}
    </a>
  ) : (
    chip
  );
}

function ViaChip({ via }: { via: Via }) {
  const label: Record<Via, string> = { metamask: "MetaMask", hızlı: "hızlı", bot: "hücum", zincir: "zincir" };
  return <span className="ml-1 rounded bg-line/70 px-1.5 py-0.5 font-sans text-[10px] text-muted">{label[via]}</span>;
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
