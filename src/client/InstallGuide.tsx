import type { ReactNode } from 'react'
import type { ChromeSettingsTranslate } from './ui-types.js'

interface InstallGuideProps {
  readonly t: ChromeSettingsTranslate
}

const STEPS = [
  ['step1Title', 'step1Body'],
  ['step2Title', 'step2Body'],
  ['step3Title', 'step3Body'],
  ['step4Title', 'step4Body'],
] as const

/** Chrome-owned confirmation and pairing instructions. */
export function InstallGuide({ t }: InstallGuideProps): ReactNode {
  return (
    <section className="dact-guide">
      <h3>{t('guideTitle')}</h3>
      <ol>
        {STEPS.map(([title, body], index) => (
          <li key={title}>
            <span aria-hidden="true">{index + 1}</span>
            <div>
              <strong>{t(title)}</strong>
              <p>{t(body)}</p>
            </div>
          </li>
        ))}
      </ol>
      <aside>{t('securityNote')}</aside>
    </section>
  )
}
