import fs from "node:fs";
import ganache from "ganache";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  createPublicClient, createWalletClient, createTestClient, custom, parseEther, formatEther,
  parseEventLogs, BaseError, keccak256, encodePacked, toHex, decodeErrorResult, ContractFunctionRevertedError, encodeFunctionData,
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


const bal = (a) => pub.getBalance({ address: a });
const E = (x) => parseEther(String(x));
// gas dahil net değişim: tx maliyetini ekle
const gasCost = async (h) => { const r = await pub.waitForTransactionReceipt({ hash: h }); return r.gasUsed * r.effectiveGasPrice; };
const seal = (dropId, who, amt, secret) => keccak256(encodePacked(["uint256", "address", "uint256", "bytes32"], [dropId, who.address, amt, secret]));
const S = (n) => toHex(n, { size: 32 });
const tx = async (account, fn, args, value) => { const h = await write(account, fn, args, value); await pub.waitForTransactionReceipt({ hash: h }); return h; };

console.log("\n1) Kurulum");
ok((await read("owner")).toLowerCase() === owner.address.toLowerCase(), "owner = deployer");
ok((await read("nextDropId")) === 1n, "nextDropId = 1");
ok((await read("FEE_BPS")) === 500n, "FEE_BPS = 500");

console.log("\n2) createDrop doğrulamaları");
await expectRevert(sim(seller, "createDrop", ["x", 0n, 30n, 30n]), "InvalidPrice", "minPrice 0 reddedilir");
await expectRevert(sim(seller, "createDrop", ["x", E(0.1), 9n, 30n]), "PhaseTooShort", "commit < 10 sn reddedilir");
await expectRevert(sim(seller, "createDrop", ["x", E(0.1), 30n, 9n]), "PhaseTooShort", "reveal < 10 sn reddedilir");
let h = await tx(seller, "createDrop", ["Kayseri Mantısı", E(0.1), 30n, 30n]);
console.log("   createDrop gasUsed:", (await pub.getTransactionReceipt({ hash: h })).gasUsed);
const d1 = await read("drops", [1n]);
ok(d1[1].toLowerCase() === seller.address.toLowerCase() && d1[3] === E(0.1) && d1[5] - d1[4] === 30n, "drop alanları doğru");

console.log("\n3) Mühürleme (commit)");
const bids = { b1: [E(0.5), E(0.8), S(11)], b2: [E(0.7), E(0.7), S(22)], b3: [E(0.3), E(0.5), S(33)], b4: [E(0.9), E(1), S(44)] };
const who = { b1, b2, b3, b4 };
await expectRevert(sim(b5, "commitBid", [1n, seal(1n, b5, E(0.2), S(5))], E(0.05)), "DepositTooLow", "minPrice altı teminat reddedilir");
await expectRevert(sim(b5, "commitBid", [1n, "0x" + "00".repeat(32)], E(0.2)), "EmptyHash", "boş mühür reddedilir");
await expectRevert(sim(b5, "commitBid", [9n, seal(9n, b5, E(0.2), S(5))], E(0.2)), "DropNotFound", "olmayan drop reddedilir");
for (const [k, [amt, dep, sec]] of Object.entries(bids)) {
  h = await tx(who[k], "commitBid", [1n, seal(1n, who[k], amt, sec)], dep);
}
console.log("   commitBid gasUsed:", (await pub.getTransactionReceipt({ hash: h })).gasUsed);
ok((await read("deposits", [1n, b1.address])) === E(0.8), "teminat kaydedildi");
ok((await read("drops", [1n]))[6] === 0n, "mühür aşamasında lider teklif görünmez (0)");
await expectRevert(sim(b1, "commitBid", [1n, seal(1n, b1, E(0.6), S(1))], E(0.6)), "AlreadyCommitted", "aynı kişi iki kez mühürleyemez");
await expectRevert(sim(b1, "revealBid", [1n, E(0.5), S(11)]), "RevealNotOpen", "mühür süresi bitmeden zarf açılamaz");

console.log("\n4) Zarf açma (reveal)");
await advance(31);
await expectRevert(sim(b5, "commitBid", [1n, seal(1n, b5, E(0.2), S(5))], E(0.2)), "CommitClosed", "süre bitince mühür kabul edilmez");
await expectRevert(sim(b1, "revealBid", [1n, E(0.5), S(99)]), "HashMismatch", "yanlış anahtarla açılamaz");
await expectRevert(sim(b1, "revealBid", [1n, E(0.6), S(11)]), "HashMismatch", "farklı tutarla açılamaz");
await expectRevert(sim(b5, "revealBid", [1n, E(0.5), S(11)]), "NoCommitment", "mührü olmayan açamaz");
// başkasının mührünü + anahtarını bilse bile kendi adına açamaz (mühür adrese bağlı)
let pre = await bal(b1.address); h = await tx(b1, "revealBid", [1n, E(0.5), S(11)]);
ok((await bal(b1.address)) + (await gasCost(h)) - pre === E(0.3), "b1 lider: fazla teminat 0,3 iade");
pre = await bal(b3.address); h = await tx(b3, "revealBid", [1n, E(0.3), S(33)]);
ok((await bal(b3.address)) + (await gasCost(h)) - pre === E(0.5), "b3 kaybetti: teminatın tamamı 0,5 iade");
const preB1 = await bal(b1.address);
pre = await bal(b2.address); h = await tx(b2, "revealBid", [1n, E(0.7), S(22)]);
ok((await bal(b2.address)) + (await gasCost(h)) - pre === 0n, "b2 lider: teminat = teklif, iade yok");
ok((await bal(b1.address)) - preB1 === E(0.5), "b1 geçildi: kilitli 0,5 anında iade");
const dr = await read("drops", [1n]);
ok(dr[6] === E(0.7) && dr[7].toLowerCase() === b2.address.toLowerCase(), "lider b2 / 0,7");
await expectRevert(sim(b2, "revealBid", [1n, E(0.7), S(22)]), "AlreadyRevealed", "iki kez açılamaz");
await expectRevert(sim(seller, "settleDrop", [1n]), "NotEnded", "reveal bitmeden sonuçlandırılamaz");
await expectRevert(sim(b4, "reclaimDeposit", [1n]), "NotEnded", "reveal bitmeden teminat geri alınamaz");

console.log("\n5) Sonuçlandırma (settle) — %95 / %5");
await advance(31);
await expectRevert(sim(b4, "revealBid", [1n, E(0.9), S(44)]), "RevealClosed", "süre bitince açılamaz");
pre = await bal(seller.address);
h = await tx(b5, "settleDrop", [1n]); // herkes çağırabilir
ok((await bal(seller.address)) - pre === E(0.665), "satıcıya tam %95 = 0,665");
ok((await read("treasuryBalance")) === E(0.035), "kasaya tam %5 = 0,035");
await expectRevert(sim(b5, "settleDrop", [1n]), "AlreadySettled", "iki kez sonuçlandırılamaz");
pre = await bal(b4.address); h = await tx(b4, "reclaimDeposit", [1n]);
ok((await bal(b4.address)) + (await gasCost(h)) - pre === E(1), "zarfını açmayan b4 teminatı 1,0 geri aldı");
await expectRevert(sim(b4, "reclaimDeposit", [1n]), "NothingToWithdraw", "ikinci kez geri alınamaz");
ok((await bal(addr)) === E(0.035), "kontratta sadece kasa kaldı (para sızıntısı yok)");

console.log("\n6) Teklifsiz drop");
await tx(seller, "createDrop", ["Boş", E(0.1), 10n, 10n]);
await advance(21);
pre = await bal(seller.address);
h = await tx(b5, "settleDrop", [2n]);
ok((await read("drops", [2n]))[8] === true && (await bal(seller.address)) === pre, "teklif yoksa ödeme yok, settled");

console.log("\n7) Aynı blokta 6 mühür + aynı blokta 6 zarf (paralel)");
await tx(seller, "createDrop", ["Hücum", E(0.1), 30n, 30n]);
const crowd = [b1, b2, b3, b4, b5, b6];
const amts = [0.2, 0.45, 0.31, 0.45, 0.12, 0.4].map(E);
await provider.request({ method: "miner_stop", params: [] });
let hs = [];
for (let i = 0; i < 6; i++) hs.push(await write(crowd[i], "commitBid", [3n, seal(3n, crowd[i], amts[i], S(100 + i))], amts[i] + E(0.05)));
await provider.request({ method: "miner_start", params: [] });
let rcs = await Promise.all(hs.map((x) => pub.waitForTransactionReceipt({ hash: x })));
ok(rcs.every((r) => r.status === "success") && new Set(rcs.map((r) => r.blockNumber)).size === 1, `6 mühür aynı blokta (#${rcs[0].blockNumber}), hepsi başarılı`);
await advance(31);
await provider.request({ method: "miner_stop", params: [] });
hs = [];
for (let i = 0; i < 6; i++) hs.push(await write(crowd[i], "revealBid", [3n, amts[i], S(100 + i)]));
await provider.request({ method: "miner_start", params: [] });
rcs = await Promise.all(hs.map((x) => pub.waitForTransactionReceipt({ hash: x })));
ok(rcs.every((r) => r.status === "success") && new Set(rcs.map((r) => r.blockNumber)).size === 1, "6 zarf aynı blokta açıldı");
const d3 = await read("drops", [3n]);
{
  const firstTie = rcs[1].transactionIndex < rcs[3].transactionIndex ? b2 : b4; // eşitlikte blokta önce işlenen kazanır
  ok(d3[6] === E(0.45) && d3[7].toLowerCase() === firstTie.address.toLowerCase(), "en yüksek 0,45; eşitlikte blokta önce açılan kazanır");
}
await advance(31);
await tx(b6, "settleDrop", [3n]);
ok((await bal(addr)) === E(0.035) + E(0.0225), "kontratta yalnızca iki ihalenin %5'i kaldı");

console.log("\n8) Kasa");
await expectRevert(sim(b1, "withdrawTreasury", []), "NotOwner", "sahibi olmayan kasayı çekemez");
pre = await bal(owner.address); h = await tx(owner, "withdrawTreasury", []);
ok((await bal(owner.address)) + (await gasCost(h)) - pre === E(0.0575), "sahip kasayı çekti");
ok((await read("getAllDrops")).length === 3, "getAllDrops 3 drop döner");

console.log(`\nSONUÇ: ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
