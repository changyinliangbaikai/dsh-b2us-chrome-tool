import { useState, type ReactNode } from 'react'
import type { ChromePairingConfiguration } from '../settings/types.js'
import type { ChromeSettingsTranslate } from './ui-types.js'

interface PairingCardProps {
  readonly pairing: ChromePairingConfiguration
  readonly preparedPath?: string | undefined
  readonly copyText: (value: string) => Promise<void>
  readonly t: ChromeSettingsTranslate
}

interface CopyFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly secret?: boolean
  readonly reveal?: boolean
  readonly copied: string | undefined
  readonly t: ChromeSettingsTranslate
  readonly onCopy: (id: string, value: string) => void
  readonly onReveal?: () => void
}

function CopyField(props: CopyFieldProps): ReactNode {
  return (
    <div className="dact-copy-field">
      <span>{props.label}</span>
      <div>
        <input
          aria-label={props.label}
          readOnly
          spellCheck={false}
          type={props.secret && !props.reveal ? 'password' : 'text'}
          value={props.value}
        />
        {props.secret ? (
          <button type="button" onClick={props.onReveal}>
            {props.reveal ? props.t('hide') : props.t('show')}
          </button>
        ) : null}
        <button type="button" onClick={() => { props.onCopy(props.id, props.value) }}>
          {props.copied === props.id ? props.t('copied') : props.t('copy')}
        </button>
      </div>
    </div>
  )
}

/** Copy-ready bridge address and secret for the separately installed extension. */
export function PairingCard(props: PairingCardProps): ReactNode {
  const { pairing, preparedPath, copyText, t } = props
  const [revealed, setRevealed] = useState(false)
  const [copied, setCopied] = useState<string>()
  const [copyFailed, setCopyFailed] = useState(false)
  const copy = (id: string, value: string): void => {
    void copyText(value).then(() => {
      setCopied(id)
      setCopyFailed(false)
    }, () => {
      setCopied(undefined)
      setCopyFailed(true)
    })
  }
  return (
    <section className="dact-panel dact-pairing">
      <div className="dact-section-heading">
        <div className="dact-step-mark" aria-hidden="true">2</div>
        <div>
          <h3>{t('pairingTitle')}</h3>
          <p>{t('pairingBody')}</p>
        </div>
      </div>
      <div className="dact-copy-grid">
        <CopyField id="host" label={t('host')} value={pairing.host} copied={copied} t={t} onCopy={copy} />
        <CopyField id="port" label={t('port')} value={String(pairing.port)} copied={copied} t={t} onCopy={copy} />
        {pairing.enabled && pairing.token ? (
          <CopyField
            id="token"
            label={t('token')}
            value={pairing.token}
            secret
            reveal={revealed}
            copied={copied}
            t={t}
            onCopy={copy}
            onReveal={() => { setRevealed(value => !value) }}
          />
        ) : <div className="dact-warning" role="alert">{t('tokenMissing')}</div>}
      </div>
      {copyFailed ? <p className="dact-inline-error" role="alert">{t('copyFailed')}</p> : null}
      {preparedPath ? (
        <div className="dact-prepared-path">
          <span>{t('preparedPath')}</span>
          <code>{preparedPath}</code>
        </div>
      ) : null}
    </section>
  )
}
