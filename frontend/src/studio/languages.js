const KEY = 'studio.dictation'

// Browsers don't say which languages they can hear, so this follows the Google and Apple lists.
// The first region listed is the fallback for its language.
const TAGS = `
  af-ZA sq-AL am-ET ar-EG ar-DZ ar-IQ ar-JO ar-LB ar-MA ar-SA ar-AE hy-AM az-AZ eu-ES bn-BD bn-IN bs-BA bg-BG my-MM
  ca-ES zh-CN zh-TW zh-HK hr-HR cs-CZ da-DK nl-NL nl-BE en-US en-AU en-CA en-GB en-IN en-IE en-KE en-NG en-NZ en-PH
  en-SG en-ZA et-EE fil-PH fi-FI fr-FR fr-BE fr-CA fr-CH gl-ES ka-GE de-DE de-AT de-CH el-GR gu-IN he-IL hi-IN hu-HU
  is-IS id-ID it-IT it-CH ja-JP jv-ID kn-IN kk-KZ km-KH ko-KR lo-LA lv-LV lt-LT mk-MK ms-MY ml-IN mr-IN mn-MN ne-NP
  nb-NO fa-IR pl-PL pt-BR pt-PT pa-IN ro-RO ru-RU sr-RS si-LK sk-SK sl-SI es-ES es-AR es-CL es-CO es-MX es-PE es-US
  su-ID sw-KE sw-TZ sv-SE ta-IN ta-LK te-IN th-TH tr-TR uk-UA ur-PK ur-IN uz-UZ vi-VN zu-ZA
`.trim().split(/\s+/)

const SPOKEN_CHINESE = {
  'zh-CN': 'Chinese, Mandarin (China)',
  'zh-TW': 'Chinese, Mandarin (Taiwan)',
  'zh-HK': 'Chinese, Cantonese (Hong Kong)',
}

const languageOf = (tag) => tag.split('-')[0]

function closest(tag) {
  const { language, region } = new Intl.Locale(tag).maximize()
  const exact = `${language}-${region}`
  return TAGS.includes(exact) ? exact : TAGS.find((known) => languageOf(known) === language)
}

const own = [...new Set(navigator.languages.map(closest).filter(Boolean))]

const names = new Intl.DisplayNames(['en'], { type: 'language', languageDisplay: 'standard' })

export function languageName(tag) {
  const regional = TAGS.filter((other) => languageOf(other) === languageOf(tag)).length > 1
  return SPOKEN_CHINESE[tag] ?? names.of(regional ? tag : languageOf(tag))
}

const named = (tags) => tags.map((tag) => ({ tag, name: languageName(tag) }))

export const OWN_LANGUAGES = named(own)
export const OTHER_LANGUAGES = named(TAGS.filter((tag) => !own.includes(tag)))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'))

export function loadLanguage() {
  try {
    const saved = localStorage.getItem(KEY)
    if (TAGS.includes(saved)) return saved
  } catch {
    // Same as nothing saved.
  }
  return own[0] ?? 'en-US'
}

export function saveLanguage(tag) {
  try {
    localStorage.setItem(KEY, tag)
  } catch {
    // The choice still applies until reload.
  }
}
