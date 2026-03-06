const { execFile } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')
const https = require('https')

const WHISPER_CLI = path.join(os.homedir(), '.whisperino', 'bin', 'whisper-cli')
const WHISPER_MODEL = path.join(os.homedir(), '.whisperino', 'models', 'ggml-medium.bin')

// Token patterns to strip from whisper output (matching Whisperino)
const SPECIAL_TOKENS = ['[EOT]', '[SOT]', '[BEG]', '[END]', '[BLANK_AUDIO]']
const SPECIAL_TOKEN_REGEX = /\[_[A-Z]+_\d*\]/g

function cleanWhisperOutput(text) {
  let cleaned = text
  for (const token of SPECIAL_TOKENS) {
    while (cleaned.includes(token)) {
      cleaned = cleaned.replace(token, '')
    }
  }
  cleaned = cleaned.replace(SPECIAL_TOKEN_REGEX, '')
  // Collapse multiple spaces/newlines
  cleaned = cleaned.replace(/\s+/g, ' ')
  return cleaned.trim()
}

function checkWhisperInstalled() {
  return fs.existsSync(WHISPER_CLI) && fs.existsSync(WHISPER_MODEL)
}

function transcribeAudio(wavBuffer) {
  return new Promise((resolve, reject) => {
    // Write WAV to temp file
    const tmpFile = path.join(os.tmpdir(), `yapperino-${Date.now()}.wav`)
    fs.writeFileSync(tmpFile, Buffer.from(wavBuffer))

    const args = [
      '--model', WHISPER_MODEL,
      '--file', tmpFile,
      '--no-timestamps',
      '--print-progress', 'false',
      '--print-special', 'false',
      '--language', 'auto',
      '--threads', '4',
    ]

    execFile(WHISPER_CLI, args, { timeout: 120000, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      // Clean up temp file
      try { fs.unlinkSync(tmpFile) } catch {}

      if (error) {
        console.error('Whisper stderr:', stderr)
        reject(new Error(`Whisper transcription failed: ${error.message}`))
        return
      }

      const text = cleanWhisperOutput(stdout)
      resolve(text)
    })
  })
}

function refineTranscription(text, apiKey) {
  if (!text || !apiKey) return Promise.resolve(text)

  const systemPrompt = `You are a transcription post-processor. Clean up raw speech-to-text output:
1. Fix obvious transcription errors
2. Add proper punctuation and capitalization
3. Remove filler words (um, uh, like, you know) unless intentional
4. Keep original meaning and tone intact
5. Do NOT summarize or shorten — keep the full content
6. Return ONLY the cleaned text, no explanations or meta-commentary`

  const body = JSON.stringify({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 4096,
    temperature: 0.1,
    system: systemPrompt,
    messages: [{ role: 'user', content: `Clean up this transcription:\n\n${text}` }],
  })

  return new Promise((resolve) => {
    const options = {
      hostname: 'api.langdock.com',
      path: '/anthropic/eu/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Length': Buffer.byteLength(body),
      },
    }

    const req = https.request(options, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          if (parsed.content?.[0]?.text) {
            const refined = parsed.content[0].text.trim()
            // Safety: if refined is much shorter than original, return original
            if (refined.length < text.length * 0.8) {
              resolve(text)
            } else {
              resolve(refined)
            }
          } else {
            console.error('Langdock unexpected response:', data.slice(0, 200))
            resolve(text)
          }
        } catch {
          resolve(text)
        }
      })
    })

    req.on('error', (err) => {
      console.error('Langdock refine error:', err.message)
      resolve(text)
    })
    req.setTimeout(15000, () => {
      req.destroy()
      resolve(text)
    })
    req.write(body)
    req.end()
  })
}

function generateAISummary(transcript, notes, sections, apiKey) {
  if (!apiKey) return Promise.resolve(null)

  const transcriptText = transcript.map((t) => t.text).join('\n')

  const systemPrompt = `You are an AI meeting assistant. Generate structured meeting notes from the provided transcript and optional user notes. Return a JSON object where each key is a section name and the value is the content string. Use "- " bullet prefix for list items. Be concise but comprehensive.`

  const userMessage = `Meeting transcript:\n\n${transcriptText}${notes ? `\n\nUser notes:\n${notes}` : ''}\n\nGenerate notes for these sections: ${sections.join(', ')}\n\nReturn ONLY a valid JSON object.`

  const body = JSON.stringify({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 4096,
    temperature: 0.3,
    system: systemPrompt,
    messages: [{ role: 'user', content: userMessage }],
  })

  return new Promise((resolve) => {
    const options = {
      hostname: 'api.langdock.com',
      path: '/anthropic/eu/v1/messages',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Length': Buffer.byteLength(body),
      },
    }

    const req = https.request(options, (res) => {
      let data = ''
      res.on('data', (chunk) => (data += chunk))
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data)
          if (parsed.content?.[0]?.text) {
            const text = parsed.content[0].text.trim()
            // Extract JSON from response
            const jsonMatch = text.match(/\{[\s\S]*\}/)
            if (jsonMatch) {
              resolve(JSON.parse(jsonMatch[0]))
            } else {
              resolve(null)
            }
          } else {
            console.error('Langdock summary unexpected response:', data.slice(0, 200))
            resolve(null)
          }
        } catch (err) {
          console.error('Langdock summary parse error:', err.message)
          resolve(null)
        }
      })
    })

    req.on('error', (err) => {
      console.error('Langdock summary error:', err.message)
      resolve(null)
    })
    req.setTimeout(30000, () => {
      req.destroy()
      resolve(null)
    })
    req.write(body)
    req.end()
  })
}

module.exports = {
  checkWhisperInstalled,
  transcribeAudio,
  refineTranscription,
  generateAISummary,
}
