import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = name => readFile(join(ROOT, name), 'utf8')
const json = async name => JSON.parse(await read(name))

test('package.json declares the v0.2 identity, 0.4.x-only compatibility and optional runtime peers', async () => {
  const pkg = await json('package.json')
  assert.equal(pkg.name, '@intelfabs/dsh-prompt-library')
  assert.equal(pkg.version, '0.3.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.main, 'index.js')
  assert.equal(pkg.license, 'MIT')

  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./package.json'], './package.json')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')

  // 0.4.x only; the semver range excludes 0.3 and 0.5.
  assert.equal(pkg.engines.dsh, '>=0.4.0-rc.1 <0.5.0-0')
  assert.match(pkg.engines.node, />=\s*22\.15\.0/)
  assert.equal(pkg.engines.npm, undefined, 'do not constrain npm in engines')

  for (const peer of ['@deepseek-ai/dsh-auxiliary-model', '@deepseek-ai/dsh-llm']) {
    assert.equal(pkg.peerDependencies[peer], '>=0.4.0-rc.1 <0.5.0-0', `${peer} peer range`)
    assert.equal(pkg.peerDependenciesMeta[peer]?.optional, true, `${peer} must be an optional peer (clean isolated install)`)
  }
  assert.equal(pkg.dependencies, undefined, 'no runtime npm dependencies are allowed')
  assert.equal(pkg.devDependencies, undefined, 'tests run on Node built-ins only')

  for (const required of ['index.js', 'client.js', 'lib', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'LICENSE', 'README.md']) {
    assert.ok(pkg.files.includes(required), `files must ship ${required}`)
  }
  assert.ok(!pkg.files.includes('test'), 'offline tests are not shipped in the tarball')
})

test('package.json dsh manifest declares the bundle patch and the web client', async () => {
  const pkg = await json('package.json')
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  const inject = pkg.dsh.client.inject
  assert.ok(Array.isArray(inject))
  for (const name of [
    '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-chat',
    '@deepseek-ai/dsh-client-ui-sidebar-right',
    '@deepseek-ai/dsh-client-locale',
  ]) {
    assert.ok(inject.includes(name), `client inject should include ${name}`)
  }
  assert.equal(typeof pkg.scripts?.test, 'string')
  assert.match(pkg.scripts.test, /node\s+--test/)
  assert.match(pkg.scripts.test, /test\/\*\.test\.mjs/)
})

test('cordis.patch.yml inserts the plugin row and both auxiliary-model slot rows', async () => {
  const yaml = await read('cordis.patch.yml')
  assert.match(yaml, /^\s*-\s*insert:\s*$/m, 'a single insert list')
  // Parse the tiny known shape: `- id: <id>` followed by `name: <name>` at one deeper indent.
  const rows = []
  let current = null
  for (const raw of yaml.split(/\r?\n/)) {
    if (/^\s*#/.test(raw) || raw.trim() === '') continue
    let m = /^(\s*)-\s+id:\s*(.+?)\s*$/.exec(raw)
    if (m) {
      current = { id: m[2].replace(/^['"]|['"]$/g, '') }
      rows.push(current)
      continue
    }
    m = /^(\s*)name:\s*(.+?)\s*$/.exec(raw)
    if (m && current) {
      current.name = m[2].replace(/^['"]|['"]$/g, '')
      continue
    }
    m = /^(\s*)config:\s*(.*?)\s*$/.exec(raw)
    if (m && current) {
      current.config = m[2]
    }
  }
  assert.deepEqual(rows.map(row => row.id), [
    'dsh-prompt-library',
    'auxiliary-model-prompt-title',
    'auxiliary-model-prompt-extract',
  ])
  assert.equal(rows[0].name, '@intelfabs/dsh-prompt-library')
  assert.equal(rows[0].config, '{}')
  assert.equal(rows[1].name, '@deepseek-ai/dsh-auxiliary-model/slot')
  assert.equal(rows[1].config, undefined, 'slot row omits config (walk defaults)')
  assert.equal(rows[2].name, '@deepseek-ai/dsh-auxiliary-model/slot')
  assert.equal(rows[2].config, undefined, 'selector slot row omits config (walk defaults)')
  assert.equal(yaml.replace(/^\s*#.*$/gm, '').split(/^\s*-\s*insert:\s*$/m).length - 1, 1, 'one insert block only')
})

test('locale JSON files expose localized meta and the core UI strings', async () => {
  const en = await json('locale/en.json')
  const zh = await json('locale/zh.json')
  assert.equal(en.meta.title, 'Prompt Library')
  assert.match(en.meta.description, /auxiliary model/i)
  assert.equal(zh.meta.title, '提示词库')
  assert.ok(zh.meta.description.length > 0)
  assert.equal(en.strings.tab.title, 'Prompt Library')
  assert.equal(zh.strings.tab.title, '提示词库')
  assert.match(en.strings.save.tooltip, /Save to Prompt Library/)
  assert.match(en.strings.save.saved, /Saved to Prompt Library/)
  assert.match(en.strings.save.fenceTooltip, /Save this prompt to Prompt Library/)

  const flatten = (value, prefix = '') => Object.entries(value).flatMap(([key, child]) =>
    child !== null && typeof child === 'object' ? flatten(child, `${prefix}${key}.`) : [`${prefix}${key}`])
  assert.deepEqual(flatten(en).sort(), flatten(zh).sort(), 'en and zh must carry identical key sets')
  for (const [key, value] of Object.entries(en.strings)) {
    assert.ok(value !== null && typeof value === 'object', `strings.${key} group`)
  }
  // Every string is non-empty in both locales.
  const walk = (value, path) => {
    for (const [key, child] of Object.entries(value)) {
      if (child !== null && typeof child === 'object') walk(child, `${path}${key}.`)
      else {
        assert.equal(typeof child, 'string', `${path}${key} type`)
        assert.ok(child.trim().length > 0, `${path}${key} must not be blank`)
      }
    }
  }
  walk(en, 'en.')
  walk(zh, 'zh.')
})

test('release files exist (README, CHANGELOG, LICENSE, icon, host and client entries)', async () => {
  for (const name of ['README.md', 'CHANGELOG.md', 'LICENSE', 'icon.svg', 'index.js', 'client.js', 'cordis.patch.yml']) {
    await access(join(ROOT, name))
  }
  const pkg = await json('package.json')
  for (const file of ['index.js', 'client.js', 'lib', 'locale/en.json', 'locale/zh.json', 'docs/API-CONTRACT.md']) {
    await access(join(ROOT, file))
  }
  assert.ok(Object.keys(pkg.exports).length >= 5)
})
