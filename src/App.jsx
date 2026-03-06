import React, { useState, useEffect, useRef, useCallback } from 'react'
import janPhoto from './assets/app-icon.png'

const isElectron = !!window.electronAPI

// ============ WAV ENCODING ============
function encodeWAV(samples, sampleRate) {
  const numSamples = samples.length
  const buffer = new ArrayBuffer(44 + numSamples * 2)
  const view = new DataView(buffer)

  function writeStr(offset, string) {
    for (let i = 0; i < string.length; i++) {
      view.setUint8(offset + i, string.charCodeAt(i))
    }
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + numSamples * 2, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)      // PCM format chunk size
  view.setUint16(20, 1, true)       // PCM format
  view.setUint16(22, 1, true)       // Mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true)       // block align
  view.setUint16(34, 16, true)      // 16-bit
  writeStr(36, 'data')
  view.setUint32(40, numSamples * 2, true)

  let offset = 44
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true)
    offset += 2
  }

  return buffer
}

// ============ GOOGLE CALENDAR CONFIG ============
const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email'

function getStoredGoogleClientId() {
  return localStorage.getItem('yapperino_google_client_id') || ''
}

function getStoredGoogleToken() {
  try {
    const stored = JSON.parse(localStorage.getItem('yapperino_google_token') || 'null')
    if (stored && stored.accessToken && stored.expiresAt > Date.now()) {
      return stored
    }
  } catch {}
  return null
}

function storeGoogleToken(accessToken, expiresIn) {
  localStorage.setItem('yapperino_google_token', JSON.stringify({
    accessToken,
    expiresAt: Date.now() + expiresIn * 1000,
  }))
}

function clearGoogleToken() {
  localStorage.removeItem('yapperino_google_token')
}

function openGoogleAuthPopup(clientId) {
  const redirectUri = window.location.origin + '/oauth-callback.html'
  const url = `https://accounts.google.com/o/oauth2/v2/auth?` +
    `client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=token` +
    `&scope=${encodeURIComponent(GOOGLE_SCOPES)}` +
    `&prompt=consent`

  return window.open(url, 'yapperino-google-auth', 'width=500,height=700,left=200,top=100')
}

async function fetchGoogleCalendarEvents(accessToken) {
  const now = new Date().toISOString()
  const later = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString()

  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?` +
    `timeMin=${encodeURIComponent(now)}&` +
    `timeMax=${encodeURIComponent(later)}&` +
    `singleEvents=true&` +
    `orderBy=startTime&` +
    `maxResults=10`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  )

  if (!res.ok) {
    if (res.status === 401) {
      clearGoogleToken()
      throw new Error('Token expired')
    }
    throw new Error('Failed to fetch events')
  }

  const data = await res.json()
  return (data.items || []).map(event => ({
    id: event.id,
    title: event.summary || 'Untitled Event',
    start: event.start?.dateTime || event.start?.date,
    end: event.end?.dateTime || event.end?.date,
    attendees: (event.attendees || []).length,
    meetingLink: event.hangoutLink || extractMeetingLink(event),
    hasVideoCall: !!(event.hangoutLink || event.conferenceData),
  }))
}

async function fetchGoogleProfile(accessToken) {
  const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) return null
  return res.json()
}

function extractMeetingLink(event) {
  const text = `${event.description || ''} ${event.location || ''}`
  const patterns = [
    /https:\/\/[\w.-]*zoom\.us\/j\/\S+/i,
    /https:\/\/meet\.google\.com\/\S+/i,
    /https:\/\/teams\.microsoft\.com\/\S+/i,
  ]
  for (const p of patterns) {
    const match = text.match(p)
    if (match) return match[0]
  }
  return null
}

// ============ SETTINGS HELPERS ============
function getLangdockKey() {
  return localStorage.getItem('yapperino_langdock_key') || ''
}
function setLangdockKey(key) {
  localStorage.setItem('yapperino_langdock_key', key)
}
function getRefineEnabled() {
  return localStorage.getItem('yapperino_refine') !== 'false' // default true
}
function setRefineEnabled(val) {
  localStorage.setItem('yapperino_refine', val ? 'true' : 'false')
}

// ============ TEMPLATES ============
const TEMPLATES = {
  blank: { name: 'Blank Note', sections: ['Notes'] },
  meeting: { name: 'Meeting Notes', sections: ['Key Decisions', 'Action Items', 'Summary'] },
  oneOnOne: { name: '1:1 Meeting', sections: ['Discussion Topics', 'Feedback', 'Action Items', 'Follow-ups'] },
  discovery: { name: 'Customer Discovery', sections: ['Pain Points', 'Needs', 'Key Quotes', 'Next Steps'] },
  sprint: { name: 'Sprint Planning', sections: ['Sprint Goals', 'Priorities', 'Assignments', 'Blockers'] },
}

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

function formatDate(ts) {
  return new Date(ts).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}

function formatDuration(seconds) {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

function formatEventTime(dateStr) {
  return new Date(dateStr).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

function isEventStartingSoon(event) {
  const start = new Date(event.start).getTime()
  const diff = start - Date.now()
  return diff >= -60000 && diff <= 120000
}

function loadMeetings() {
  try {
    return JSON.parse(localStorage.getItem('yapperino_meetings') || '[]')
  } catch { return [] }
}

function saveMeetings(meetings) {
  localStorage.setItem('yapperino_meetings', JSON.stringify(meetings))
}

// AI summary generation (mock fallback for web mode)
function generateMockSummary(transcript, notes, sections) {
  const lines = transcript.filter(t => t.text.trim())
  if (lines.length === 0) return null

  const allText = lines.map(t => t.text).join('. ')
  const sentences = allText.split(/[.!?]+/).filter(s => s.trim().length > 5)

  const result = {}
  sections.forEach(section => {
    const key = section.toLowerCase()
    if (key.includes('summary') || key.includes('notes')) {
      result[section] = sentences.length > 0
        ? sentences.slice(0, Math.min(3, sentences.length)).map(s => s.trim()).join('. ') + '.'
        : 'No substantial content to summarize.'
    } else if (key.includes('action') || key.includes('follow') || key.includes('next')) {
      const actionWords = lines.filter(l =>
        /\b(need|should|must|will|todo|action|follow|schedule|send|create|update|review|assign|complete)\b/i.test(l.text)
      )
      result[section] = actionWords.length > 0
        ? actionWords.slice(0, 4).map(a => a.text.trim()).join('\n')
        : 'No action items detected.'
    } else if (key.includes('decision') || key.includes('key')) {
      result[section] = sentences.length > 1
        ? sentences.slice(0, 2).map(s => s.trim()).join('\n')
        : 'No key decisions captured.'
    } else {
      result[section] = sentences.length > 0
        ? sentences.slice(0, 2).map(s => s.trim()).join('\n')
        : `No ${section.toLowerCase()} detected.`
    }
  })

  return result
}

// ============ COMPONENTS ============

function TitleBar() {
  if (!isElectron) return null

  return (
    <div className="title-bar">
      <div className="title-bar-drag" />
    </div>
  )
}

function GoogleSetupModal({ onSave, onClose }) {
  const [clientId, setClientId] = useState(getStoredGoogleClientId())

  const handleSave = () => {
    const trimmed = clientId.trim()
    if (!trimmed) return
    localStorage.setItem('yapperino_google_client_id', trimmed)
    onSave(trimmed)
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Connect Google Calendar</h3>
          <button className="modal-close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="modal-body">
          <p className="modal-desc">
            One-time setup: Google requires an OAuth Client ID so Yapperino can read your calendar.
            <br /><br />
            <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Open Google Cloud Console</a> &rarr; Create OAuth Client ID (Web app) &rarr; enable Calendar API &rarr; paste ID below.
            <br />
            Redirect URI: <code>{window.location.origin}/oauth-callback.html</code>
          </p>
          <label className="setup-label">
            Client ID
            <input
              type="text"
              className="setup-input"
              value={clientId}
              onChange={e => setClientId(e.target.value)}
              placeholder="xxxxxxxxx.apps.googleusercontent.com"
              autoFocus
            />
          </label>
        </div>
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={handleSave} disabled={!clientId.trim()}>
            Save & Connect
          </button>
        </div>
      </div>
    </div>
  )
}

function SettingsModal({ onClose, whisperInstalled }) {
  const [apiKey, setApiKey] = useState(getLangdockKey())
  const [refine, setRefine] = useState(getRefineEnabled())
  const [showKey, setShowKey] = useState(false)

  const handleSave = () => {
    setLangdockKey(apiKey.trim())
    setRefineEnabled(refine)
    onClose()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Settings</h3>
          <button className="modal-close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="modal-body">
          {/* Whisper Status */}
          <div className="settings-section">
            <div className="settings-section-label">Transcription Engine</div>
            <div className={`settings-status ${whisperInstalled ? 'ok' : 'warn'}`}>
              <div className={`status-dot ${whisperInstalled ? 'green' : 'orange'}`} />
              {whisperInstalled
                ? 'whisper.cpp installed (via Whisperino)'
                : 'whisper.cpp not found — install Whisperino first'}
            </div>
            {!whisperInstalled && (
              <p className="settings-hint">
                Yapperino uses whisper.cpp from{' '}
                <a href="https://github.com/jpluer/whisperino" target="_blank" rel="noopener">Whisperino</a>
                {' '}for local transcription. Install it first, then restart Yapperino.
              </p>
            )}
          </div>

          {/* Langdock API Key */}
          <div className="settings-section">
            <div className="settings-section-label">Langdock API Key</div>
            <p className="settings-hint">
              Used for AI-powered transcription cleanup and meeting summaries.
              Get your key from{' '}
              <a href="https://app.langdock.com/settings/api-keys" target="_blank" rel="noopener">Langdock Settings</a>.
            </p>
            <div className="settings-key-input">
              <input
                type={showKey ? 'text' : 'password'}
                className="setup-input"
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
              <button
                className="btn-show-key"
                onClick={() => setShowKey(!showKey)}
                type="button"
              >
                {showKey ? (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          {/* LLM Refinement Toggle */}
          <div className="settings-section">
            <label className="settings-toggle">
              <input
                type="checkbox"
                checked={refine}
                onChange={e => setRefine(e.target.checked)}
              />
              <span className="toggle-label">
                LLM Refinement
                <span className="toggle-desc">Clean up transcription with AI (removes filler words, fixes punctuation)</span>
              </span>
            </label>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={handleSave}>Save</button>
        </div>
      </div>
    </div>
  )
}

function MeetingPopup({ event, onStartMeeting, onDismiss }) {
  return (
    <div className="meeting-popup">
      <div className="meeting-popup-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#4d65ff" strokeWidth="2" strokeLinecap="round">
          <rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      </div>
      <div className="meeting-popup-content">
        <div className="meeting-popup-label">Meeting starting now</div>
        <div className="meeting-popup-title">{event.title}</div>
        <div className="meeting-popup-time">{formatEventTime(event.start)}</div>
      </div>
      <div className="meeting-popup-actions">
        <button className="btn-primary btn-sm" onClick={() => onStartMeeting(event)}>
          Start Recording
        </button>
        <button className="btn-ghost btn-sm" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  )
}

function Sidebar({ meetings, activeMeetingId, onSelect, onNew, onDelete, googleUser, calendarEvents, onConnectGoogle, onDisconnectGoogle, onOpenSettings }) {
  const [showTemplates, setShowTemplates] = useState(false)

  return (
    <div className="sidebar">
      <div className="sidebar-header">
        <div className="sidebar-logo">
          <img src={janPhoto} alt="Yapperino" className="sidebar-avatar" />
          <span className="sidebar-title">Yapperino</span>
        </div>
        <button className="btn-settings" onClick={onOpenSettings} title="Settings">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      <div className="sidebar-new-wrap">
        <button className="btn-new-meeting" onClick={() => setShowTemplates(!showTemplates)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
            <line x1="8" y1="3" x2="8" y2="13" /><line x1="3" y1="8" x2="13" y2="8" />
          </svg>
          New meeting
        </button>
        {showTemplates && (
          <div className="template-dropdown">
            {Object.entries(TEMPLATES).map(([key, tmpl]) => (
              <button key={key} className="template-option" onClick={() => { onNew(key); setShowTemplates(false) }}>
                {tmpl.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Upcoming Calendar Events */}
      {calendarEvents.length > 0 && (
        <div className="sidebar-upcoming">
          <div className="sidebar-section-label">Upcoming</div>
          {calendarEvents.map(evt => (
            <div key={evt.id} className="sidebar-event" onClick={() => onNew('meeting', evt.title)}>
              <div className={`event-dot ${isEventStartingSoon(evt) ? 'live' : ''}`} />
              <div className="event-details">
                <div className="event-title">{evt.title}</div>
                <div className="event-time">
                  {formatEventTime(evt.start)}
                  {evt.hasVideoCall && <span className="event-video-badge">Video</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="sidebar-list">
        {meetings.length === 0 && (
          <div className="sidebar-empty">No meetings yet. Start a new one!</div>
        )}
        {meetings.map(m => (
          <div
            key={m.id}
            className={`sidebar-item ${m.id === activeMeetingId ? 'active' : ''}`}
            onClick={() => onSelect(m.id)}
          >
            <div className="sidebar-item-title">{m.title || 'Untitled Meeting'}</div>
            <div className="sidebar-item-meta">
              {new Date(m.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
              {m.duration > 0 && ` \u00b7 ${formatDuration(m.duration)}`}
            </div>
            <button className="sidebar-item-delete" onClick={(e) => { e.stopPropagation(); onDelete(m.id) }} title="Delete">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        ))}
      </div>

      {/* Google Account Footer */}
      <div className="sidebar-footer">
        {googleUser ? (
          <div className="google-account">
            <div className="google-account-info">
              {googleUser.picture && <img src={googleUser.picture} alt="" className="google-avatar" />}
              <div className="google-account-text">
                <div className="google-account-name">{googleUser.name}</div>
                <div className="google-account-email">{googleUser.email}</div>
              </div>
            </div>
            <button className="btn-google-disconnect" onClick={onDisconnectGoogle} title="Disconnect">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><polyline points="16 17 21 12 16 7" /><line x1="21" y1="12" x2="9" y2="12" />
              </svg>
            </button>
          </div>
        ) : (
          <button className="btn-google-connect" onClick={onConnectGoogle}>
            <svg width="18" height="18" viewBox="0 0 18 18">
              <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" />
              <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.26c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z" />
              <path fill="#FBBC05" d="M3.964 10.71c-.18-.54-.282-1.117-.282-1.71s.102-1.17.282-1.71V4.958H.957A8.997 8.997 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" />
              <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z" />
            </svg>
            Sign in with Google
          </button>
        )}
      </div>
    </div>
  )
}

function TranscriptPanel({ transcript, isRecording, isTranscribing, micError }) {
  const bottomRef = useRef(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [transcript])

  return (
    <div className="panel transcript-panel">
      <div className="panel-header">
        <h3>Transcript</h3>
        <div className="transcript-badges">
          {isRecording && <span className="recording-badge">Live</span>}
          {isTranscribing && <span className="transcribing-badge">Transcribing...</span>}
        </div>
      </div>
      <div className="panel-body transcript-body">
        {micError && (
          <div className="mic-error">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2" strokeLinecap="round">
              <circle cx="12" cy="12" r="10" /><line x1="15" y1="9" x2="9" y2="15" /><line x1="9" y1="9" x2="15" y2="15" />
            </svg>
            {micError}
          </div>
        )}
        {transcript.length === 0 && !micError && (
          <div className="panel-empty">
            {isRecording
              ? (isTranscribing
                ? 'Processing audio with whisper.cpp...'
                : 'Listening... Transcription appears every ~10 seconds.')
              : 'Hit record to start capturing your meeting.'}
          </div>
        )}
        {transcript.map((entry, i) => (
          <div key={i} className="transcript-entry">
            <span className="transcript-time">{formatDuration(entry.time)}</span>
            <span className="transcript-text">{entry.text}</span>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

function NotesEditor({ notes, onChange }) {
  return (
    <div className="panel notes-panel">
      <div className="panel-header">
        <h3>Your Notes</h3>
      </div>
      <div className="panel-body">
        <textarea
          className="notes-textarea"
          value={notes}
          onChange={e => onChange(e.target.value)}
          placeholder="Type your notes here while the meeting is running..."
        />
      </div>
    </div>
  )
}

function AISummaryPanel({ summary, sections, isGenerating, onGenerate, hasTranscript }) {
  return (
    <div className="panel summary-panel">
      <div className="panel-header">
        <h3>AI Summary</h3>
        <button
          className="btn-generate"
          onClick={onGenerate}
          disabled={isGenerating || !hasTranscript}
        >
          {isGenerating ? 'Generating...' : 'Generate'}
        </button>
      </div>
      <div className="panel-body">
        {!summary && !isGenerating && (
          <div className="panel-empty">
            {hasTranscript
              ? 'Click "Generate" to create an AI summary from your transcript.'
              : 'Record a meeting first, then generate a summary.'}
          </div>
        )}
        {isGenerating && (
          <div className="generating-indicator">
            <div className="spinner" />
            <span>Analyzing your yapping...</span>
          </div>
        )}
        {summary && !isGenerating && (
          <div className="summary-sections">
            {sections.map(section => (
              <div key={section} className="summary-section">
                <h4>{section}</h4>
                <div className="summary-content">
                  {(summary[section] || '').split('\n').map((line, i) => (
                    <p key={i}>{line}</p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function RecordingBar({ isRecording, duration, onStart, onStop, showMashallah, onGenerateFromMashallah, onDismissMashallah }) {
  return (
    <div className={`recording-bar ${isRecording ? 'active' : ''}`}>
      {showMashallah ? (
        <div className="mashallah-bar">
          <div className="mashallah-text">
            <span className="mashallah-emoji">&#9995;</span>
            <span><strong>Mashallah!</strong> You are done.</span>
          </div>
          <div className="mashallah-actions">
            <button className="btn-generate-mashallah" onClick={onGenerateFromMashallah}>
              Generate Notes
            </button>
            <button className="btn-dismiss-mashallah" onClick={onDismissMashallah}>
              Maybe later
            </button>
          </div>
        </div>
      ) : !isRecording ? (
        <button className="btn-record" onClick={onStart}>
          <div className="record-dot" />
          Start Recording
        </button>
      ) : (
        <>
          <div className="recording-status">
            <div className="record-dot pulse" />
            <span className="recording-time">{formatDuration(duration)}</span>
            <span className="recording-label">Recording...</span>
          </div>
          <button className="btn-stop" onClick={onStop}>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><rect width="14" height="14" rx="2" /></svg>
            Stop
          </button>
        </>
      )}
    </div>
  )
}

function EmptyState({ onNew }) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <svg width="64" height="64" viewBox="0 0 64 64" fill="none">
          <rect width="64" height="64" rx="16" fill="url(#langdock-grad)" />
          <path d="M16 20C16 17.8 17.8 16 20 16H44C46.2 16 48 17.8 48 20V36C48 38.2 46.2 40 44 40H30L22 47V40H20C17.8 40 16 38.2 16 36V20Z" fill="white" fillOpacity="0.95" />
          <circle cx="25" cy="28" r="3" fill="#4d65ff" opacity="0.7" />
          <circle cx="32" cy="28" r="3" fill="#4d65ff" opacity="0.85" />
          <circle cx="39" cy="28" r="3" fill="#4d65ff" />
          <defs>
            <linearGradient id="langdock-grad" x1="0" y1="0" x2="64" y2="64">
              <stop stopColor="#5b7aff" />
              <stop offset="1" stopColor="#3a4fd4" />
            </linearGradient>
          </defs>
        </svg>
      </div>
      <h2>Welcome to Yapperino</h2>
      <p>The AI notepad for people who yap.<br />Start a new meeting to begin capturing your conversations.</p>
      <button className="btn-new-meeting lg" onClick={() => onNew('meeting')}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
          <line x1="8" y1="3" x2="8" y2="13" /><line x1="3" y1="8" x2="13" y2="8" />
        </svg>
        New Meeting
      </button>
    </div>
  )
}

// ============ MAIN APP ============

export default function App() {
  const [meetings, setMeetings] = useState(loadMeetings)
  const [activeMeetingId, setActiveMeetingId] = useState(null)
  const [isRecording, setIsRecording] = useState(false)
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [duration, setDuration] = useState(0)
  const [isGenerating, setIsGenerating] = useState(false)
  const [showMashallah, setShowMashallah] = useState(false)
  const [micError, setMicError] = useState(null)
  const [whisperInstalled, setWhisperInstalled] = useState(false)

  // Google Auth state
  const [googleToken, setGoogleToken] = useState(() => getStoredGoogleToken())
  const [googleUser, setGoogleUser] = useState(null)
  const [calendarEvents, setCalendarEvents] = useState([])
  const [showSetup, setShowSetup] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [meetingPopup, setMeetingPopup] = useState(null)

  // Recording refs (Web Speech API fallback)
  const recognitionRef = useRef(null)

  // Recording refs (Whisper.cpp path)
  const audioContextRef = useRef(null)
  const streamRef = useRef(null)
  const processorRef = useRef(null)
  const pcmChunksRef = useRef([])
  const transcribeIntervalRef = useRef(null)
  const isRecordingRef = useRef(false)
  const activeMeetingIdRef = useRef(null)

  // Timer refs
  const timerRef = useRef(null)
  const startTimeRef = useRef(null)
  const notifiedEventsRef = useRef(new Set())

  const activeMeeting = meetings.find(m => m.id === activeMeetingId)

  // Keep refs in sync
  useEffect(() => {
    activeMeetingIdRef.current = activeMeetingId
  }, [activeMeetingId])

  useEffect(() => {
    isRecordingRef.current = isRecording
  }, [isRecording])

  // Check whisper installation on mount
  useEffect(() => {
    if (isElectron && window.electronAPI?.checkWhisper) {
      window.electronAPI.checkWhisper().then(installed => {
        setWhisperInstalled(installed)
      })
    }
  }, [])

  // Persist meetings
  useEffect(() => {
    saveMeetings(meetings)
  }, [meetings])

  // Listen for Google OAuth callback from popup
  useEffect(() => {
    function handleMessage(event) {
      if (event.origin !== window.location.origin) return
      if (event.data?.type === 'yapperino-google-auth') {
        const { accessToken, expiresIn } = event.data
        storeGoogleToken(accessToken, expiresIn)
        setGoogleToken({ accessToken, expiresAt: Date.now() + expiresIn * 1000 })
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [])

  // Fetch Google profile when token changes
  useEffect(() => {
    if (!googleToken?.accessToken) {
      setGoogleUser(null)
      return
    }
    fetchGoogleProfile(googleToken.accessToken).then(profile => {
      if (profile) setGoogleUser(profile)
    }).catch(() => setGoogleUser(null))
  }, [googleToken?.accessToken])

  // Poll calendar events when authenticated
  useEffect(() => {
    if (!googleToken?.accessToken) {
      setCalendarEvents([])
      return
    }

    const poll = () => {
      fetchGoogleCalendarEvents(googleToken.accessToken)
        .then(events => setCalendarEvents(events))
        .catch(err => {
          console.error('Calendar fetch error:', err.message)
          if (err.message === 'Token expired') {
            setGoogleToken(null)
          }
        })
    }

    poll()
    const interval = setInterval(poll, 30000)
    return () => clearInterval(interval)
  }, [googleToken?.accessToken])

  // Check for upcoming meetings and show popup
  useEffect(() => {
    if (calendarEvents.length === 0) return

    const check = () => {
      for (const event of calendarEvents) {
        if (isEventStartingSoon(event) && !notifiedEventsRef.current.has(event.id)) {
          notifiedEventsRef.current.add(event.id)
          setMeetingPopup(event)
          setTimeout(() => notifiedEventsRef.current.delete(event.id), 2 * 60 * 60 * 1000)
          break
        }
      }
    }

    check()
    const interval = setInterval(check, 10000)
    return () => clearInterval(interval)
  }, [calendarEvents])

  const updateMeeting = useCallback((id, updates) => {
    setMeetings(prev => prev.map(m => m.id === id ? { ...m, ...updates } : m))
  }, [])

  // Recording timer
  useEffect(() => {
    if (isRecording) {
      startTimeRef.current = Date.now() - (activeMeeting?.duration || 0) * 1000
      timerRef.current = setInterval(() => {
        setDuration(Math.floor((Date.now() - startTimeRef.current) / 1000))
      }, 1000)
    } else {
      clearInterval(timerRef.current)
    }
    return () => clearInterval(timerRef.current)
  }, [isRecording])

  // Update duration on active meeting
  useEffect(() => {
    if (isRecording && activeMeetingId) {
      updateMeeting(activeMeetingId, { duration })
    }
  }, [duration, isRecording, activeMeetingId, updateMeeting])

  function createMeeting(templateKey, title = '') {
    const template = TEMPLATES[templateKey] || TEMPLATES.meeting
    const meeting = {
      id: generateId(),
      title,
      template: templateKey,
      sections: template.sections,
      transcript: [],
      notes: '',
      summary: null,
      duration: 0,
      createdAt: Date.now(),
    }
    setMeetings(prev => [meeting, ...prev])
    setActiveMeetingId(meeting.id)
    return meeting
  }

  function deleteMeeting(id) {
    if (isRecording && activeMeetingId === id) stopRecording()
    setMeetings(prev => prev.filter(m => m.id !== id))
    if (activeMeetingId === id) setActiveMeetingId(null)
  }

  // ===== Transcribe a PCM chunk via whisper-cli =====
  const isTranscribingRef = useRef(false)

  async function transcribeChunk(pcmChunks, sampleRate) {
    if (pcmChunks.length === 0) return

    // Guard against overlapping transcriptions — queue chunks back
    if (isTranscribingRef.current) {
      pcmChunksRef.current = [...pcmChunks, ...pcmChunksRef.current]
      return
    }

    // Merge Float32Array chunks into one
    const totalLength = pcmChunks.reduce((acc, c) => acc + c.length, 0)
    if (totalLength === 0) return

    const merged = new Float32Array(totalLength)
    let offset = 0
    for (const chunk of pcmChunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }

    // Check if there's actual audio (not just silence)
    const rms = Math.sqrt(merged.reduce((sum, s) => sum + s * s, 0) / merged.length)
    if (rms < 0.002) return // too quiet, skip

    // Encode as WAV
    const wavBuffer = encodeWAV(merged, sampleRate)

    // Get settings
    const langdockKey = getLangdockKey()
    const refine = getRefineEnabled()

    isTranscribingRef.current = true
    setIsTranscribing(true)
    try {
      const result = await window.electronAPI.transcribeAudio(
        wavBuffer,
        refine && langdockKey ? langdockKey : null
      )

      if (result.success && result.text && result.text.trim()) {
        const meetingId = activeMeetingIdRef.current
        if (meetingId) {
          const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000)
          const entry = { time: elapsed, text: result.text.trim(), isFinal: true }
          setMeetings(prev => prev.map(m =>
            m.id === meetingId
              ? { ...m, transcript: [...m.transcript, entry] }
              : m
          ))
        }
      } else if (!result.success) {
        console.error('Transcription failed:', result.error)
        setMicError(`Transcription error: ${result.error}`)
      }
    } catch (err) {
      console.error('Transcription IPC error:', err)
      setMicError(`Transcription error: ${err.message}`)
    } finally {
      isTranscribingRef.current = false
      setIsTranscribing(false)
    }
  }

  // ===== START RECORDING =====
  async function startRecording() {
    if (!activeMeeting) return
    setMicError(null)

    // 1. Request microphone
    let stream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        setMicError('Microphone permission denied. Please allow microphone access in your system settings.')
      } else if (err.name === 'NotFoundError') {
        setMicError('No microphone found. Please connect a microphone and try again.')
      } else {
        setMicError(`Microphone error: ${err.message}`)
      }
      return
    }

    if (isElectron && window.electronAPI?.transcribeAudio) {
      // ===== ELECTRON: Use whisper.cpp (inline check) =====
      // Check whisper installation inline — don't rely on async state
      let whisperOk = whisperInstalled
      if (!whisperOk) {
        try {
          whisperOk = await window.electronAPI.checkWhisper()
          if (whisperOk) setWhisperInstalled(true)
        } catch {}
      }

      if (!whisperOk) {
        stream.getTracks().forEach(t => t.stop())
        setMicError('whisper.cpp not found. Install Whisperino first, then restart Yapperino. Open Settings (gear icon) for details.')
        return
      }

      try {
        const audioContext = new AudioContext()
        const source = audioContext.createMediaStreamSource(stream)
        const processor = audioContext.createScriptProcessor(4096, 1, 1)
        const sampleRate = audioContext.sampleRate

        pcmChunksRef.current = []

        processor.onaudioprocess = (e) => {
          if (!isRecordingRef.current) return
          const data = e.inputBuffer.getChannelData(0)
          pcmChunksRef.current.push(new Float32Array(data))
        }

        // Connect through a silent gain node to prevent mic feedback through speakers
        // ScriptProcessorNode requires an output connection to fire events
        source.connect(processor)
        const silentOutput = audioContext.createGain()
        silentOutput.gain.value = 0
        processor.connect(silentOutput)
        silentOutput.connect(audioContext.destination)

        // Store refs for cleanup
        audioContextRef.current = audioContext
        streamRef.current = stream
        processorRef.current = processor

        // Set up chunked transcription every 10 seconds
        const intervalId = setInterval(() => {
          if (!isRecordingRef.current) return
          const chunks = pcmChunksRef.current
          pcmChunksRef.current = []
          transcribeChunk(chunks, sampleRate)
        }, 10000)

        transcribeIntervalRef.current = intervalId

        setIsRecording(true)
        setDuration(activeMeeting.duration || 0)

      } catch (err) {
        stream.getTracks().forEach(t => t.stop())
        setMicError(`Failed to start audio capture: ${err.message}`)
      }

    } else if (!isElectron) {
      // ===== BROWSER ONLY: Web Speech API =====
      // Stop the getUserMedia stream — Speech Recognition manages its own mic
      stream.getTracks().forEach(track => track.stop())

      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
      if (!SpeechRecognition) {
        setMicError('Speech Recognition is not supported in this browser. Use Chrome or the desktop app.')
        return
      }

      const recognition = new SpeechRecognition()
      recognition.continuous = true
      recognition.interimResults = true
      recognition.lang = 'en-US'
      recognition.maxAlternatives = 1

      recognition.onresult = (event) => {
        const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000)
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            const text = event.results[i][0].transcript.trim()
            if (text) {
              const entry = { time: elapsed, text, isFinal: true }
              setMeetings(prev => prev.map(m =>
                m.id === activeMeetingIdRef.current
                  ? { ...m, transcript: [...m.transcript, entry] }
                  : m
              ))
            }
          }
        }
      }

      recognition.onerror = (event) => {
        console.error('Speech recognition error:', event.error)
        if (event.error === 'no-speech' || event.error === 'aborted') return
        if (event.error === 'not-allowed') {
          setMicError('Microphone access was denied.')
          stopRecording()
          return
        }
        if (event.error === 'network') {
          setMicError('Network error — Web Speech API requires an internet connection.')
          return
        }
      }

      recognition.onend = () => {
        if (recognitionRef.current === recognition) {
          try { recognition.start() } catch {}
        }
      }

      try {
        recognition.start()
        recognitionRef.current = recognition
        setIsRecording(true)
        setDuration(activeMeeting.duration || 0)
      } catch (err) {
        setMicError(`Failed to start transcription: ${err.message}`)
      }

    } else {
      // Electron but transcribeAudio API missing — shouldn't happen
      stream.getTracks().forEach(t => t.stop())
      setMicError('Transcription API not available. Try restarting Yapperino.')
    }
  }

  // ===== STOP RECORDING =====
  async function stopRecording() {
    const wasWhisperPath = !!audioContextRef.current

    if (wasWhisperPath) {
      // Clear interval
      if (transcribeIntervalRef.current) {
        clearInterval(transcribeIntervalRef.current)
        transcribeIntervalRef.current = null
      }

      // Get remaining audio and transcribe
      const remainingChunks = pcmChunksRef.current
      pcmChunksRef.current = []
      const sampleRate = audioContextRef.current?.sampleRate || 48000

      // Disconnect and clean up
      if (processorRef.current) {
        try { processorRef.current.disconnect() } catch {}
        processorRef.current = null
      }
      if (audioContextRef.current) {
        try { audioContextRef.current.close() } catch {}
        audioContextRef.current = null
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop())
        streamRef.current = null
      }

      setIsRecording(false)

      // Transcribe remaining audio
      if (remainingChunks.length > 0) {
        await transcribeChunk(remainingChunks, sampleRate)
      }

    } else {
      // Web Speech API path
      if (recognitionRef.current) {
        const rec = recognitionRef.current
        recognitionRef.current = null
        try { rec.stop() } catch {}
      }
      setIsRecording(false)
    }

    // Show Mashallah if there's transcript content
    setMeetings(prev => {
      const meeting = prev.find(m => m.id === activeMeetingIdRef.current)
      if (meeting && meeting.transcript.length > 0) {
        setShowMashallah(true)
      }
      return prev
    })
  }

  // ===== GENERATE SUMMARY =====
  async function handleGenerateSummary() {
    if (!activeMeeting || activeMeeting.transcript.length === 0) return
    setIsGenerating(true)

    const langdockKey = getLangdockKey()
    const useAI = isElectron && langdockKey && window.electronAPI?.generateSummary

    if (useAI) {
      try {
        const result = await window.electronAPI.generateSummary(
          activeMeeting.transcript,
          activeMeeting.notes,
          activeMeeting.sections,
          langdockKey
        )
        if (result.success && result.summary) {
          updateMeeting(activeMeetingId, { summary: result.summary })
        } else {
          // Fallback to mock
          const summary = generateMockSummary(activeMeeting.transcript, activeMeeting.notes, activeMeeting.sections)
          updateMeeting(activeMeetingId, { summary })
        }
      } catch {
        const summary = generateMockSummary(activeMeeting.transcript, activeMeeting.notes, activeMeeting.sections)
        updateMeeting(activeMeetingId, { summary })
      }
    } else {
      // Mock generation with delay
      await new Promise(r => setTimeout(r, 1200))
      const summary = generateMockSummary(activeMeeting.transcript, activeMeeting.notes, activeMeeting.sections)
      updateMeeting(activeMeetingId, { summary })
    }

    setIsGenerating(false)
  }

  function handleConnectGoogle() {
    const clientId = getStoredGoogleClientId()
    if (!clientId) {
      setShowSetup(true)
      return
    }
    openGoogleAuthPopup(clientId)
  }

  function handleDisconnectGoogle() {
    clearGoogleToken()
    setGoogleToken(null)
    setGoogleUser(null)
    setCalendarEvents([])
  }

  function handleSetupSave(clientId) {
    setShowSetup(false)
    openGoogleAuthPopup(clientId)
  }

  function handleMeetingPopupStart(event) {
    const meeting = createMeeting('meeting', event.title)
    setMeetingPopup(null)
    if (event.meetingLink) {
      window.open(event.meetingLink, '_blank')
    }
  }

  return (
    <div className="app">
      <TitleBar />
      <div className="app-body">
        <Sidebar
          meetings={meetings}
          activeMeetingId={activeMeetingId}
          onSelect={setActiveMeetingId}
          onNew={createMeeting}
          onDelete={deleteMeeting}
          googleUser={googleUser}
          calendarEvents={calendarEvents}
          onConnectGoogle={handleConnectGoogle}
          onDisconnectGoogle={handleDisconnectGoogle}
          onOpenSettings={() => setShowSettings(true)}
        />

        <div className="main">
          {/* Meeting starting popup */}
          {meetingPopup && (
            <MeetingPopup
              event={meetingPopup}
              onStartMeeting={handleMeetingPopupStart}
              onDismiss={() => setMeetingPopup(null)}
            />
          )}

          {!activeMeeting ? (
            <EmptyState onNew={createMeeting} />
          ) : (
            <>
              <div className="meeting-header">
                <input
                  className="meeting-title-input"
                  type="text"
                  value={activeMeeting.title}
                  onChange={e => updateMeeting(activeMeetingId, { title: e.target.value })}
                  placeholder="Untitled Meeting"
                />
                <div className="meeting-meta">
                  <span>{formatDate(activeMeeting.createdAt)}</span>
                  <span className="meta-dot">&middot;</span>
                  <span className="template-badge">{TEMPLATES[activeMeeting.template]?.name || 'Meeting'}</span>
                </div>
              </div>

              <RecordingBar
                isRecording={isRecording}
                duration={duration}
                onStart={startRecording}
                onStop={stopRecording}
                showMashallah={showMashallah}
                onGenerateFromMashallah={() => { setShowMashallah(false); handleGenerateSummary() }}
                onDismissMashallah={() => setShowMashallah(false)}
              />

              <div className="panels">
                <div className="panels-left">
                  <TranscriptPanel
                    transcript={activeMeeting.transcript}
                    isRecording={isRecording}
                    isTranscribing={isTranscribing}
                    micError={micError}
                  />
                </div>
                <div className="panels-right">
                  <NotesEditor
                    notes={activeMeeting.notes}
                    onChange={val => updateMeeting(activeMeetingId, { notes: val })}
                  />
                  <AISummaryPanel
                    summary={activeMeeting.summary}
                    sections={activeMeeting.sections}
                    isGenerating={isGenerating}
                    onGenerate={handleGenerateSummary}
                    hasTranscript={activeMeeting.transcript.length > 0}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Google Setup Modal */}
      {showSetup && (
        <GoogleSetupModal
          onSave={handleSetupSave}
          onClose={() => setShowSetup(false)}
        />
      )}

      {/* Settings Modal */}
      {showSettings && (
        <SettingsModal
          onClose={() => setShowSettings(false)}
          whisperInstalled={whisperInstalled}
        />
      )}
    </div>
  )
}
