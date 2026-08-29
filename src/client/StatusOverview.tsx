import type { ReactNode } from 'react'
import type { ChromeSettingsSnapshot } from '../settings/types.js'
import type { ChromeSettingsTranslate } from './ui-types.js'

interface StatusOverviewProps {
  readonly snapshot: ChromeSettingsSnapshot
  readonly t: ChromeSettingsTranslate
}

interface StatusCardProps {
  readonly symbol: string
  readonly title: string
  readonly status: string
  readonly tone: 'success' | 'warning' | 'error'
  readonly children: ReactNode
}

function StatusCard(props: StatusCardProps): ReactNode {
  return (
    <article className="dact-status-card" data-tone={props.tone}>
      <div className="dact-status-icon" aria-hidden="true">{props.symbol}</div>
      <div className="dact-status-copy">
        <span className="dact-status-label">{props.title}</span>
        <strong>{props.status}</strong>
        <div>{props.children}</div>
      </div>
    </article>
  )
}

function extensionState(snapshot: ChromeSettingsSnapshot, t: ChromeSettingsTranslate): {
  label: string
  tone: StatusCardProps['tone']
} {
  switch (snapshot.setup.state) {
    case 'connected': return { label: t('connected'), tone: 'success' }
    case 'blocked': return { label: t('blocked'), tone: 'error' }
    case 'update-required': return { label: t('updateRequired'), tone: 'warning' }
    case 'prepared-not-connected': return { label: t('prepared'), tone: 'warning' }
    case 'install-required': return { label: t('installRequired'), tone: 'warning' }
    case 'chrome-missing': return { label: t('installRequired'), tone: 'warning' }
    case 'platform-unsupported': return { label: t('unsupported'), tone: 'error' }
  }
}

function bridgeState(snapshot: ChromeSettingsSnapshot, t: ChromeSettingsTranslate): {
  label: string
  tone: StatusCardProps['tone']
} {
  if (snapshot.bridge.sessions.length > 0) return { label: t('connected'), tone: 'success' }
  switch (snapshot.bridge.state) {
    case 'listening': return { label: t('listening'), tone: 'warning' }
    case 'disabled': return { label: t('disabled'), tone: 'error' }
    case 'failed': return { label: t('failed'), tone: 'error' }
    case 'stopped': return { label: t('stopped'), tone: 'warning' }
    case 'starting': return { label: t('starting'), tone: 'warning' }
  }
}

/** Three independent checks: Chrome binary, extension state, and bridge reachability. */
export function StatusOverview({ snapshot, t }: StatusOverviewProps): ReactNode {
  const extension = extensionState(snapshot, t)
  const bridge = bridgeState(snapshot, t)
  const session = snapshot.bridge.sessions[0]
  return (
    <section className="dact-status-grid" aria-label={t('title')}>
      <StatusCard
        symbol="C"
        title={t('chromeTitle')}
        status={snapshot.setup.chrome ? t('detected') : snapshot.setup.state === 'platform-unsupported' ? t('unsupported') : t('missing')}
        tone={snapshot.setup.chrome ? 'success' : snapshot.setup.state === 'platform-unsupported' ? 'error' : 'warning'}
      >
        {snapshot.setup.chrome
          ? <span title={snapshot.setup.chrome.executablePath}>{snapshot.setup.chrome.channel}</span>
          : <span>—</span>}
      </StatusCard>
      <StatusCard symbol="E" title={t('extensionTitle')} status={extension.label} tone={extension.tone}>
        <span>{t('extensionVersion')}: {session?.extensionVersion ?? snapshot.setup.extensionVersion}</span>
      </StatusCard>
      <StatusCard symbol="↔" title={t('bridgeTitle')} status={bridge.label} tone={bridge.tone}>
        <span>{t('sessionCount')}: {snapshot.bridge.sessions.length}</span>
      </StatusCard>
    </section>
  )
}
