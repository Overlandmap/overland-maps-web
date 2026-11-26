import type { ReactNode } from 'react'
import type { SupportedLanguage } from '../lib/i18n'
import { compassLabels } from '../lib/compass-i18n'

interface Props {
  title: string
  category: string
  parentCategory?: string
  subtitle?: string
  language: SupportedLanguage
  onClose: () => void
  icon?: ReactNode
  status?: ReactNode
  /** Rendered right after the title, e.g. an edit button. */
  titleAction?: ReactNode
  children?: ReactNode
}

export default function DetailPanelHeader({ title, category, parentCategory, subtitle, language, onClose, icon, status, titleAction, children }: Props) {
  return (
    <header className="compass-panel-header">
      <div className="compass-between">
        <div className="compass-breadcrumb">
          {parentCategory && <>{parentCategory} &nbsp;/&nbsp; </>}
          <b>{category}</b>
        </div>
        <button type="button" onClick={onClose} aria-label={compassLabels(language).closePanel} className="compass-iconbutton">
          ×
        </button>
      </div>
      <div className="compass-title-row">
        {icon}
        <h1>{title}</h1>
        {titleAction}
      </div>
      {subtitle && <div className="compass-subtitle">{subtitle}</div>}
      {status && <div className="compass-panel-status">{status}</div>}
      {children}
    </header>
  )
}
