'use client'
import { useEffect, useRef } from 'react'
import type { SupportedLanguage } from '../lib/i18n'
import { planLabels } from '../lib/plan-i18n'
import { planRoutingLabels } from '../lib/plan-routing-i18n'
import type { BlockedCountryReason, RoutingRestrictions } from '../lib/routing-restrictions'

export function PlanTools({ language, canUndo, onUndo, restrictions, onChange }: {
  language: SupportedLanguage; canUndo: boolean; onUndo: () => void
  restrictions: RoutingRestrictions; onChange: (next: RoutingRestrictions) => void
}) {
  const text = planRoutingLabels(language)
  return <div role="toolbar" aria-label={text.tools} className="absolute inset-x-0 top-16 z-40 flex h-16 items-center gap-4 overflow-x-auto border-b border-gray-200 bg-white px-4 shadow-sm">
    <button type="button" onClick={onUndo} disabled={!canUndo} className="flex shrink-0 items-center gap-2 rounded border border-gray-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6" /></svg>
      {planLabels(language).undo}
    </button>
    {(['avoidUnsafe', 'avoidRestricted', 'excludeClosedBorders'] as const).map(key => {
      const checked = restrictions[key]
      const label = key === 'avoidUnsafe' ? text.unsafe : key === 'avoidRestricted' ? text.restricted : text.closedBorders
      const hint = key === 'avoidUnsafe' ? text.unsafeHint : key === 'avoidRestricted' ? text.restrictedHint : text.closedBordersHint
      return <button key={key} type="button" role="switch" aria-checked={checked} aria-label={label} title={hint}
        onClick={() => onChange({ ...restrictions, [key]: !checked })}
        className="flex shrink-0 items-center gap-2 rounded px-2 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
        <span aria-hidden="true" className={`flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 ${checked ? 'bg-blue-700' : 'bg-gray-300'}`}>
          <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
        </span>
        <span><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-gray-500">{checked ? text.excluded : text.allowed}</span></span>
      </button>
    })}
  </div>
}

export function CountryRoutingPrompt({ reason, language, onAllow, onDismiss }: {
  reason: BlockedCountryReason; language: SupportedLanguage; onAllow: () => void; onDismiss: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const text = planRoutingLabels(language)
  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
    return () => { if (element?.open) element.close() }
  }, [])
  return <dialog ref={dialog} aria-labelledby="country-routing-title" aria-describedby="country-routing-message"
    onCancel={event => { event.preventDefault(); onDismiss() }}
    className="m-auto w-[min(28rem,90vw)] rounded-lg border border-gray-200 bg-white p-6 shadow-xl backdrop:bg-black/40">
    <h2 id="country-routing-title" className="text-lg font-semibold">{text.blockedTitle}</h2>
    <p id="country-routing-message" className="mt-3 text-sm text-gray-700">{text.messages[reason]}</p>
    <div className="mt-6 flex flex-wrap justify-end gap-3">
      <button type="button" autoFocus onClick={onDismiss} className="rounded border border-gray-300 px-3 py-2 text-sm">{text.keepExcluded}</button>
      <button type="button" onClick={onAllow} className="rounded bg-blue-700 px-3 py-2 text-sm text-white">{text.allowCrossing}</button>
    </div>
  </dialog>
}
