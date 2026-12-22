import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const sourceCommit = git('rev-parse', 'HEAD')
const sourceDirty = !!git('status', '--porcelain')
if (sourceDirty && !process.argv.includes('--preview')) throw new Error('Clean checkout required')
const output = resolve(sourceDirty ? 'dist/review-preview' : 'dist/review')
mkdirSync(output, { recursive: true })
const digest = (text, encoding = 'hex') => createHash('sha256').update(text).digest(encoding)
const read = path => readFileSync(path, 'utf8')
const write = (file, data) => writeFileSync(resolve(output, file), data)
const result = await build({
  configFile: false, envFile: false, publicDir: false, plugins: [react(), {
    name: 'omit-review-offers',
    enforce: 'pre',
    // Neither offers nor referral configuration belong in the review build.
    resolveId(id) {
      if (id.endsWith('/referralSubscription') || id.endsWith('/SummerSubscriptionGallery')) return '\0no-offers'
    },
    load(id) {
      if (id === '\0no-offers') return 'export const formatReferralCountdownLabel = () => null, SummerSubscriptionGallery = () => null'
    },
  }],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    write: false, cssCodeSplit: false,
    lib: { entry: 'src/review/Cabinet.tsx', name: 'Review', formats: ['iife'] },
  },
})
const files = (Array.isArray(result) ? result[0] : result).output
const js = files.find(f => f.type === 'chunk')
const css = files.find(f => f.fileName.endsWith('.css'))?.source
if (files.length !== 2 || !js || !css || /<\/script/i.test(js.code) || /<\/style/i.test(css)) throw new Error('Expected self-contained assets')
const forbidden = /apiClient|api_config|AuthProvider|analytics|paymentClient|firebase|keycloak|referralSubscription/i
if (Object.keys(js.modules).some(id => forbidden.test(id)) || /vivacrm|Bearer |\b79\d{9}\b|\bfetch\(|XMLHttpRequest/.test(js.code)) {
  throw new Error('Production integration in review')
}
const logo = 'data:image/svg+xml;base64,' + Buffer.from(read('src/assets/logo-hab-compact.svg')).toString('base64')
const login = read('deploy/lk-review/login.html').replaceAll('LOGO', logo)
const hash = code => "'sha256-" + digest(code, 'base64') + "'"
const appHash = hash(js.code)
const loginHash = hash(login.match(/<script>([\s\S]+)<\/script>/)[1])
const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src " + appHash
const app = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
  '"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Падл Хаб</title><style>' +
  css + '</style><div id="root">Загрузка кабинета…</div><script>' + js.code + '</script></html>'
write('login.html', login)
write('cabinet.html', app)
const config = read('deploy/lk-review/locations.conf').replaceAll('LOGIN_HASH', loginHash).replaceAll('APP_HASH', appHash)
write('locations.conf', config)
write('release.json', JSON.stringify({ sourceCommit, sourceDirty, files: {
  'login.html': digest(login), 'cabinet.html': digest(app), 'locations.conf': digest(config),
} }, null, 2) + '\n')
