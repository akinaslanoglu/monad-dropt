// Kontratı derler ve app/dropt-artifact.ts dosyasını üretir (ABI + bytecode).
// Kullanım: npm run compile
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const solc = require("solc");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = path.join(root, "contracts", "DroptDutch.sol");
const source = fs.readFileSync(srcPath, "utf8");

const input = {
  language: "Solidity",
  sources: { "DroptDutch.sol": { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: "paris", // en geniş uyumluluk (PUSH0 vb. gerektirmez)
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.gasEstimates"] } },
  },
};

const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors || []).filter((e) => e.severity === "error");
for (const e of out.errors || []) console.error(e.formattedMessage);
if (errors.length) process.exit(1);

const c = out.contracts["DroptDutch.sol"].DroptDutch;
const bytecode = "0x" + c.evm.bytecode.object;

const ts = `// OTOMATİK ÜRETİLDİ — scripts/compile.mjs (solc ${solc.version()}, evm: paris)
// Elle düzenleme; kontratı değiştirdiysen \`npm run compile\` çalıştır.
export const DROPT_ABI = ${JSON.stringify(c.abi, null, 2)} as const;

export const DROPT_BYTECODE = "${bytecode}" as const;
`;
fs.writeFileSync(path.join(root, "app", "dropt-artifact.ts"), ts);
fs.mkdirSync(path.join(root, "contracts", "out"), { recursive: true });
fs.writeFileSync(
  path.join(root, "contracts", "out", "DroptDutch.json"),
  JSON.stringify({ abi: c.abi, bytecode }, null, 2)
);
console.log(`OK: solc ${solc.version()} — bytecode ${(bytecode.length - 2) / 2} bayt`);
