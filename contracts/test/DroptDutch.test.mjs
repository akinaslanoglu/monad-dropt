import fs from "node:fs";
import ganache from "ganache";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  createPublicClient, createWalletClient, createTestClient, custom, parseEther, formatEther,
  parseEventLogs, BaseError, decodeErrorResult, ContractFunctionRevertedError, encodeFunctionData,
} from "viem";

// Çalıştırmak için: npm i -D ganache && npm run test:contract
const art = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { abi, bytecode } = art;

const keys = Array.from({ length: 8 }, () => generatePrivateKey());
const provider = ganache.provider({
  logging: { quiet: true },
  chain: { chainId: 1337, hardfork: "shanghai" },
  wallet: { accounts: keys.map((k) => ({ secretKey: k, balance: "0x" + (1000n * 10n ** 18n).toString(16) })) },
});
const chain = { id: 1337, name: "ganache", nativeCurrency: { name: "E", symbol: "E", decimals: 18 }, rpcUrls: { default: { http: ["x"] } } };
const transport = custom(provider);
const pub = createPublicClient({ chain, transport });
const wal = createWalletClient({ chain, transport });
const test = createTestClient({ chain, transport, mode: "ganache" });
const accts = keys.map((k) => privateKeyToAccount(k));
const [owner, seller, b1, b2, b3, b4, b5, b6] = accts;

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ✓", m); } else { fail++; console.log("  ✗", m); } };
const findData = (e, d = 0) => {
  if (!e || d > 8) return;
  for (const k of ["data", "result"]) {
    const v = e[k];
    if (typeof v === "string" && v.startsWith("0x") && v.length >= 10) return v;
    if (v && typeof v === "object") { const r = findData(v, d + 1); if (r) return r; }
  }
  return findData(e.cause, d + 1);
};
const errName = (e) => {
  const raw = findData(e);
  if (raw) { try { return decodeErrorResult({ abi, data: raw }).errorName; } catch {} }
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r) return r.data?.errorName;
  }
  return String(e.shortMessage || e.message);
};
const expectRevert = async (p, name, m) => { try { await p; ok(false, m + " (revert bekleniyordu)"); } catch (e) { ok(errName(e) === name, `${m} -> ${errName(e)}`); } };
const advance = async (s) => { await provider.request({ method: "evm_increaseTime", params: [s] }); await provider.request({ method: "evm_mine", params: [] }); };

const hash = await wal.deployContract({ abi, bytecode, account: owner });
const { contractAddress: addr } = await pub.waitForTransactionReceipt({ hash });
console.log("Deploy:", addr);
const read = (fn, args = []) => pub.readContract({ address: addr, abi, functionName: fn, args });
const write = (account, fn, args = [], value) => wal.writeContract({ address: addr, abi, functionName: fn, args, value, account, chain });
const sim = (account, fn, args = [], value) => pub.simulateContract({ address: addr, abi, functionName: fn, args, value, account });

console.log("\n1) Kurulum");
ok((await read("owner")).toLowerCase() === owner.address.toLowerCase(), "owner = deployer");
ok((await read("nextLotId")) === 1n, "nextLotId = 1");
ok((await read("FEE_BPS")) === 500n, "FEE_BPS = 500");

console.log("\n2) createLot doğrulamaları");
await expectRevert(sim(seller, "createLot", ["x", 0, parseEther("0.5"), parseEther("0.5"), 60n, 1n]), "InvalidPrice", "start <= floor reddedilir");
await expectRevert(sim(seller, "createLot", ["x", 0, parseEther("1"), parseEther("0.5"), 60n, 0n]), "InvalidQuantity", "adet 0 reddedilir");
await expectRevert(sim(seller, "createLot", ["x", 0, parseEther("1"), parseEther("0.5"), 14n, 1n]), "DurationTooShort", "süre < 15 sn reddedilir");

let h = await write(seller, "createLot", ["Sıcak Simit", 0, parseEther("1"), parseEther("0.5"), 100n, 3n]);
let rc = await pub.waitForTransactionReceipt({ hash: h });
console.log("   createLot gasUsed:", rc.gasUsed);
const lot1 = await read("lots", [1n]);
ok(lot1[1].toLowerCase() === seller.address.toLowerCase() && lot1[2] === "Sıcak Simit" && lot1[9] === 3n, "ilan kaydedildi (UTF-8 başlık, adet 3)");

console.log("\n3) Lineer fiyat düşüşü");
ok((await read("getCurrentPrice", [1n])) === parseEther("1"), "t=0 fiyat 1.0");
await advance(50);
const p50 = await read("getCurrentPrice", [1n]);
ok(p50 === parseEther("0.75"), `t=50/100 fiyat 0.75 (got ${formatEther(p50)})`);
await expectRevert(read("getCurrentPrice", [99n]), "LotNotFound", "olmayan ilan fiyatı LotNotFound");

console.log("\n4) buyNow: %95/%5 bölüşüm + fazla ödeme iadesi");
await expectRevert(sim(b1, "buyNow", [1n], parseEther("0.5")), "InsufficientPayment", "eksik ödeme reddedilir");
const sellerBefore = await pub.getBalance({ address: seller.address });
const b1Before = await pub.getBalance({ address: b1.address });
h = await write(b1, "buyNow", [1n], parseEther("1"));
rc = await pub.waitForTransactionReceipt({ hash: h });
const block = await pub.getBlock({ blockNumber: rc.blockNumber });
const lotNow = await read("lots", [1n]);
const priceAtExec = lotNow[4] - ((lotNow[4] - lotNow[5]) * (block.timestamp - lotNow[6])) / lotNow[7];
const ev = parseEventLogs({ abi, logs: rc.logs, eventName: "ItemPurchased" })[0].args;
console.log(`   buyNow gasUsed: ${rc.gasUsed}  fiyat: ${formatEther(ev.price)}  fee: ${formatEther(ev.fee)}`);
ok(ev.price === priceAtExec, "event fiyatı = blok zamanındaki fiyat");
ok(ev.fee === (ev.price * 500n) / 10000n, "fee = %5");
const sellerGain = (await pub.getBalance({ address: seller.address })) - sellerBefore;
ok(sellerGain === ev.price - ev.fee, `satıcı %95 aldı (${formatEther(sellerGain)})`);
const gasCost = rc.gasUsed * rc.effectiveGasPrice;
const b1Spent = b1Before - (await pub.getBalance({ address: b1.address }));
ok(b1Spent === ev.price + gasCost, `alıcıdan sadece fiyat+gas çıktı, fazlası iade (${formatEther(b1Spent - gasCost)})`);
ok((await read("treasuryBalance")) === ev.fee, "kasa = %5 komisyon");
ok(ev.remainingQty === 2n && lotNow[9] === 2n && lotNow[10] === ev.price, "kalan 2, grossSales güncel");

console.log("\n5) Süre dolunca taban fiyat");
await advance(200);
ok((await read("getCurrentPrice", [1n])) === parseEther("0.5"), "süre bitti -> floor 0.5");

console.log("\n6) Oversell: aynı blokta 5 alıcı, 2 adet kaldı");
await provider.request({ method: "miner_stop", params: [] });
const buyers = [b2, b3, b4, b5, b6];
const hashes = [];
for (const b of buyers) {
  hashes.push(await wal.sendTransaction({ account: b, to: addr, data: encodeFunctionData({ abi, functionName: "buyNow", args: [1n] }), value: parseEther("0.6"), gas: 150000n, chain }));
}
await provider.request({ method: "miner_start", params: [] });
await provider.request({ method: "evm_mine", params: [] });
const rcs = await Promise.all(hashes.map((hash) => pub.waitForTransactionReceipt({ hash })));
const blocks = new Set(rcs.map((r) => r.blockNumber));
const succ = rcs.filter((r) => r.status === "success").length;
const rev = rcs.filter((r) => r.status === "reverted").length;
console.log(`   bloklar: ${[...blocks].join(",")}  başarılı: ${succ}  reddedilen: ${rev}`);
ok(blocks.size === 1, "5 tx aynı blokta");
ok(succ === 2 && rev === 3, "sadece 2 satıldı, 3'ü reddedildi (oversell yok)");
const lotEnd = await read("lots", [1n]);
ok(lotEnd[9] === 0n && lotEnd[11] === false, "stok 0, ilan pasif");
await expectRevert(sim(b1, "buyNow", [1n], parseEther("1")), "SoldOut", "tükenen ilan SoldOut");

console.log("\n7) closeLot + getAllLots");
await write(seller, "createLot", ["Kayseri Mantısı", 1, parseEther("0.5"), parseEther("0.2"), 60n, 5n]);
await expectRevert(sim(b1, "closeLot", [2n]), "NotSeller", "başkası kapatamaz");
await write(seller, "closeLot", [2n]);
const all = await read("getAllLots");
ok(all.length === 2 && all[1].mode === 1 && all[1].active === false && all[0].initialQty === 3n, "getAllLots 2 ilan döner, mod/durum doğru");

console.log("\n8) withdrawTreasury");
await expectRevert(sim(b1, "withdrawTreasury"), "NotOwner", "owner dışı çekemez");
const tb = await read("treasuryBalance");
const ob = await pub.getBalance({ address: owner.address });
h = await write(owner, "withdrawTreasury");
rc = await pub.waitForTransactionReceipt({ hash: h });
const ogain = (await pub.getBalance({ address: owner.address })) - ob + rc.gasUsed * rc.effectiveGasPrice;
ok(ogain === tb && (await read("treasuryBalance")) === 0n, `owner kasayı çekti (${formatEther(tb)} MON)`);

console.log(`\nSONUÇ: ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
