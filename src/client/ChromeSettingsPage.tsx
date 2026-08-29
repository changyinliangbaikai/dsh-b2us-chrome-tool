import { useEffect, useState, type ReactNode } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChromeSettingsSnapshot } from '../settings/types.js'
import { InstallGuide } from './InstallGuide.js'
import { PairingCard } from './PairingCard.js'
import { StatusOverview } from './StatusOverview.js'

export interface ChromeSettingsPageInjected {
  readonly downloadUrl: string
  readonly loadStatus: (signal: AbortSignal) => Promise<ChromeSettingsSnapshot>
  readonly copyText: (value: string) => Promise<void>
}

export type ChromeSettingsPageProps =
  PropsRuntime<'settings.plugins.tab'>
  & PropsLocale<'settings.autoChrome'>
  & InjectFace<ChromeSettingsPageInjected>

interface PageState {
  loading: boolean
  snapshot?: ChromeSettingsSnapshot
  error?: string | undefined
}

function preparedPath(snapshot: ChromeSettingsSnapshot): string | undefined {
  return snapshot.setup.state === 'prepared-not-connected'
    || snapshot.setup.state === 'update-required'
    || snapshot.setup.state === 'connected'
    ? snapshot.setup.installPath
    : undefined
}

/** Read-only installation and pairing page contributed to Settings > Plugins. */
export function ChromeSettingsPage(props: ChromeSettingsPageProps): ReactNode {
  const { copyText, downloadUrl, loadStatus, t } = props
  const [request, setRequest] = useState(0)
  const [state, setState] = useState<PageState>({ loading: true })

  useEffect(() => {
    const controller = new AbortController()
    setState(current => ({ ...current, loading: true, error: undefined }))
    void loadStatus(controller.signal).then(snapshot => {
      setState({ loading: false, snapshot })
    }, error => {
      if (controller.signal.aborted) return
      setState({ loading: false, error: error instanceof Error ? error.message : String(error) })
    })
    return () => { controller.abort() }
  }, [loadStatus, request])

  return (
    <div className="dact-page">
      <header className="dact-header">
        <div>
          <span className="dact-eyebrow">DSH AUTO CHROME TOOL</span>
          <h2>{t('title')}</h2>
          <p>{t('subtitle')}</p>
        </div>
        <button
          className="dact-button dact-button-secondary"
          type="button"
          disabled={state.loading}
          onClick={() => { setRequest(value => value + 1) }}
        >
          <span aria-hidden="true">↻</span> {state.loading ? t('refreshing') : t('refresh')}
        </button>
      </header>

      {state.error ? (
        <div className="dact-load-error" role="alert">
          <strong>{t('loadError')}</strong>
          <span>{state.error}</span>
        </div>
      ) : null}

      {state.snapshot ? (
        <>
          <StatusOverview snapshot={state.snapshot} t={t} />
          <section className="dact-panel dact-download">
            <div className="dact-section-heading">
              <div className="dact-step-mark" aria-hidden="true">1</div>
              <div>
                <h3>{t('downloadTitle')}</h3>
                <p>{t('downloadBody')}</p>
              </div>
            </div>
            <div className="dact-download-actions">
              <a className="dact-button dact-button-primary" href={downloadUrl} download>
                <span aria-hidden="true">↓</span> {t('downloadButton')}
              </a>
              {!state.snapshot.setup.chrome ? (
                <a className="dact-text-link" href="https://www.google.com/chrome/" target="_blank" rel="noreferrer">
                  {t('chromeDownload')} ↗
                </a>
              ) : null}
            </div>
          </section>
          <PairingCard
            pairing={state.snapshot.pairing}
            preparedPath={preparedPath(state.snapshot)}
            copyText={copyText}
            t={t}
          />
          <p className="dact-connection-hint" data-connected={state.snapshot.bridge.sessions.length > 0}>
            <span aria-hidden="true">{state.snapshot.bridge.sessions.length > 0 ? '✓' : 'i'}</span>
            {state.snapshot.bridge.sessions.length > 0 ? t('connectedHint') : t('waitingHint')}
          </p>
          <InstallGuide t={t} />
        </>
      ) : state.loading ? <div className="dact-skeleton" aria-label={t('refreshing')} /> : null}
    </div>
  )
}
