const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, session } = require('electron')
const path = require('path')
const { startCalendarPolling, handleCalendarAuth, getAuthUrl, isAuthenticated } = require('./calendar.cjs')
const { checkWhisperInstalled, transcribeAudio, refineTranscription, generateAISummary } = require('./transcriber.cjs')

const isDev = process.env.YAPPERINO_DEV === '1'

let tray = null
let mainWindow = null

function createTrayIcon() {
  // Use Jan's B&W photo as the tray icon
  const iconPath = path.join(__dirname, '..', 'src', 'assets', 'trayTemplate.png')
  const icon2xPath = path.join(__dirname, '..', 'src', 'assets', 'trayTemplate@2x.png')

  let trayIcon
  try {
    // Load @2x for retina, macOS will handle scaling
    trayIcon = nativeImage.createFromPath(icon2xPath)
    // Mark as template image so macOS adjusts for dark/light mode
    trayIcon.setTemplateImage(true)
  } catch {
    // Fallback: simple icon
    trayIcon = nativeImage.createFromPath(iconPath)
    trayIcon.setTemplateImage(true)
  }

  return trayIcon
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show()
    mainWindow.focus()
    return
  }

  mainWindow = new BrowserWindow({
    width: 960,
    height: 680,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 12 },
    transparent: false,
    vibrancy: 'under-window',
    visualEffectState: 'active',
    backgroundColor: '#f8fafc',
    resizable: true,
    minimizable: true,
    maximizable: true,
    roundedCorners: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  // Position below tray icon
  if (tray) {
    const trayBounds = tray.getBounds()
    const windowBounds = mainWindow.getBounds()
    const x = Math.round(trayBounds.x + trayBounds.width / 2 - windowBounds.width / 2)
    const y = Math.round(trayBounds.y + trayBounds.height + 4)
    mainWindow.setPosition(x, y)
  }

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
  })

  // Hide on blur instead of close (menu bar app behavior)
  mainWindow.on('blur', () => {
    // Don't hide if devtools are open
    if (!mainWindow.webContents.isDevToolsOpened()) {
      // Small delay to allow for click interactions within the window
      // Only hide if it's a true blur (not a refocus)
    }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function toggleWindow() {
  if (mainWindow && mainWindow.isVisible()) {
    mainWindow.hide()
  } else {
    createWindow()
  }
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
  } else {
    mainWindow.show()
    mainWindow.focus()
  }
}

// ===== APP LIFECYCLE =====

app.whenReady().then(() => {
  // Grant microphone permission for audio recording
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowed = ['media', 'mediaKeySystem', 'geolocation', 'notifications']
    callback(allowed.includes(permission))
  })
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => {
    if (permission === 'media') return true
    return false
  })

  // Hide from Dock — menu bar app only
  if (process.platform === 'darwin') {
    app.dock.hide()
  }

  // Create tray icon
  const icon = createTrayIcon()
  tray = new Tray(icon)
  tray.setToolTip('Yapperino')

  // Tray click: toggle window
  tray.on('click', () => {
    toggleWindow()
  })

  // Tray right-click: context menu
  const contextMenu = Menu.buildFromTemplate([
    { label: 'Show Yapperino', click: () => showWindow() },
    { type: 'separator' },
    {
      label: 'Connect Google Calendar',
      click: async () => {
        const url = getAuthUrl()
        if (url) shell.openExternal(url)
      }
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit() } },
  ])
  tray.setContextMenu(contextMenu)

  // Show window on first launch
  createWindow()

  // Start calendar polling
  startCalendarPolling((event) => {
    // Auto-show window and notify renderer when meeting starts
    showWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('meeting-starting', event)
    }
  })
})

// ===== IPC HANDLERS =====

// Calendar
ipcMain.handle('get-calendar-events', async () => {
  const { getUpcomingEvents } = require('./calendar.cjs')
  return getUpcomingEvents()
})

ipcMain.handle('calendar-auth-status', () => {
  return isAuthenticated()
})

ipcMain.handle('calendar-connect', async () => {
  const url = getAuthUrl()
  if (url) {
    shell.openExternal(url)
    return { success: true, url }
  }
  return { success: false }
})

ipcMain.handle('calendar-auth-callback', async (_, code) => {
  return handleCalendarAuth(code)
})

// Window controls
ipcMain.on('window-hide', () => {
  if (mainWindow) mainWindow.hide()
})

ipcMain.on('window-minimize', () => {
  if (mainWindow) mainWindow.minimize()
})

// ===== TRANSCRIPTION IPC =====

ipcMain.handle('check-whisper', () => {
  return checkWhisperInstalled()
})

ipcMain.handle('transcribe-audio', async (_, wavBuffer, langdockKey) => {
  try {
    const bufferSize = wavBuffer ? wavBuffer.byteLength || wavBuffer.length || 0 : 0
    console.log(`[Yapperino] Transcribing ${(bufferSize / 1024).toFixed(1)}KB WAV chunk...`)

    let text = await transcribeAudio(wavBuffer)
    console.log(`[Yapperino] Whisper result: "${(text || '').slice(0, 100)}${text && text.length > 100 ? '...' : ''}"`)

    if (langdockKey && text && text.trim()) {
      console.log('[Yapperino] Refining with Langdock...')
      text = await refineTranscription(text, langdockKey)
    }
    return { success: true, text }
  } catch (err) {
    console.error('[Yapperino] Transcription error:', err.message)
    return { success: false, error: err.message }
  }
})

ipcMain.handle('generate-summary', async (_, transcript, notes, sections, apiKey) => {
  try {
    const summary = await generateAISummary(transcript, notes, sections, apiKey)
    return { success: true, summary }
  } catch (err) {
    console.error('Summary error:', err.message)
    return { success: false, error: err.message }
  }
})

// Prevent app from quitting when all windows are closed (menu bar app)
app.on('window-all-closed', (e) => {
  // Don't quit on macOS — keep tray icon alive
  if (process.platform !== 'darwin' && !app.isQuitting) {
    app.quit()
  }
})

app.on('activate', () => {
  showWindow()
})
