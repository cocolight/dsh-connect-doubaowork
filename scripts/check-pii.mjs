#!/usr/bin/env node
/**
 * Privacy / PII guardrail for public repository.
 * Fails (exit 1) if suspicious real credentials, cookies, or local paths are found.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const ROOT = process.cwd()
const IGNORE_DIRS = new Set(['.git', 'node_modules'])
const TEXT_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.json', '.yml', '.yaml', '.md', '.txt'])

const RULES = [
  { name: 'real-windows-user-path', re: /C:\\Users\\(?!<you>|example|user\b)[A-Za-z0-9._-]+/i },
  { name: 'real-unix-user-path', re: /\/Users\/(?!<you>|example|user\b)[A-Za-z0-9._-]+/i },
  { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/ },
  { name: 'sessionid-cookie-value', re: /\bsessionid(?:_ss)?=[0-9a-f]{20,}/i },
  { name: 'passport-csrf-value', re: /\bpassport_csrf_token=[0-9a-f]{20,}/i },
  { name: 'sid-tt-value', re: /\bsid_tt=[0-9a-f]{20,}/i },
  { name: 'cn-phone-number', re: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
]

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE_DIRS.has(name)) continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (st.isFile() && TEXT_EXTS.has(extname(name))) out.push(full)
  }
  return out
}

const findings = []
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).replace(/\\/g, '/')
  if (rel === 'scripts/check-pii.mjs') continue
  const text = readFileSync(file, 'utf8')
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    for (const rule of RULES) {
      if (rule.re.test(line)) {
        findings.push(`${rel}:${i + 1} [${rule.name}]`)
      }
    }
  }
}

if (findings.length) {
  process.stderr.write(`PII check failed (${findings.length} finding(s)):\n${findings.join('\n')}\n`)
  process.exit(1)
}
process.stdout.write('PII check passed.\n')
