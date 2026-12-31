import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LANGUAGE_NAMES, detectLanguage, languageName, stripNonLinguistic, titleMatchesLanguage,
} from '../lib/language.js'

const LANGUAGE_SAMPLES = [
  ['en', 'English', 'Write a short guide for the team about the harbor changes.'],
  ['zh', 'Chinese', '写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。'],
  ['ja', 'Japanese', '海港の朝の様子を落ち着いて伝えるプロンプトを書いてください。'],
  ['ko', 'Korean', '항구의 아침 풍경을 차분하게 전하는 프롬프트를 작성해 주세요.'],
  ['ru', 'Russian', 'Напиши спокойное описание утренней гавани для команды парома.'],
  ['es', 'Spanish', 'Escribe un texto claro para el equipo sobre los cambios del puerto.'],
  ['fr', 'French', 'Écris un texte clair pour l’équipe au sujet des changements du port.'],
  ['de', 'German', 'Schreibe einen kurzen Text für das Team über die Änderungen am Hafen.'],
  ['pt', 'Portuguese', 'Escreva um texto claro para a equipe sobre as mudanças no porto.'],
  ['it', 'Italian', 'Scrivi un testo chiaro per la squadra sui cambiamenti del porto.'],
  ['nl', 'Dutch', 'Schrijf een korte tekst voor het team over de veranderingen in de haven.'],
  ['ar', 'Arabic', 'اكتب وصفًا هادئًا لميناء الصباح لفريق العبارة.'],
  ['hi', 'Hindi', 'सुबह के बंदरगाह का शांत विवरण लिखें।'],
]

test('all required languages are detected with readable names and high confidence', () => {
  for (const [code, name, sample] of LANGUAGE_SAMPLES) {
    const detection = detectLanguage(sample)
    assert.equal(detection.code, code, `${code}: ${JSON.stringify(detection)}`)
    assert.equal(detection.name, name, `${code}: readable name`)
    assert.equal(detection.confidence, 'high', `${code}: confidence`)
  }
  assert.deepEqual({ ...LANGUAGE_NAMES }, {
    en: 'English',
    zh: 'Chinese',
    ja: 'Japanese',
    ko: 'Korean',
    ru: 'Russian',
    es: 'Spanish',
    fr: 'French',
    de: 'German',
    pt: 'Portuguese',
    it: 'Italian',
    nl: 'Dutch',
    ar: 'Arabic',
    hi: 'Hindi',
  })
  assert.equal(languageName('zh-CN'), 'Chinese')
  assert.equal(languageName('xx'), '')
})

test('Han with meaningful kana is Japanese while pure Han is Chinese', () => {
  assert.deepEqual(detectLanguage('海港灯火'), { code: 'zh', name: 'Chinese', confidence: 'high' })
  assert.deepEqual(detectLanguage('海港の灯'), { code: 'ja', name: 'Japanese', confidence: 'high' })
  // A single kana inside Han text still marks Japanese; a stray kana in a long Chinese text does not.
  assert.equal(detectLanguage('日本語の勉強').code, 'ja')
  assert.equal(detectLanguage('这是一个关于港口清晨天气的中文提示词并且它很长の').code, 'zh')
})

test('Latin languages are distinguished by stopwords and orthography', () => {
  const samples = [
    ['es', '¿Dónde está la estación de tren más cercana?'],
    ['fr', 'Où est la gare la plus proche ?'],
    ['de', 'Wo ist der nächste Bahnhof?'],
    ['pt', 'Onde fica a estação de trem mais próxima?'],
    ['it', 'Dov’è la stazione ferroviaria più vicina?'],
    ['nl', 'Waar is het dichtstbijzijnde treinstation?'],
    ['en', 'Where is the nearest train station?'],
  ]
  for (const [code, sample] of samples) {
    const detection = detectLanguage(sample)
    assert.equal(detection.code, code, `${code}: ${JSON.stringify(detection)}`)
    assert.equal(detection.confidence, 'high', `${code}: confidence`)
  }
})

test('fenced code, inline code, commands, URLs, emails, paths, HTML and Markdown are ignored', () => {
  const chineseWithEnglishCode = [
    '# 使用说明',
    '',
    '请帮我分析下面这段代码，并说明它的用途和潜在问题：',
    '```js',
    'const result = items.map((item) => { for (const the of item) { return the and of it } })',
    '```',
    '然后检查 `const forTheTeam = "the and of for is are"` 这一行，',
    '运行命令：',
    '$ npm install --save the-for-team',
    '> git commit -m "update the docs for the team"',
    '参考 https://example.com/the/for/of/and/a 和 user@example.com，',
    '文件位于 C:\\Users\\the\\for\\lib\\index.js 与 /usr/local/the/for/of/index.js。',
    '<div class="the-for-team">这是一段 HTML 里的中文</div>',
    '**请用中文回答**，谢谢。',
  ].join('\n')
  const zh = detectLanguage(chineseWithEnglishCode)
  assert.equal(zh.code, 'zh', JSON.stringify(zh))
  assert.equal(zh.confidence, 'high')

  const englishWithChineseCode = [
    '## Summarize the notes',
    'Please explain what [this snippet](https://example.com/zh/文章) does:',
    '```python',
    'def hello():',
    '    return "请用中文回答这个问题并且说明原因"',
    '```',
    'Also update `const 标题 = "海港清晨提示词"` and keep the answer short.',
  ].join('\n')
  const en = detectLanguage(englishWithChineseCode)
  assert.equal(en.code, 'en', JSON.stringify(en))
  assert.equal(en.confidence, 'high')
})

test('code-, command-, URL-, and path-only input falls back to the deterministic default', () => {
  const codeOnly = [
    '```js',
    '// The for and of to in is are team guide',
    'const title = "Write a calm harbor status update for the ferry crew";',
    '```',
  ].join('\n')
  const commandOnly = [
    '$ npm install --save the-for-team',
    '> git commit -m "update the docs for the team"',
    'curl https://example.com/the/for/of/and/a',
    'C:\\Users\\the\\for\\lib\\index.js',
    'user@example.com',
  ].join('\n')
  const urlOnly = 'https://example.com/the/for/of/and/a?team=the'
  const htmlOnly = '<div class="the-for-team for the and of"><script>const the = "for the team";</script><style>.the-for-team { color: red; }</style><!-- for the and of --></div>'
  for (const text of [codeOnly, commandOnly, urlOnly, htmlOnly]) {
    assert.deepEqual(detectLanguage(text), { code: 'en', name: 'English', confidence: 'low' }, text)
  }
  assert.equal(stripNonLinguistic(codeOnly).trim(), '')
  assert.equal(stripNonLinguistic(urlOnly).trim(), '')
})

test('empty, missing, numeric, and too-short input returns the deterministic default', () => {
  const expected = { code: 'en', name: 'English', confidence: 'low' }
  for (const value of ['', '   \n\t ', null, undefined, '12345', '!!! ??? ---', 'ok']) {
    assert.deepEqual(detectLanguage(value), expected, JSON.stringify(value))
  }
})

test('detection never reads UI locale or environment configuration', () => {
  const saved = {
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    LC_MESSAGES: process.env.LC_MESSAGES,
    LANGUAGE: process.env.LANGUAGE,
  }
  try {
    process.env.LANG = 'zh_CN.UTF-8'
    process.env.LC_ALL = 'zh_CN.UTF-8'
    process.env.LC_MESSAGES = 'zh_CN.UTF-8'
    process.env.LANGUAGE = 'zh_CN'
    const english = detectLanguage('Write a short guide for the team about the harbor changes.')
    assert.equal(english.code, 'en')
    assert.equal(english.confidence, 'high')
    process.env.LANG = 'en_US.UTF-8'
    process.env.LC_ALL = 'en_US.UTF-8'
    process.env.LC_MESSAGES = 'en_US.UTF-8'
    process.env.LANGUAGE = 'en_US'
    const chinese = detectLanguage('写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。')
    assert.equal(chinese.code, 'zh')
    assert.equal(chinese.confidence, 'high')
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
  assert.equal(detectLanguage.length, 1, 'detectLanguage accepts only the text argument')
})

test('titleMatchesLanguage reports only confident, high-confidence mismatches', () => {
  const zhTarget = detectLanguage('写一段海港清晨的提示词，用来向早班渡轮船员说明天气和出发时间。')
  assert.equal(zhTarget.code, 'zh')
  assert.equal(zhTarget.confidence, 'high')

  const wrongEnglish = titleMatchesLanguage('Write a calm harbor status update for the ferry crew', zhTarget)
  assert.equal(wrongEnglish.ok, false)
  assert.equal(wrongEnglish.confident, true)
  assert.equal(wrongEnglish.detected.code, 'en')
  assert.equal(wrongEnglish.detected.confidence, 'high')

  const wrongJapanese = titleMatchesLanguage('海港の朝の様子', zhTarget)
  assert.equal(wrongJapanese.ok, false)
  assert.equal(wrongJapanese.confident, true)
  assert.equal(wrongJapanese.detected.code, 'ja')

  const compatible = titleMatchesLanguage('海港清晨提示词', zhTarget)
  assert.equal(compatible.ok, true)
  assert.equal(compatible.confident, true)
  assert.equal(compatible.detected.code, 'zh')

  // Short/ambiguous titles cannot support a confident language call.
  const shortTitle = titleMatchesLanguage('Harbor Lights', zhTarget)
  assert.equal(shortTitle.ok, true)
  assert.equal(shortTitle.confident, false)
  assert.equal(shortTitle.detected.confidence, 'low')

  // Low-confidence targets never trigger a mismatch.
  const lowTarget = detectLanguage('Harbor')
  assert.equal(lowTarget.confidence, 'low')
  const lowTargetVerdict = titleMatchesLanguage('海港灯火', lowTarget)
  assert.equal(lowTargetVerdict.ok, true)
  assert.equal(lowTargetVerdict.confident, false)

  // Code-only titles are unknown, not mismatches.
  const codeTitle = titleMatchesLanguage('```js\nconst title = "海港灯火"\n```', zhTarget)
  assert.equal(codeTitle.ok, true)
  assert.equal(codeTitle.confident, false)

  // Missing/unknown targets are permissive.
  assert.equal(titleMatchesLanguage('Write a calm harbor status update', null).ok, true)
  assert.equal(titleMatchesLanguage('Write a calm harbor status update', { code: 'xx', confidence: 'high' }).ok, true)

  // A plain target code string is treated as a confident target.
  const stringTarget = titleMatchesLanguage('Write a calm harbor status update for the ferry crew', 'zh')
  assert.equal(stringTarget.ok, false)
  assert.equal(stringTarget.confident, true)
})
