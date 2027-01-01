import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const tools = JSON.parse(fs.readFileSync(path.join(root, "shared/constants/tools.json"), "utf8"));
const openapi = JSON.parse(fs.readFileSync(path.join(root, "shared/api-contracts/openapi-v1.json"), "utf8"));
const lambdaSrc = fs.readFileSync(path.join(root, "backend/lambda_handler.py"), "utf8");
const webAppSrc = fs.readFileSync(path.join(root, "apps/web/src/App.jsx"), "utf8");
const mobileToolsSrc = fs.readFileSync(path.join(root, "apps/mobile/src/config/tools.ts"), "utf8");

let errors = 0;
function check(label, cond) {
  if (cond) console.log(`[PASS] ${label}`);
  else {
    console.error(`[FAIL] ${label}`);
    errors++;
  }
}

check("tools.json defines 8 tools", tools.length === 8);

for (const tool of tools) {
  const relPath = tool.apiEndpoint.replace(/^\/api\/v1/, "");
  check(`OpenAPI contains ${tool.apiEndpoint}`, Boolean(openapi.paths[relPath]));
  check(`Lambda handler routes ${relPath}`, lambdaSrc.includes(`"${relPath}"`));
  check(`Web App.jsx defines route ${tool.webRoute}`, webAppSrc.includes(`"${tool.webRoute}"`));
  check(`Mobile tools.ts maps ${tool.id} -> ${relPath}`, mobileToolsSrc.includes(`"${relPath}"`));
}

for (const corePath of ["/health", "/tools", "/auth/register", "/auth/login", "/auth/refresh", "/auth/me", "/files/upload-url", "/files/download"]) {
  check(`OpenAPI contains /api/v1${corePath}`, Boolean(openapi.paths[corePath]));
  check(`Lambda handler routes ${corePath}`, lambdaSrc.includes(`"${corePath}"`));
}

// Stack 1 SAM template security & consistency invariants
const tmpl = fs.readFileSync(path.join(root, "infrastructure/aws/sam/template.yaml"), "utf8");
const limits = JSON.parse(fs.readFileSync(path.join(root, "shared/constants/limits.json"), "utf8"));
check("SAM template has no hardcoded localhost:5173", !tmpl.includes("localhost:5173"));
check("SAM template validates single AllowedOrigin via AllowedPattern", tmpl.includes("AllowedPattern: '^https?://"));
check("SAM S3 CORS forbids PUT (uses [GET, POST, HEAD])", tmpl.includes("AllowedMethods: [GET, POST, HEAD]"));
check("SAM MAX_UPLOAD_MB matches limits.json maxPptxMb (50)", limits.maxPptxMb === 50 && tmpl.includes("MAX_UPLOAD_MB: '50'"));
check("SAM enables all 4 S3 PublicAccessBlock flags", ["BlockPublicAcls: true", "BlockPublicPolicy: true", "IgnorePublicAcls: true", "RestrictPublicBuckets: true"].every((f) => tmpl.includes(f)));
check("SAM denies insecure HTTP transport on S3", tmpl.includes("aws:SecureTransport: 'false'"));
check("SAM keeps EnableAiContainer and AuthEnabled default false", /EnableAiContainer:[\s\S]{0,120}Default: 'false'/.test(tmpl) && /AuthEnabled:[\s\S]{0,120}Default: 'false'/.test(tmpl));

if (errors > 0) {
  console.error(`\nContract check failed with ${errors} error(s).`);
  process.exit(1);
}
console.log("\nAll shared API contract checks passed.");
