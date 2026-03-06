const sharp = require('sharp')
const path = require('path')

const assetsDir = path.join(__dirname, '..', 'src', 'assets')
const janOriginal = path.join(assetsDir, 'jan-original.png')

async function main() {
  const size = 512

  // APPROACH: Use sharp's built-in processing for a clean B&W illustrated look
  // Step 1: Create clean B&W posterized version
  const bwBuffer = await sharp(janOriginal)
    .resize(size, size, { fit: 'cover', position: 'top' })
    .grayscale()
    .normalize()
    .modulate({ brightness: 1.1 })
    .sharpen({ sigma: 2 })
    .threshold(128)  // Pure B&W cutoff
    .png()
    .toBuffer()

  // Save B&W version to check
  await sharp(bwBuffer).toFile(path.join(assetsDir, 'jan-bw-check.png'))
  console.log('Saved B&W check')

  // Step 2: Also create a 3-tone version for more detail
  // Dark regions (hair, sweater) + mid regions (shadows) + light (skin = transparent)
  const darkBuffer = await sharp(janOriginal)
    .resize(size, size, { fit: 'cover', position: 'top' })
    .grayscale()
    .normalize()
    .threshold(90)   // Only darkest parts: hair, sweater, eyes
    .negate()        // Invert: dark parts become white (255), rest becomes black (0)
    .png()
    .toBuffer()

  // Mid tone layer
  const midBuffer = await sharp(janOriginal)
    .resize(size, size, { fit: 'cover', position: 'top' })
    .grayscale()
    .normalize()
    .threshold(155)   // Dark + mid tones
    .negate()
    .png()
    .toBuffer()

  // Background mask: everything that's NOT the light background
  const bgMaskBuffer = await sharp(janOriginal)
    .resize(size, size, { fit: 'cover', position: 'top' })
    .grayscale()
    .normalize()
    .threshold(225)   // Background is very light (246)
    .negate()         // Background = black (0), subject = white (255)
    .png()
    .toBuffer()

  // Read raw pixels
  const { data: darkPx } = await sharp(darkBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { data: midPx } = await sharp(midBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { data: bgPx } = await sharp(bgMaskBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const { data: bwPx } = await sharp(bwBuffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true })

  // Manual flood fill for clean background removal
  const { data: origGray } = await sharp(janOriginal)
    .resize(size, size, { fit: 'cover', position: 'top' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const w = size, h = size
  const isBg = new Uint8Array(w * h)
  const queue = []
  const bgVal = 246
  const tol = 25

  // Seed edges
  for (let x = 0; x < w; x++) {
    for (const y of [0,1,2,h-1,h-2,h-3]) {
      const i = y*w+x
      if (Math.abs(origGray[i] - bgVal) < tol) { isBg[i]=1; queue.push(i) }
    }
  }
  for (let y = 0; y < h; y++) {
    for (const x of [0,1,2,w-1,w-2,w-3]) {
      const i = y*w+x
      if (Math.abs(origGray[i] - bgVal) < tol) { isBg[i]=1; queue.push(i) }
    }
  }
  let qi = 0
  while (qi < queue.length) {
    const idx = queue[qi++]
    const x = idx%w, y = (idx-x)/w
    for (const [dx,dy] of [[0,-1],[0,1],[-1,0],[1,0]]) {
      const nx=x+dx, ny=y+dy
      if (nx>=0 && nx<w && ny>=0 && ny<h) {
        const ni = ny*w+nx
        if (!isBg[ni] && Math.abs(origGray[ni] - bgVal) < tol) { isBg[ni]=1; queue.push(ni) }
      }
    }
  }

  // Create app icon: 3-tone posterized illustration on transparent bg
  const appIcon = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w*h; i++) {
    if (isBg[i]) {
      appIcon[i*4] = appIcon[i*4+1] = appIcon[i*4+2] = appIcon[i*4+3] = 0
      continue
    }
    const isDark = darkPx[i*4] > 128  // dark layer is white where dark
    const isMid = midPx[i*4] > 128

    if (isDark) {
      appIcon[i*4] = 26; appIcon[i*4+1] = 26; appIcon[i*4+2] = 26; appIcon[i*4+3] = 255
    } else if (isMid) {
      appIcon[i*4] = 160; appIcon[i*4+1] = 160; appIcon[i*4+2] = 160; appIcon[i*4+3] = 255
    } else {
      appIcon[i*4] = appIcon[i*4+1] = appIcon[i*4+2] = appIcon[i*4+3] = 0 // transparent skin
    }
  }

  await sharp(appIcon, { raw: { width: w, height: h, channels: 4 } })
    .png()
    .toFile(path.join(assetsDir, 'app-icon.png'))
  console.log('Created app-icon.png')

  // Preview on white
  await sharp(appIcon, { raw: { width: w, height: h, channels: 4 } })
    .flatten({ background: '#f8f8f8' })
    .png()
    .toFile(path.join(assetsDir, 'app-icon-preview.png'))
  console.log('Created app-icon-preview.png')

  // Tray icon: just the dark silhouette
  const trayIcon = Buffer.alloc(w * h * 4)
  for (let i = 0; i < w*h; i++) {
    if (isBg[i]) {
      trayIcon[i*4] = trayIcon[i*4+1] = trayIcon[i*4+2] = trayIcon[i*4+3] = 0
      continue
    }
    const isDark = darkPx[i*4] > 128
    const isMid = midPx[i*4] > 128

    if (isDark) {
      trayIcon[i*4] = 0; trayIcon[i*4+1] = 0; trayIcon[i*4+2] = 0; trayIcon[i*4+3] = 255
    } else if (isMid) {
      trayIcon[i*4] = 0; trayIcon[i*4+1] = 0; trayIcon[i*4+2] = 0; trayIcon[i*4+3] = 120
    } else {
      trayIcon[i*4] = 0; trayIcon[i*4+1] = 0; trayIcon[i*4+2] = 0; trayIcon[i*4+3] = 25
    }
  }

  await sharp(trayIcon, { raw: { width: w, height: h, channels: 4 } })
    .resize(22, 22, { fit: 'contain', background: { r:0,g:0,b:0,alpha:0 } })
    .png()
    .toFile(path.join(assetsDir, 'trayTemplate.png'))

  await sharp(trayIcon, { raw: { width: w, height: h, channels: 4 } })
    .resize(44, 44, { fit: 'contain', background: { r:0,g:0,b:0,alpha:0 } })
    .png()
    .toFile(path.join(assetsDir, 'trayTemplate@2x.png'))

  console.log('Created tray icons. Done!')
}

main().catch(console.error)
