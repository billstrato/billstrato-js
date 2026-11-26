// Builds ESM, CommonJS and type declarations with the TypeScript compiler only.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

const tsc = (args) => execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", ...args], { stdio: "inherit" });

rmSync("dist", { recursive: true, force: true });
tsc(["-p", "tsconfig.json", "--outDir", "dist/esm", "--declaration", "false"]);
tsc(["-p", "tsconfig.json", "--outDir", "dist/cjs", "--module", "CommonJS", "--moduleResolution", "Node10", "--declaration", "false"]);
tsc(["-p", "tsconfig.json", "--outDir", "dist/types", "--emitDeclarationOnly"]);
// Each folder tells Node which module system its .js files use.
mkdirSync("dist/esm", { recursive: true });
writeFileSync("dist/esm/package.json", JSON.stringify({ type: "module" }));
writeFileSync("dist/cjs/package.json", JSON.stringify({ type: "commonjs" }));
console.log("built dist/esm, dist/cjs, dist/types");
