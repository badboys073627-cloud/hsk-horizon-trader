// Compiles the Solidity sources with solc-js and writes artifacts + a small
// ABIs file the agent imports. Run: `node scripts/compile.js`.
const fs = require('fs');
const path = require('path');
const solc = require('solc');

const root = path.join(__dirname, '..');
const contractsDir = path.join(root, 'contracts');
const outDir = path.join(root, 'artifacts');
fs.mkdirSync(outDir, { recursive: true });

const sources = {};
for (const f of fs.readdirSync(contractsDir)) {
  if (f.endsWith('.sol')) sources[f] = { content: fs.readFileSync(path.join(contractsDir, f), 'utf8') };
}

const input = {
  language: 'Solidity',
  sources,
  settings: {
    // Shanghai target: no Cancun-only opcodes (MCOPY/TSTORE), so the bytecode
    // runs identically on ganache, HSK testnet and any OP Stack chain.
    evmVersion: 'shanghai',
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
if (output.errors) {
  for (const e of output.errors) {
    if (e.severity === 'error') { console.error(e.formattedMessage); process.exit(1); }
  }
}

const abis = {};
for (const [file, contracts] of Object.entries(output.contracts)) {
  for (const [name, c] of Object.entries(contracts)) {
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify({ abi: c.abi, bytecode: c.evm.bytecode.object }, null, 2));
    abis[name] = c.abi;
    console.log(`compiled ${file}:${name} (${c.evm.bytecode.object.length / 2} bytes)`);
  }
}
fs.writeFileSync(path.join(root, 'src', 'abis.json'), JSON.stringify(abis, null, 2));
console.log('artifacts + src/abis.json written');
