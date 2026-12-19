// Kontratları derler ve ABI + bytecode dosyalarını üretir.
//   DroptSealed.sol → app/sealed-artifact.ts (SEALED_ABI, SEALED_BYTECODE)  ← arayüzün kullandığı
//   DroptDutch.sol  → app/dropt-artifact.ts  (DROPT_ABI, DROPT_BYTECODE)    ← önceki sürüm (düşen fiyat)
// Kullanım: npm run compile
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const solc = require("solc");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function build(name, outTs, prefix) {
  const file = `${name}.sol`;
  const source = fs.readFileSync(path.join(root, "contracts", file), "utf8");
  const input = {
    language: "Solidity",
    sources: { [file]: { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris", // en geniş uyumluluk (PUSH0 vb. gerektirmez)
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  for (const e of out.errors || []) console.error(e.formattedMessage);
  if ((out.errors || []).some((e) => e.severity === "error")) process.exit(1);
  const c = out.contracts[file][name];
  const bytecode = "0x" + c.evm.bytecode.object;
  fs.writeFileSync(
    path.join(root, "app", outTs),
    `// OTOMATİK ÜRETİLDİ — scripts/compile.mjs (solc ${solc.version()}, evm: paris)
// Elle düzenleme; kontratı değiştirdiysen \`npm run compile\` çalıştır.
export const ${prefix}_ABI = ${JSON.stringify(c.abi, null, 2)} as const;

export const ${prefix}_BYTECODE = "${bytecode}" as const;
`
  );
  fs.mkdirSync(path.join(root, "contracts", "out"), { recursive: true });
  fs.writeFileSync(path.join(root, "contracts", "out", `${name}.json`), JSON.stringify({ abi: c.abi, bytecode }, null, 2));
  console.log(`OK: ${name} — solc ${solc.version()} — bytecode ${(bytecode.length - 2) / 2} bayt`);
}

build("DroptSealed", "sealed-artifact.ts", "SEALED");
build("DroptDutch", "dropt-artifact.ts", "DROPT");
