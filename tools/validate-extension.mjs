import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const dist = process.argv[2] || 'apps/extension/dist';
const manifestPath = path.join(dist, 'manifest.json');

if (!existsSync(manifestPath)) {
  console.error(`manifest.json not found in ${dist}`);
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (error) {
  console.error(`invalid manifest.json: ${error.message}`);
  process.exit(1);
}

const required = ['manifest_version', 'name', 'version'];
for (const field of required) {
  if (manifest[field] === undefined) {
    console.error(`missing manifest field: ${field}`);
    process.exit(1);
  }
}

if (manifest.manifest_version !== 3) {
  console.error(`expected manifest_version 3, got ${manifest.manifest_version}`);
  process.exit(1);
}

const refs = new Set();
if (manifest.background?.service_worker) refs.add(manifest.background.service_worker);
if (manifest.action?.default_popup) refs.add(manifest.action.default_popup);
if (manifest.options_page) refs.add(manifest.options_page);
if (manifest.devtools_page) refs.add(manifest.devtools_page);
if (manifest.icons) Object.values(manifest.icons).forEach((v) => refs.add(v));
for (const cs of manifest.content_scripts || []) {
  for (const js of cs.js || []) refs.add(js);
  for (const css of cs.css || []) refs.add(css);
}
for (const r of manifest.web_accessible_resources || []) {
  for (const res of r.resources || []) refs.add(res);
}

const missing = [];
for (const ref of refs) {
  if (typeof ref === 'string' && !existsSync(path.join(dist, ref))) {
    missing.push(ref);
  }
}
if (missing.length) {
  console.error(`missing manifest-referenced files: ${missing.join(', ')}`);
  process.exit(1);
}

console.log(`Extension validation passed (${refs.size} referenced files checked).`);
