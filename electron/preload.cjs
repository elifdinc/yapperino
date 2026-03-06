const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // Calendar
  getCalendarEvents: () => ipcRenderer.invoke('get-calendar-events'),
  getCalendarAuthStatus: () => ipcRenderer.invoke('calendar-auth-status'),
  connectCalendar: () => ipcRenderer.invoke('calendar-connect'),
  onMeetingStarting: (callback) => {
    ipcRenderer.on('meeting-starting', (_, event) => callback(event))
  },

  // Window controls
  hideWindow: () => ipcRenderer.send('window-hide'),
  minimizeWindow: () => ipcRenderer.send('window-minimize'),

  // Transcription (whisper.cpp)
  checkWhisper: () => ipcRenderer.invoke('check-whisper'),
  transcribeAudio: (wavBuffer, langdockKey) =>
    ipcRenderer.invoke('transcribe-audio', wavBuffer, langdockKey),

  // AI Summary (Langdock)
  generateSummary: (transcript, notes, sections, apiKey) =>
    ipcRenderer.invoke('generate-summary', transcript, notes, sections, apiKey),

  // Platform info
  platform: process.platform,
  isElectron: true,
})
