const { google } = require('googleapis')
const http = require('http')
const url = require('url')

// Google Calendar OAuth config
// Users need to create their own OAuth credentials at console.cloud.google.com
const SCOPES = ['https://www.googleapis.com/auth/calendar.readonly']
const REDIRECT_PORT = 48271
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/callback`

// In-memory token store (in production, use electron-store)
let tokenStore = {
  clientId: null,
  clientSecret: null,
  tokens: null,
}

let oauth2Client = null
let pollingInterval = null
let notifiedMeetings = new Set()

function initOAuth() {
  // Try to load stored credentials
  try {
    const Store = require('electron-store')
    const store = new Store()
    const saved = store.get('calendar_auth')
    if (saved) {
      tokenStore = { ...tokenStore, ...saved }
    }
  } catch (e) {
    // electron-store might not be available in all contexts
  }

  if (tokenStore.clientId && tokenStore.clientSecret) {
    oauth2Client = new google.auth.OAuth2(
      tokenStore.clientId,
      tokenStore.clientSecret,
      REDIRECT_URI
    )
    if (tokenStore.tokens) {
      oauth2Client.setCredentials(tokenStore.tokens)
    }
  }
}

function saveTokens() {
  try {
    const Store = require('electron-store')
    const store = new Store()
    store.set('calendar_auth', tokenStore)
  } catch (e) {
    // Fallback: tokens stay in memory
  }
}

function getAuthUrl() {
  if (!oauth2Client) {
    // Use default demo credentials or prompt user
    // For now, we'll use a setup flow
    return null
  }

  return oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  })
}

function isAuthenticated() {
  return !!(oauth2Client && tokenStore.tokens)
}

async function handleCalendarAuth(code) {
  if (!oauth2Client) return { success: false, error: 'OAuth not configured' }

  try {
    const { tokens } = await oauth2Client.getToken(code)
    oauth2Client.setCredentials(tokens)
    tokenStore.tokens = tokens
    saveTokens()
    return { success: true }
  } catch (err) {
    return { success: false, error: err.message }
  }
}

async function getUpcomingEvents() {
  if (!isAuthenticated()) return []

  try {
    const calendar = google.calendar({ version: 'v3', auth: oauth2Client })
    const now = new Date()
    const later = new Date(now.getTime() + 60 * 60 * 1000) // next hour

    const res = await calendar.events.list({
      calendarId: 'primary',
      timeMin: now.toISOString(),
      timeMax: later.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 10,
    })

    return (res.data.items || []).map(event => ({
      id: event.id,
      title: event.summary || 'Untitled Event',
      start: event.start?.dateTime || event.start?.date,
      end: event.end?.dateTime || event.end?.date,
      attendees: (event.attendees || []).map(a => ({
        email: a.email,
        name: a.displayName || a.email,
      })),
      meetingLink: event.hangoutLink || extractMeetingLink(event),
      description: event.description || '',
    }))
  } catch (err) {
    console.error('Failed to fetch calendar events:', err.message)
    return []
  }
}

function extractMeetingLink(event) {
  // Try to find Zoom/Meet/Teams links in description or location
  const text = `${event.description || ''} ${event.location || ''}`
  const patterns = [
    /https:\/\/[\w.-]*zoom\.us\/j\/\S+/i,
    /https:\/\/meet\.google\.com\/\S+/i,
    /https:\/\/teams\.microsoft\.com\/\S+/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match) return match[0]
  }
  return null
}

function startCalendarPolling(onMeetingStart) {
  initOAuth()

  // Poll every 30 seconds
  pollingInterval = setInterval(async () => {
    if (!isAuthenticated()) return

    try {
      const events = await getUpcomingEvents()
      const now = Date.now()

      for (const event of events) {
        const startTime = new Date(event.start).getTime()
        const diff = startTime - now

        // If meeting starts within 1 minute and we haven't notified yet
        if (diff >= -60000 && diff <= 60000 && !notifiedMeetings.has(event.id)) {
          notifiedMeetings.add(event.id)
          onMeetingStart(event)

          // Clean up old notifications after 2 hours
          setTimeout(() => notifiedMeetings.delete(event.id), 2 * 60 * 60 * 1000)
        }
      }
    } catch (err) {
      console.error('Calendar polling error:', err.message)
    }
  }, 30000)
}

function stopCalendarPolling() {
  if (pollingInterval) {
    clearInterval(pollingInterval)
    pollingInterval = null
  }
}

// OAuth callback server for receiving the auth code
let authServer = null

function startAuthServer(onCode) {
  if (authServer) return

  authServer = http.createServer(async (req, res) => {
    const parsed = url.parse(req.url, true)
    if (parsed.pathname === '/callback' && parsed.query.code) {
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><body><h2>Connected! You can close this tab.</h2><script>window.close()</script></body></html>')

      const result = await handleCalendarAuth(parsed.query.code)
      if (onCode) onCode(result)

      // Close server after successful auth
      setTimeout(() => {
        authServer.close()
        authServer = null
      }, 1000)
    }
  })

  authServer.listen(REDIRECT_PORT, () => {
    console.log(`OAuth callback server on port ${REDIRECT_PORT}`)
  })
}

module.exports = {
  getAuthUrl,
  isAuthenticated,
  handleCalendarAuth,
  getUpcomingEvents,
  startCalendarPolling,
  stopCalendarPolling,
  startAuthServer,
  initOAuth,
}
