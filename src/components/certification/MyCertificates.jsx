import { useEffect, useRef, useState } from 'react'
import { Award, Lock } from 'lucide-react'
import { Link } from 'react-router-dom'
import { CERTIFICATION_TRACKS, fetchMyCertificates } from '../../services/certification/certificateService'
import { buildVerificationUrl, renderCustomCertificateSvg } from '../../utils/certificateSvgUtils'
import CertificateModal from './CertificateModal'
import SvgCertificate from './SvgCertificate'

const issueDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

function CertificateThumbnail({ certificate }) {
  const title = certificate.trackTitle
  let artwork

  if (certificate.customSvg) {
    const svg = renderCustomCertificateSvg(certificate.customSvg, {
      studentName: certificate.recipientName,
      schoolName: certificate.recipientSchool,
      certTitle: title,
      issuerName: certificate.issuerName,
      description: certificate.description,
      accentColor: certificate.accentColor,
      date: issueDateFormat.format(new Date(certificate.issuedAt)),
      serialNo: certificate.certId,
      verificationUrl: buildVerificationUrl(certificate.certId),
    })
    artwork = <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} alt="" loading="lazy" />
  } else {
    artwork = (
      <SvgCertificate
        thumbnail
        recipientName={certificate.recipientName}
        recipientSchool={certificate.recipientSchool}
        trackTitle={title}
        certId={certificate.certId}
        totalLabs={certificate.totalProjectsRequired}
        issueDate={new Date(certificate.issuedAt)}
        issuerName={certificate.issuerName}
        isCommunity={certificate.trackCode === 'COMM'}
      />
    )
  }

  return (
    <div className="profile-certificates__thumbnail" aria-hidden="true">
      {artwork}
    </div>
  )
}

export default function MyCertificates({ user, onBack }) {
  const ownerId = user?._id || user?.id || user?.email
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const headingRef = useRef(null)

  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!ownerId) return
    const controller = new AbortController()

    fetchMyCertificates(controller.signal)
      .then(certificates => {
        if (!controller.signal.aborted) setResult({ ownerId, attempt, certificates })
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ ownerId, attempt, error: true })
      })

    return () => controller.abort()
  }, [ownerId, attempt])

  if (!ownerId) return null

  const current = result?.ownerId === ownerId && result.attempt === attempt ? result : null
  const activeCertificate = selected?.ownerId === ownerId ? selected.certificate : null

  return (
    <section className="student-profile-panel student-profile-panel--recent" aria-label="My Certificates">
      <header className="student-profile-panel__header student-profile-panel__header--row">
        <h3 ref={headingRef} tabIndex={-1}><Award size={16} aria-hidden="true" /> My Certificates</h3>
        <button className="teacher-section-link" type="button" onClick={onBack}>Back to profile</button>
      </header>

      <h4>Earned certificates</h4>
      {!current && <p role="status">Loading your certificates…</p>}
      {current?.error && (
        <p role="alert">
          Couldn’t load your certificates.{' '}
          <button className="teacher-section-link" type="button" onClick={() => setAttempt(value => value + 1)}>
            Try again
          </button>
        </p>
      )}
      {current?.certificates?.length === 0 && <p>You haven’t earned any certificates yet.</p>}
      {current?.certificates?.length > 0 && (
        <ul className="profile-certificates">
          {current.certificates.map(certificate => (
            <li key={certificate.certId} className="student-profile-class student-profile-class--empty">
              <CertificateThumbnail certificate={certificate} />
              <strong>{certificate.trackTitle}</strong>
              {certificate.issuedAt && (
                <small>Issued {issueDateFormat.format(new Date(certificate.issuedAt))}</small>
              )}
              <small>{certificate.certId}</small>
              <div className="profile-certificates__actions">
                <button
                  className="teacher-section-link"
                  type="button"
                  onClick={() => setSelected({ ownerId, certificate })}
                >
                  View certificate
                </button>
                <Link className="teacher-section-link" to={`/verify/${encodeURIComponent(certificate.certId)}`}>
                  Verify
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      {current?.certificates && (
        <section className="profile-certificates__official" aria-label="Official certificates">
          <h4>Official certificates</h4>
          <ul className="profile-certificates">
            {CERTIFICATION_TRACKS.map(track => {
              const earned = current.certificates.find(certificate => certificate.trackCode === track.codePrefix)
              return (
                <li key={track.id} className="student-profile-class student-profile-class--empty profile-certificates__official-card">
                  {earned ? (
                    <CertificateThumbnail certificate={earned} />
                  ) : (
                    <div className="profile-certificates__lock"><Lock size={16} aria-hidden="true" /></div>
                  )}
                  <strong>{track.title}</strong>
                  <small>{earned ? 'Earned' : track.status === 'roadmap' ? 'Locked · Coming soon' : 'Locked'}</small>
                  {earned && (
                    <button
                      className="teacher-section-link"
                      type="button"
                      onClick={() => setSelected({ ownerId, certificate: earned })}
                    >
                      View certificate
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {activeCertificate && (
        <CertificateModal
          isOpen
          onClose={() => setSelected(null)}
          verifiedCertificate={activeCertificate}
        />
      )}
    </section>
  )
}
