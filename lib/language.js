/**
 * Dominant-language detection and title-language compatibility checks
 * (docs/UPGRADE-INTERFACES.md §3).
 *
 * Pure, synchronous, dependency-free. Detection is derived only from the
 * `text` argument: this module never reads UI locale, environment variables,
 * `Intl`, or any process/browser state.
 */

/** Readable English names for every supported language code. */
export const LANGUAGE_NAMES = Object.freeze({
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

const DEFAULT_DETECTION = Object.freeze({ code: 'en', name: 'English', confidence: 'low' })

function makeDetection(code, confidence) {
  return { code, name: LANGUAGE_NAMES[code], confidence }
}

/** Canonical base code and readable name for a language code, or null. */
function languageInfo(input) {
  if (typeof input !== 'string') return null
  const base = input.trim().toLowerCase().split(/[-_]/)[0]
  if (!Object.hasOwn(LANGUAGE_NAMES, base)) return null
  return { code: base, name: LANGUAGE_NAMES[base] }
}

/** Readable English name for a supported language code ('' when unknown). */
export function languageName(code) {
  const info = languageInfo(code)
  return info === null ? '' : info.name
}

/* -------------------------------------------------------------------------- */
/* Stripping non-natural-language material                                    */
/* -------------------------------------------------------------------------- */

/** Remove fenced code blocks (``` or ~~~), including unterminated fences. */
function stripFencedBlocks(text) {
  const out = []
  let fence = null
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    if (fence === null) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
      if (open !== null && !(open[1][0] === '`' && open[2].includes('`'))) {
        fence = { char: open[1][0], length: open[1].length }
        out.push(' ')
        continue
      }
      out.push(line)
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (close !== null && close[1][0] === fence.char && close[1].length >= fence.length) fence = null
      out.push(' ')
    }
  }
  return out.join('\n')
}

/** CLI names that are unlikely to open an ordinary prose sentence. */
const COMMAND_NAMES = new Set([
  'npm', 'npx', 'pnpm', 'yarn', 'node', 'deno', 'bun', 'git', 'gh', 'curl', 'wget',
  'docker', 'docker-compose', 'kubectl', 'helm', 'terraform', 'aws', 'gcloud', 'az',
  'pip', 'pip3', 'pipenv', 'poetry', 'cargo', 'rustc', 'rustup', 'javac', 'mvn', 'gradle',
  'dotnet', 'ls', 'll', 'cd', 'pwd', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'xargs',
  'chmod', 'chown', 'mkdir', 'rmdir', 'rm', 'cp', 'mv', 'ln', 'tar', 'gzip', 'gunzip', 'unzip',
  'ssh', 'scp', 'rsync', 'systemctl', 'service', 'apt', 'apt-get', 'yum', 'dnf', 'brew',
  'sudo', 'printf', 'nmap', 'netstat', 'ss', 'dig', 'nslookup', 'openssl', 'gcc', 'g++',
  'clang', 'cmake', 'pytest', 'jest', 'vitest', 'eslint', 'prettier', 'tsc', 'vite', 'webpack',
  'python', 'python3', 'java', 'composer', 'bundle', 'rails', 'django-admin', 'flask',
  'uvicorn', 'gunicorn', 'minikube', 'heroku', 'vercel', 'netlify', 'firebase', 'supabase',
  'sqlite3', 'mysql', 'psql', 'mongosh', 'redis-cli', 'nginx', 'apache2', 'httpd', 'iptables',
  'ufw', 'journalctl', 'dmesg',
])

/** Strong syntax signals that a line is a command rather than prose. */
function hasStrongCommandSignal(line) {
  return /(?:^|\s)--?[A-Za-z]/.test(line)
    || line.includes('&&') || line.includes('||')
    || /(?:^|\s)\|(?:\s|$)/.test(line)
    || /(?:^|\s)[<>]\s*\S/.test(line)
    || /^[A-Za-z_][A-Za-z0-9_]*=\S/.test(line)
    || /(?:^|\s)(?:\.{1,2}\/|\/|~\/|[A-Za-z]:\\)\S*/.test(line)
    || /[;`$]/.test(line)
}

/** First command word after leading env assignments and sudo/env wrappers. */
function firstCommandWord(line) {
  const tokens = line.split(/\s+/)
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index += 1
  if (index < tokens.length && (tokens[index] === 'sudo' || tokens[index] === 'env')) index += 1
  const token = tokens[index] ?? ''
  if (token === '') return ''
  return token.toLowerCase()
}

/** Heuristic: does the rest of a `>`-prompted line look like a shell command? */
function looksLikeCommandTail(rest) {
  const trimmed = rest.trim()
  if (trimmed === '') return true
  const firstToken = trimmed.split(/\s+/)[0] ?? ''
  // Non-ASCII text is prose (or a non-shell script), never a shell command here.
  if (/[^\x21-\x7E]/.test(firstToken)) return false
  if (/^(?:\.{1,2}\/|\/|~\/|[A-Za-z]:\\)/.test(trimmed)) return true
  // Quoted, emphasized, linked, or tagged prose is Markdown content, not a command.
  if (/^["'`*_([<]/.test(trimmed)) return false
  const word = firstCommandWord(trimmed)
  if (!/^[a-z][a-z0-9._-]*$/.test(word)) return true
  if (COMMAND_NAMES.has(word)) return true
  return hasStrongCommandSignal(trimmed) && !/[.!?]$/.test(trimmed)
}

/** Heuristic: an unfenced line that is code or JSON rather than prose. */
function looksLikeCodeLine(trimmed) {
  if (/[.!?。！？]$/.test(trimmed)) return false
  if (/^[[{].*[\]}]$/.test(trimmed) && /["':]/.test(trimmed)) return true
  if (/"[^"]+"\s*:/.test(trimmed)) return true
  if (/[;{}]$/.test(trimmed) && /[=()[\]:;{}]/.test(trimmed)) return true
  if (/^(?:const|let|var|function|class|import|export|def|return|async|await|public|private|static)\b/.test(trimmed)
    && /[=(){};:]/.test(trimmed)) return true
  return false
}

/** Remove shell/command lines: `$ ...`, `> <command>`, `% ...`, `PS C:\> ...`, bare CLI. */
function stripCommandLines(text) {
  const out = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\t/g, ' ')
    const trimmed = line.trim()
    if (trimmed === '') {
      out.push('')
      continue
    }
    if (/^\$\s+/.test(trimmed) || /^[%❯]\s+/.test(trimmed)) {
      out.push(' ')
      continue
    }
    if (/^>\s+/.test(trimmed)) {
      if (looksLikeCommandTail(trimmed.replace(/^>\s+/, ''))) {
        out.push(' ')
        continue
      }
      out.push(line)
      continue
    }
    if (/^(?:PS\s+)?[A-Za-z]:\\[^>]*>\s*/.test(trimmed)) {
      out.push(' ')
      continue
    }
    if (COMMAND_NAMES.has(firstCommandWord(trimmed)) && hasStrongCommandSignal(trimmed) && !/[.!?]$/.test(trimmed)) {
      out.push(' ')
      continue
    }
    if (looksLikeCodeLine(trimmed)) {
      out.push(' ')
      continue
    }
    out.push(line)
  }
  return out.join('\n')
}

const KNOWN_DIRS = new Set([
  'src', 'lib', 'test', 'tests', 'app', 'apps', 'docs', 'doc', 'config', 'scripts', 'script',
  'bin', 'etc', 'usr', 'var', 'tmp', 'temp', 'home', 'users', 'packages', 'node_modules',
  'dist', 'build', 'public', 'assets', 'components', 'pages', 'server', 'client', 'api',
  'routes', 'views', 'models', 'controllers', 'styles', 'css', 'js', 'ts', 'images', 'img',
  'fonts', 'data', 'logs', '.git', '.github',
])

const FILE_EXTENSION = /\.(?:[cm]?js|jsx|tsx?|json|jsonl|md|markdown|txt|py|pyc|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|rb|php|swift|css|scss|sass|less|html?|xml|ya?ml|toml|ini|cfg|conf|sh|bash|zsh|fish|ps1|bat|cmd|exe|dll|so|dylib|log|env|sql|csv|tsv|png|jpe?g|gif|svg|webp|ico|zip|tar|gz|tgz|rar|7z|pdf|docx?|xlsx?|pptx?|lock|wasm|map)$/i

function looksLikePath(token) {
  if (token === '') return false
  if (/^[A-Za-z]:[\\/]/.test(token)) return true
  if (token.startsWith('\\\\')) return true
  if (/^(?:~|\.{1,2})?(?:\/|\\)/.test(token)) return true
  if (token.includes('\\')) return true
  if (token.includes('/') && !token.includes('://')) {
    const segments = token.split('/').filter(segment => segment !== '')
    if (segments.length >= 3) return true
    const first = (segments[0] ?? '').toLowerCase()
    const last = segments[segments.length - 1] ?? ''
    if (segments.length >= 2 && KNOWN_DIRS.has(first)) return true
    if (segments.length >= 2 && FILE_EXTENSION.test(last)) return true
  }
  if (FILE_EXTENSION.test(token) && /^[\w.-]+$/.test(token)) return true
  return false
}

function stripPaths(line) {
  return line.replace(/\S+/g, (token) => {
    const core = token.replace(/^[("'[\]{<]+/, '').replace(/[)"'\]}>.,;:!?]+$/, '')
    if (core === '') return token
    return looksLikePath(core) ? ' ' : token
  })
}

/** Strip code, commands, URLs, emails, paths, HTML, and Markdown syntax. */
export function stripNonLinguistic(input) {
  let text = stripFencedBlocks(String(input))

  // Inline code spans.
  text = text.replace(/(`+)([^`]*?)\1/g, ' ')

  // HTML: script/style blocks, comments, tags, entities.
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
  text = text.replace(/<!--[\s\S]*?-->/g, ' ')
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, ' ')
  text = text.replace(/&(?:[a-z][a-z0-9]{1,10}|#\d{1,6}|#x[0-9a-f]{1,6});/gi, ' ')

  // Email addresses.
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, ' ')

  // Markdown links/images keep their visible text; reference definitions go.
  text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, ' $1 ')
  text = text.replace(/^\s{0,3}\[[^\]]*\]:\s*\S.*$/gm, ' ')

  // URLs with a scheme, mailto:, and www hosts.
  text = text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`)\]]+/gi, ' ')
  text = text.replace(/\bmailto:[^\s<>"'`)\]]+/gi, ' ')
  text = text.replace(/\bwww\.[^\s<>"'`)\]]+/gi, ' ')

  // Bare domains / host names (example.com, api.example.org/path, Node.js).
  text = text.replace(/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,24}\b(?:\/[^\s]*)?/gi, ' ')

  // Command lines and then path-like tokens on the remaining lines.
  text = stripCommandLines(text)
  text = text.split('\n').map(stripPaths).join('\n')

  // Markdown block/inline syntax.
  text = text
    .replace(/^\s{0,3}#{1,6}(?=\s|$)/gm, ' ')
    .replace(/[ \t]+#+[ \t]*$/gm, ' ')
    .replace(/^\s{0,3}(?:>\s?)+/gm, ' ')
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, ' ')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/gm, ' ')
    .replace(/[`*_~|]+/g, ' ')

  return text
}

/* -------------------------------------------------------------------------- */
/* Latin-language scoring                                                     */
/* -------------------------------------------------------------------------- */

const stopwordSet = words => new Set(words.trim().split(/\s+/))

const LATIN_STOPWORDS = {
  en: stopwordSet(`
    the be to of and a in that have i it for not on with he as you do at this but his by from
    they we say her she or an will my one all would there their what so up out if about who
    which when make can like no just know take into your good some could them see other than
    then now only come its over think also back after use two how our work first well way even
    new want because any these give day most us is are was were been has had did does should
    must may might shall please write create draft explain summarize list help need using used
    each more very much such own same both few many why where while before during without within
    through against between under above below again further once here too per via get got let put
    set run keep find tell ask answer describe provide generate include based following detail
    details short simple step steps guide text response prompt title output format
  `),
  es: stopwordSet(`
    el la los las un una unos unas de del al a en y o u que qué es son ser estar está están por
    para con sin sobre entre hasta desde como cómo cuando cuándo donde dónde quien quién quienes
    lo le les se su sus mi mis tu tus nuestro nuestra nuestros nuestras yo tú él ella ellos ellas
    nosotros nosotras usted ustedes este esta estos estas ese esa esos esas aquel aquella todo
    toda todos todas otro otra mucho mucha muchos muchas poco poca más menos muy también pero
    sino aunque porque pues si no ni ya aún todavía siempre nunca jamás ahora luego después antes
    mientras cada algún alguna ningún ninguna hacer haz escribe escribir explica explicar crea
    crear genera generar resume resumir lista listar enumera enumerar describe describir analiza
    analizar traduce traducir necesito quiero quieres puede puedes podrías favor gracias hola
    texto respuesta ejemplo ejemplos forma manera según mediante durante contra hacia además
    incluso quizás tal vez solo sólo mismo misma hay haber tiene tienen tengo tener dicho dice
    decir dar da nueva nuevo nuevos nuevas bien bueno buena mejor peor gran grande pequeño pequeña
    primera primer segundo segunda final fácil rápido rápida claro clara correcto correcta
    importante posible necesario necesaria necesita necesitas
  `),
  fr: stopwordSet(`
    le la les un une des du de au aux et ou où que qu qui quoi quel quelle quels quelles ce cet
    cette ces ça cela ceci je tu il elle on nous vous ils elles me te se lui leur leurs mon ma mes
    ton ta tes son sa ses notre nos votre vos y en à dans sur sous avec sans pour par entre vers
    chez depuis pendant avant après jusqu selon comme comment pourquoi quand lorsque si ne pas
    plus moins très trop bien mal aussi encore déjà toujours jamais souvent parfois mais donc car
    parce puisque cependant toutefois néanmoins tout toute tous toutes autre autres même mêmes
    chaque quelque quelques plusieurs aucun aucune rien personne oui non voici voilà être suis es
    est sommes êtes sont été avoir ai as a avons avez ont eu faire fais fait faisons faites font
    écris écrire explique expliquer crée créer génère générer résume résumer liste lister décris
    décrire analyse analyser traduis traduire donne donner besoin veux voulez peux pouvez pourriez
    merci bonjour texte réponse exemple exemples manière façon forme durant malgré suite sujet
    propos contenu court courte simple clair claire nouveau nouvelle premier première deuxième
    dernier dernière bon bonne meilleur possible important nécessaire facile rapide correct
    correcte français française anglais anglaise
  `),
  de: stopwordSet(`
    der die das den dem des ein eine einen einem einer eines und oder aber doch jedoch sondern
    denn weil da dass ob wenn als wie wo wer was warum wieso weshalb welcher welche welches
    welchen welchem dieser diese dieses diesen diesem jener jene jenes ich du er sie es wir ihr
    mich dich sich uns euch mir dir ihm ihnen mein meine meinen meinem meiner dein deine deinen
    deinem deiner sein seine seinen seinem seiner unser unsere unseren unserem euer eure eurem
    euren ihre ihren ihrem ihrer nicht kein keine keinen keinem keiner nichts niemand nie niemals
    immer oft manchmal wieder schon noch auch nur sogar selbst sehr mehr weniger viel viele wenige
    alle alles einige mehrere andere anderen anderer jedes jeder jede jetzt dann damals heute
    gestern morgen hier dort dabei dazu davon dafür damit dadurch deshalb deswegen trotzdem obwohl
    während bevor nachdem seit bis gegen ohne um durch für von vom zu zum zur bei beim mit nach
    aus außer über unter vor hinter neben zwischen an am auf in im ist sind war waren gewesen
    wird werden wurde wurden hat haben hatte hatten bin bist seid kann können konnte müssen muss
    sollte sollen will wollen würde würden darf dürfen mag mögen bitte schreibe schreiben erstelle
    erstellen erkläre erklären fasse zusammen zusammenfassen zusammenfassung liste auflisten
    beschreibe beschreiben analysiere analysieren übersetze übersetzen gib geben brauche brauchen
    möchte möchten danke hallo text antwort beispiel beispiele kurze kurz kurzer einfache einfach
    klare klar neuer neue neuen erster erste ersten letzter letzte gut gute guten besser möglich
    wichtig nötig schnell richtig korrekt deutsch englisch thema aufgabe folgenden folgende
    folgendes anhand bezüglich mithilfe außerdem zusätzlich insgesamt
  `),
  pt: stopwordSet(`
    o a os as um uma uns umas de do da dos das em no na nos nas ao aos à às e ou mas porém contudo
    entretanto todavia porque pois que qual quais quem quando onde como porquê para por com sem
    sobre entre até desde após antes depois durante contra perante segundo conforme mediante
    através eu tu ele ela nós vós eles elas você vocês me te se lhe lhes meu minha meus minhas teu
    tua teus tuas seu sua seus suas nosso nossa nossos nossas este esta estes estas esse essa
    esses essas aquele aquela aqueles aquelas isto isso aquilo todo toda todos todas outro outra
    outros outras muito muita muitos muitas pouco pouca mais menos também não nem já ainda sempre
    nunca jamais agora logo então enquanto cada algum alguma alguns algumas nenhum nenhuma fazer
    faça escreva escrever explique explicar crie criar gere gerar resuma resumir liste listar
    descreva descrever analise analisar traduza traduzir dê dar preciso precisamos quero queremos
    pode podem poderia favor obrigado obrigada olá texto resposta exemplo exemplos forma maneira
    assunto conteúdo curto curta simples claro clara novo nova novos novas primeiro primeira
    segundo segunda último última bom boa melhor possível importante necessário necessária fácil
    rápido correta correto português inglês seguinte seguintes além inclusive talvez apenas
    somente mesmo mesma própria próprios
  `),
  it: stopwordSet(`
    il lo la i gli le un uno una di del dello della dei degli delle a al allo alla ai agli alle
    da dal dallo dalla dai dagli dalle in nel nello nella nei negli nelle su sul sullo sulla sui
    sugli sulle con col coi per tra fra e ed o od ma però tuttavia eppure perché poiché giacché che
    chi cui quale quali quando dove come quanto quanta quanti quante io tu lui lei noi voi loro mi
    ti si ci vi me te sé mio mia miei mie tuo tua tuoi tue suo sua suoi sue nostro nostra nostri
    nostre vostro vostra vostri vostre questo questa questi queste quello quella quelli quelle ciò
    tutto tutta tutti tutte altro altra altri altre molto molta molti molte poco poca pochi poche
    più meno anche ancora già sempre mai spesso ora adesso allora mentre ogni qualche alcun alcuna
    nessun nessuna niente nulla fare fai scrivi scrivere spiega spiegare crea creare genera
    generare riassumi riassumere elenca elencare descrivi descrivere analizza analizzare traduci
    tradurre dai dare ho hai ha abbiamo avete hanno essere sono sei è siamo siete avere bisogno
    voglio vuole vorrei possiamo può puoi favore grazie ciao testo risposta esempio esempi modo
    maniera forma argomento contenuto breve corto corta semplice chiaro chiara nuovo nuova nuovi
    nuove primo prima secondo seconda ultimo ultima buono buona migliore possibile importante
    necessario necessaria facile veloce corretto corretta italiano inglese seguente seguenti
    inoltre comunque forse appena proprio stessa stesso
  `),
  nl: stopwordSet(`
    de het een en of maar want dus omdat als wanneer toen terwijl voordat nadat sinds tot over
    onder boven tussen naast achter voor tegen zonder met via van naar uit bij aan om door op in
    te er hier daar waar waarom hoe wat wie welk welke dit dat deze die ik jij je u hij zij ze wij
    we jullie mij me jou hem haar ons hen hun mijn jouw zijn haar ons onze jullie hun niet geen
    niets niemand nooit altijd vaak soms weer al nog ook alleen zelfs heel erg meer minder veel
    vele weinig alle alles enkele sommige andere anderen elk elke ieder nu dan vandaag gisteren
    morgen ben bent is zijn was waren geweest word wordt worden werd werden heb hebt heeft hebben
    had hadden kan kunt kunnen kon konden moet moeten moest zal zullen zou zouden mag mogen wil
    willen graag alsjeblieft bedankt hallo schrijf schrijven maak maken leg uitleggen vat samen
    samenvatten samenvatting lijst opsommen beschrijf beschrijven analyseer analyseren vertaal
    vertalen geef geven nodig wilt tekst antwoord voorbeeld voorbeelden korte kort eenvoudige
    eenvoudig duidelijke duidelijk nieuwe nieuw eerste tweede laatste goed goede beter mogelijk
    belangrijk makkelijk snel correct juist nederlands engels onderwerp volgende daarna daarnaast
    bovendien eigenlijk misschien natuurlijk precies ongeveer
  `),
}

const LATIN_LANGUAGES = Object.freeze(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl'])

/** Distinctive words weigh more than words shared by several languages. */
const STOPWORD_WEIGHTS = (() => {
  const weights = new Map()
  for (const language of LATIN_LANGUAGES) {
    for (const word of LATIN_STOPWORDS[language]) {
      if (weights.has(word)) continue
      let shared = 0
      for (const other of LATIN_LANGUAGES) if (LATIN_STOPWORDS[other].has(word)) shared += 1
      weights.set(word, 1 + 1 / shared)
    }
  }
  return weights
})()

function countRegex(text, regex) {
  const matches = text.match(regex)
  return matches === null ? 0 : matches.length
}

function orthographyBonuses(lower) {
  const bonus = { en: 0, es: 0, fr: 0, de: 0, pt: 0, it: 0, nl: 0 }

  // Spanish: ñ, inverted punctuation, -ción, accented vowels.
  bonus.es += 1.5 * (countRegex(lower, /ñ/g) + countRegex(lower, /[¿¡]/g))
  bonus.es += 1.2 * countRegex(lower, /\b\p{L}*ci[oó]n(?:es)?\b/gu)
  bonus.es += 0.15 * countRegex(lower, /[áíóú]/g)

  // French: œ, circumflex/trema, grave/cedilla, elisions, -eux.
  bonus.fr += 2 * countRegex(lower, /œ/g)
  bonus.fr += 0.8 * countRegex(lower, /[êëîïôûÿ]/g)
  bonus.fr += 0.4 * countRegex(lower, /[àèùç]/g)
  bonus.fr += 0.8 * countRegex(lower, /\b(?:qu|l|d|c|j|n|s|m|t)['’]\p{L}/gu)
  bonus.fr += 0.6 * countRegex(lower, /\b\p{L}+eux\b/gu)

  // German: ß, umlauts, nominalizing suffixes.
  bonus.de += 2 * countRegex(lower, /ß/g)
  bonus.de += 0.6 * countRegex(lower, /[äöü]/g)
  bonus.de += 0.3 * countRegex(lower, /\b\p{L}+(?:ung|keit|heit|schaft|chen|lich)\b/gu)

  // Portuguese: nasal vowels, -ção/-ções, cedilla.
  bonus.pt += 1.5 * (countRegex(lower, /ã/g) + countRegex(lower, /õ/g))
  bonus.pt += 1.2 * countRegex(lower, /\b\p{L}*(?:ção|ções)\b/gu)
  bonus.pt += 0.3 * countRegex(lower, /ç/g)

  // Italian: grave accents, -zione, gli.
  bonus.it += 1.2 * countRegex(lower, /ì/g)
  bonus.it += 0.6 * countRegex(lower, /ò/g)
  bonus.it += 0.2 * countRegex(lower, /[àèù]/g)
  bonus.it += 1.0 * countRegex(lower, /\b\p{L}*(?:zione|zioni)\b/gu)
  bonus.it += 0.4 * countRegex(lower, /gli/gu)

  // Dutch: ij digraph.
  bonus.nl += 0.4 * countRegex(lower, /ij/g)

  return bonus
}

function detectLatin(text, latinCount) {
  const lower = text.toLowerCase()
  const words = lower.match(/[\p{Script=Latin}]+/gu) ?? []
  const scores = {}
  for (const language of LATIN_LANGUAGES) scores[language] = 0

  for (const word of words) {
    for (const language of LATIN_LANGUAGES) {
      if (LATIN_STOPWORDS[language].has(word)) scores[language] += STOPWORD_WEIGHTS.get(word) ?? 1
    }
  }
  const bonuses = orthographyBonuses(lower)
  for (const language of LATIN_LANGUAGES) scores[language] += bonuses[language]

  let best = LATIN_LANGUAGES[0]
  let second = LATIN_LANGUAGES[1]
  for (const language of LATIN_LANGUAGES) {
    if (scores[language] > scores[best]) {
      second = best
      best = language
    } else if (language !== best && scores[language] > scores[second]) {
      second = language
    }
  }
  const topScore = scores[best]
  const margin = topScore - scores[second]

  let confidence = 'low'
  if (topScore >= 2 && margin >= 1.2) confidence = 'high'
  else if (topScore >= 1 && margin >= 0.75) confidence = 'medium'

  // Even with a clear lead, too few Latin letters cannot support a confident call.
  if (latinCount < 2) confidence = 'low'
  return makeDetection(best, confidence)
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Detect the dominant natural language of `text`.
 *
 * @param {unknown} text
 * @returns {{ code: string, name: string, confidence: 'high'|'medium'|'low' }}
 */
export function detectLanguage(text) {
  const cleaned = stripNonLinguistic(text === null || text === undefined ? '' : String(text))

  const counts = {
    latin: countRegex(cleaned, /\p{Script=Latin}/gu),
    han: countRegex(cleaned, /\p{Script=Han}/gu),
    hiragana: countRegex(cleaned, /\p{Script=Hiragana}/gu),
    katakana: countRegex(cleaned, /\p{Script=Katakana}/gu),
    hangul: countRegex(cleaned, /\p{Script=Hangul}/gu),
    cyrillic: countRegex(cleaned, /\p{Script=Cyrillic}/gu),
    arabic: countRegex(cleaned, /\p{Script=Arabic}/gu),
    devanagari: countRegex(cleaned, /\p{Script=Devanagari}/gu),
  }
  const kana = counts.hiragana + counts.katakana
  const cjk = counts.han + kana
  const total = counts.latin + cjk + counts.hangul + counts.cyrillic + counts.arabic + counts.devanagari
  if (total === 0) return { ...DEFAULT_DETECTION }

  const groups = [
    { key: 'cjk', count: cjk },
    { key: 'hangul', count: counts.hangul },
    { key: 'cyrillic', count: counts.cyrillic },
    { key: 'arabic', count: counts.arabic },
    { key: 'devanagari', count: counts.devanagari },
    { key: 'latin', count: counts.latin },
  ]
  let top = groups[0]
  for (const group of groups) if (group.count > top.count) top = group
  if (top.count === 0) return { ...DEFAULT_DETECTION }

  if (top.key === 'latin') return detectLatin(cleaned, counts.latin)

  const share = top.count / total
  let confidence = 'low'
  if (share >= 0.6 && top.count >= 3) confidence = 'high'
  else if (share >= 0.4 && top.count >= 2) confidence = 'medium'

  if (top.key === 'cjk') {
    // Han with meaningful kana is Japanese; pure Han is Chinese.
    const japanese = kana > 0 && (kana >= 2 || kana * 20 >= cjk || counts.han === 0)
    return makeDetection(japanese ? 'ja' : 'zh', confidence)
  }
  if (top.key === 'hangul') return makeDetection('ko', confidence)
  if (top.key === 'cyrillic') return makeDetection('ru', confidence)
  if (top.key === 'arabic') return makeDetection('ar', confidence)
  return makeDetection('hi', confidence)
}

function normalizeTarget(target) {
  if (target === null || target === undefined) return null
  if (typeof target === 'string') {
    const info = languageInfo(target)
    return info === null ? null : { ...info, confidence: 'high' }
  }
  if (typeof target !== 'object') return null
  const info = languageInfo(typeof target.code === 'string' ? target.code : '')
  if (info === null) return null
  const confidence = target.confidence === 'high' || target.confidence === 'medium' || target.confidence === 'low'
    ? target.confidence
    : 'low'
  return { ...info, confidence }
}

/**
 * Whether a model-written title is compatible with the body-derived target.
 * Only a confident mismatch returns `{ ok: false, confident: true }`.
 * Unknown/too-short/ambiguous titles and low-confidence targets return
 * `{ ok: true, confident: false }`.
 *
 * @param {unknown} title
 * @param {{ code: string, name?: string, confidence?: string } | string | null | undefined} target
 * @returns {{ ok: boolean, confident: boolean, detected: { code: string, name: string, confidence: string } }}
 */
export function titleMatchesLanguage(title, target) {
  const detected = detectLanguage(title)
  const normalized = normalizeTarget(target)
  if (normalized === null) return { ok: true, confident: false, detected }
  if (normalized.confidence !== 'high') return { ok: true, confident: false, detected }
  if (detected.confidence !== 'high') return { ok: true, confident: false, detected }
  if (detected.code === normalized.code) return { ok: true, confident: true, detected }
  return { ok: false, confident: true, detected }
}
