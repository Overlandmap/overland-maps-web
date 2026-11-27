import { getTranslatedLabel, type SupportedLanguage } from './i18n'

/** Border-post statuses differ from the statuses of border lines. */
export function getBorderPostStatus(value: number | string | null | undefined, language: SupportedLanguage) {
  const status = value === null || value === undefined || value === '' ? -1 : Number(value)
  switch (status) {
    case 0: return { label: getTranslatedLabel('closed', language), color: 'bg-red-100 text-red-800' }
    case 1: return { label: getTranslatedLabel('bilateral', language), color: 'bg-orange-100 text-orange-800' }
    case 2: return { label: getTranslatedLabel('open', language), color: 'bg-green-100 text-green-800' }
    case 3: return { label: getTranslatedLabel('restricted', language), color: 'bg-yellow-100 text-yellow-800' }
    case 4: return { label: getTranslatedLabel('temp_closed', language), color: 'bg-red-100 text-red-800' }
    default: return { label: getTranslatedLabel('unknown', language), color: 'bg-gray-100 text-gray-800' }
  }
}
