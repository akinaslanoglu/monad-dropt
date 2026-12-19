// Yerel gösteri ortamı: tek komutla Monad taklidi zincir + kontrat + hazır lotlar + uygulama.
//   npm run local   →  http://localhost:3005
// - Zincir: chainId 10143 (Monad Testnet ile aynı), 0,5 sn blok, http://127.0.0.1:18545
// - Kontrat her seferinde aynı adrese yayınlanır (sabit test anahtarı, nonce 0)
// - app/demo-lots.json: start "now" hemen, "HH:MM" o saatte zincire yazılır; "manual" arayüzdeki Başlat düğmesiyle
// - Musluk: http://127.0.0.1:18546/fund?to=0x..&amt=50 (arayüz hızlı cüzdanı kendiliğinden doldurur)
// Buradaki anahtar yalnızca bu yerel zincirde para tutan, herkesçe bilinen bir test anahtarıdır.
import fs from "node:fs";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import ganache from "ganache";
import { createPublicClient, createWalletClient, http as viemHttp, isAddress, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const root = new URL("../", import.meta.url);
const RPC_PORT = 18545;
const FAUCET_PORT = 18546;
const APP_PORT = Number(process.env.PORT || 3005);
const PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

const art = JSON.parse(fs.readFileSync(new URL("contracts/out/DroptSealed.json", root), "utf8"));
const { lots } = JSON.parse(fs.readFileSync(new URL("app/demo-lots.json", root), "utf8"));

const chainServer = ganache.server({
  logging: { quiet: true },
  chain: { chainId: 10143, hardfork: "shanghai" },
  miner: { blockTime: 0.5 },
  wallet: { accounts: [{ secretKey: PK, balance: "0x" + (1_000_000n * 10n ** 18n).toString(16) }] },
});
await chainServer.listen(RPC_PORT);

const chain = {
  id: 10143,
  name: "Monad (yerel)",
  nativeCurrency: { name: "MON", symbol: "MON", decimals: 18 },
  rpcUrls: { default: { http: [`http://127.0.0.1:${RPC_PORT}`] } },
};
const pub = createPublicClient({ chain, transport: viemHttp(`http://127.0.0.1:${RPC_PORT}`) });
const wal = createWalletClient({ chain, transport: viemHttp(`http://127.0.0.1:${RPC_PORT}`), account: privateKeyToAccount(PK) });

const deployHash = await wal.deployContract({ abi: art.abi, bytecode: art.bytecode });
const contract = (await pub.waitForTransactionReceipt({ hash: deployHash })).contractAddress;
console.log(`[yerel] zincir http://127.0.0.1:${RPC_PORT} · kontrat ${contract}`);

// Gönderimleri sıraya koy: aynı hesaptan nonce çakışmasın
let queue = Promise.resolve();
const serial = (fn) => (queue = queue.then(fn, fn));

const titleOf = (l) => [l.name, l.detail, l.condition, l.category].map((s) => s?.replace(/•/g, "-").trim()).filter(Boolean).join(" • ");
const createLot = (l) =>
  serial(async () => {
    const hash = await wal.writeContract({
      address: contract,
      abi: art.abi,
      functionName: "createDrop",
      args: [titleOf(l), parseEther(l.min), BigInt(l.commit), BigInt(l.reveal)],
    });
    await pub.waitForTransactionReceipt({ hash });
    console.log(`[yerel] lot açıldı: ${l.name} (${l.commit} sn teklif + ${l.reveal} sn zarf açma)`);
  });

for (const l of lots) {
  if (l.start === "now") await createLot(l);
  else if (/^\d{1,2}:\d{2}$/.test(l.start)) {
    const [h, m] = l.start.split(":").map(Number);
    const at = new Date();
    at.setHours(h, m, 0, 0);
    const wait = at.getTime() - Date.now();
    if (wait <= 0) await createLot(l);
    else {
      console.log(`[yerel] ${l.name} saat ${l.start}'da açılacak (${Math.round(wait / 60000)} dk sonra)`);
      setTimeout(() => createLot(l).catch((e) => console.error("[yerel] lot açılamadı:", e.shortMessage ?? e)), wait);
    }
  }
}

// Musluk: arayüz yerel hızlı cüzdanı buradan doldurur (CORS açık)
http
  .createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    try {
      const u = new URL(req.url, "http://x");
      const to = u.searchParams.get("to");
      const amt = Math.min(Number(u.searchParams.get("amt") || "50"), 1000);
      if (!to || !isAddress(to) || !(amt > 0)) throw new Error("to / amt geçersiz");
      const h = await serial(() => wal.sendTransaction({ to, value: parseEther(String(amt)) }));
      await pub.waitForTransactionReceipt({ hash: h });
      res.end("ok " + h);
    } catch (e) {
      res.statusCode = 400;
      res.end(String(e.shortMessage ?? e.message ?? e));
    }
  })
  .listen(FAUCET_PORT);

// Uygulama: yerel zincire bağlı geliştirme sunucusu
// npx yerine next'i doğrudan node ile çalıştır: Windows'ta spawn("npx") bulunamıyor (ENOENT)
const nextBin = fileURLToPath(new URL("node_modules/next/dist/bin/next", root));
const app = spawn(process.execPath, [nextBin, "dev", "-p", String(APP_PORT)], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    NEXT_PUBLIC_MONAD_RPC: `http://127.0.0.1:${RPC_PORT}`,
    NEXT_PUBLIC_DROPT_SEALED_ADDRESS: contract,
    NEXT_PUBLIC_DROPT_FAUCET: `http://127.0.0.1:${FAUCET_PORT}`,
    DROPT_DIST_DIR: ".next-local",
  },
});
const stop = () => {
  app.kill("SIGTERM");
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
app.on("exit", (code) => process.exit(code ?? 0));
console.log(`[yerel] uygulama http://localhost:${APP_PORT}`);
