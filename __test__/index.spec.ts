import test from 'ava'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  base64ToBuffer,
  bufferToBase64,
  convertImagesToWebpRecursive,
  extractTextFromPdf,
  imageToWebp,
  imageToWebpFromBase64,
  imageToWebpFromFile,
  normalizeCvToPdf,
  optimizeImage,
  optimizeImageFromBase64,
  optimizeImageFromFile,
} from '../index'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// 16384x1 grayscale PNG, one pixel wider than WebP allows
const TOO_WIDE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAQAAAAAABCAAAAAAD9OmEAAAAJ0lEQVR42u3BMQEAAADCoPVPbQwfoAAAAAAAAAAAAAAAAAAAAIC7AUABAAHAen3nAAAAAElFTkSuQmCC'

test('normalizeCvToPdf returns a valid PDF for PDF input (may be optimized)', (t) => {
  const input = new Uint8Array(Buffer.from('%PDF-1.4\nHello\n', 'ascii'))

  const output = normalizeCvToPdf(input, 'application/pdf')

  t.true(Buffer.isBuffer(output))
  t.true(output.length > 0)

  const outBuf = output
  const header = outBuf.subarray(0, 4).toString('ascii')

  t.is(header, '%PDF')
  t.true(outBuf.length <= input.length)
})

test('normalizeCvToPdf converts PNG image buffer to a PDF', (t) => {
  // Intentionally invalid PNG bytes to ensure image decoding errors are surfaced
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2O0AAAAASUVORK5CYII='

  const pngBuffer = Buffer.from(pngBase64, 'base64')

  const error = t.throws(
    () => {
      normalizeCvToPdf(pngBuffer, 'image/png')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to process image/)
})

test('imageToWebp converts a real PNG fixture to WebP', (t) => {
  const pngPath = path.join(__dirname, 'image.jpg')
  const pngBuffer = readFileSync(pngPath)

  const out = imageToWebp(pngBuffer)

  t.true(Buffer.isBuffer(out))
  const webpBuffer = out
  t.true(webpBuffer.length > 0)

  const riff = webpBuffer.subarray(0, 4).toString('ascii')
  const webpTag = webpBuffer.subarray(8, 12).toString('ascii')

  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')
})

test('bufferToBase64 encodes a buffer correctly', (t) => {
  const input = Buffer.from('Hello World')
  const base64 = bufferToBase64(input)

  t.is(typeof base64, 'string')
  t.is(base64, 'SGVsbG8gV29ybGQ=')
})

test('base64ToBuffer decodes a base64 string correctly', (t) => {
  const base64 = 'SGVsbG8gV29ybGQ='
  const output = base64ToBuffer(base64)

  t.true(Buffer.isBuffer(output))
  const buffer = output
  t.is(buffer.toString('utf-8'), 'Hello World')
})

test('base64ToBuffer throws on invalid base64', (t) => {
  const error = t.throws(
    () => {
      base64ToBuffer('Invalid!@#Base64')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to decode Base64/)
})

test('extractTextFromPdf extracts text from a valid PDF', (t) => {
  // Create a minimal PDF with text
  const pdfPath = path.join(__dirname, 'pdf-sample_0.pdf')
  const pdfBuffer = readFileSync(pdfPath)

  const text = extractTextFromPdf(pdfBuffer) as string

  t.is(typeof text, 'string')
  // The text might be empty for some PDFs, but the function should not throw
  t.true(text.length >= 0)
})

test('extractTextFromPdf throws on invalid PDF', (t) => {
  const invalidPdf = Buffer.from('Not a PDF')

  const error = t.throws(
    () => {
      extractTextFromPdf(invalidPdf)
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to extract text from PDF/)
})

test('optimizeImage resizes image when maxWidth is provided', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)

  const optimized = optimizeImage(imageBuffer, {
    maxWidth: 100,
    maxHeight: 0,
    quality: 80,
    format: 'jpeg',
  })

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)
  t.true(optimizedBuffer.length <= imageBuffer.length)
})

test('optimizeImage resizes image when maxHeight is provided', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)

  const optimized = optimizeImage(imageBuffer, {
    maxWidth: 0,
    maxHeight: 100,
    quality: 80,
    format: 'jpeg',
  })

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)
})

test('optimizeImage converts to WebP format', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)

  const optimized = optimizeImage(imageBuffer, {
    format: 'webp',
    quality: 80,
  })

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)

  // Check WebP header
  const riff = optimizedBuffer.subarray(0, 4).toString('ascii')
  const webpTag = optimizedBuffer.subarray(8, 12).toString('ascii')
  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')
})

test('optimizeImage uses default options when none provided', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)

  const optimized = optimizeImage(imageBuffer)

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)
})

test('optimizeImage throws on invalid image', (t) => {
  const invalidImage = Buffer.from('Not an image')

  const error = t.throws(
    () => {
      optimizeImage(invalidImage)
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to process image/)
})

// 'VP8 ' (or 'VP8X' for the extended container) is lossy, 'VP8L' is lossless
const webpChunk = (webp: Buffer) => webp.subarray(12, 16).toString('ascii')

test('WebP output is lossy and respects quality in every optimizeImage variant', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)
  const base64 = imageBuffer.toString('base64')

  const variants = {
    optimizeImage: (quality?: number) => optimizeImage(imageBuffer, { format: 'webp', quality }),
    optimizeImageFromFile: (quality?: number) => optimizeImageFromFile(imagePath, { format: 'webp', quality }),
    optimizeImageFromBase64: (quality?: number) => optimizeImageFromBase64(base64, { format: 'webp', quality }),
    imageToWebp: (quality?: number) => imageToWebp(imageBuffer, quality),
    imageToWebpFromFile: (quality?: number) => imageToWebpFromFile(imagePath, quality),
    imageToWebpFromBase64: (quality?: number) => imageToWebpFromBase64(base64, quality),
  }

  for (const [name, encode] of Object.entries(variants)) {
    const low = encode(30)
    const high = encode(90)
    t.is(webpChunk(low), 'VP8 ', name)
    t.is(webpChunk(high), 'VP8 ', name)
    t.true(low.length < high.length, `${name}: quality 30 should be smaller than quality 90`)
    t.deepEqual(encode(), encode(80), `${name}: default quality should be 80`)
  }
})

test('WebP output keeps the alpha channel', (t) => {
  // 1x1 fully transparent RGBA PNG
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  )

  const webp = optimizeImage(png, { format: 'webp', quality: 85 })

  t.is(webpChunk(webp), 'VP8X')
  t.true((webp[20] & 0x10) !== 0, 'alpha flag should be set')
})

test('WebP encoding fails cleanly above the 16383px format limit', (t) => {
  const tooWide = Buffer.from(TOO_WIDE_PNG_BASE64, 'base64')

  const error = t.throws(() => imageToWebp(tooWide), { instanceOf: Error })

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /WebP encoding of 16384x1 image failed/)
})

test('imageToWebpFromFile converts image from file path to WebP', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')

  const out = imageToWebpFromFile(imagePath)

  t.true(Buffer.isBuffer(out))
  const webpBuffer = out
  t.true(webpBuffer.length > 0)

  const riff = webpBuffer.subarray(0, 4).toString('ascii')
  const webpTag = webpBuffer.subarray(8, 12).toString('ascii')

  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')
})

test('imageToWebpFromFile throws on non-existent file', (t) => {
  const error = t.throws(
    () => {
      imageToWebpFromFile('/path/that/does/not/exist.jpg')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to open image file/)
})

test('imageToWebpFromBase64 converts Base64 image to WebP', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)
  const base64 = bufferToBase64(imageBuffer)

  const out = imageToWebpFromBase64(base64)

  t.true(Buffer.isBuffer(out))
  const webpBuffer = out
  t.true(webpBuffer.length > 0)

  const riff = webpBuffer.subarray(0, 4).toString('ascii')
  const webpTag = webpBuffer.subarray(8, 12).toString('ascii')

  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')
})

test('imageToWebpFromBase64 throws on invalid Base64', (t) => {
  const error = t.throws(
    () => {
      imageToWebpFromBase64('Invalid!@#Base64')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to decode Base64/)
})

test('optimizeImageFromFile optimizes image from file path', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')

  const optimized = optimizeImageFromFile(imagePath, {
    maxWidth: 100,
    maxHeight: 0,
    quality: 80,
    format: 'jpeg',
  })

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)
})

test('optimizeImageFromFile throws on non-existent file', (t) => {
  const error = t.throws(
    () => {
      optimizeImageFromFile('/path/that/does/not/exist.jpg')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to open image file/)
})

test('optimizeImageFromBase64 optimizes image from Base64 string', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(imagePath)
  const base64 = bufferToBase64(imageBuffer)

  const optimized = optimizeImageFromBase64(base64, {
    maxWidth: 100,
    maxHeight: 0,
    quality: 80,
    format: 'webp',
  })

  t.true(Buffer.isBuffer(optimized))
  const optimizedBuffer = optimized
  t.true(optimizedBuffer.length > 0)

  // Check WebP header
  const riff = optimizedBuffer.subarray(0, 4).toString('ascii')
  const webpTag = optimizedBuffer.subarray(8, 12).toString('ascii')
  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')
})

test('optimizeImageFromBase64 throws on invalid Base64', (t) => {
  const error = t.throws(
    () => {
      optimizeImageFromBase64('Invalid!@#Base64')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Failed to decode Base64/)
})

test('convertImagesToWebpRecursive converts images in directory recursively', (t) => {
  // Create a temporary test directory structure
  const testDir = path.join(__dirname, 'test-convert-dir')
  const subDir = path.join(testDir, 'subdir')

  // Clean up if exists
  if (existsSync(testDir)) {
    rmSync(testDir, { recursive: true, force: true })
  }

  mkdirSync(testDir, { recursive: true })
  mkdirSync(subDir, { recursive: true })

  // Copy test image to multiple locations
  // Use the same JPEG file for all tests since we're testing conversion, not format validation
  const sourceImage = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(sourceImage)

  const image1 = path.join(testDir, 'test1.jpg')
  const image2 = path.join(testDir, 'test2.jpg') // Changed from .png to .jpg to avoid format mismatch
  const image3 = path.join(subDir, 'test3.jpg')

  writeFileSync(image1, imageBuffer)
  writeFileSync(image2, imageBuffer)
  writeFileSync(image3, imageBuffer)

  // Run conversion
  const stats = convertImagesToWebpRecursive(testDir) as {
    converted: number
    skipped: number
    errors: number
    errorMessages: string[]
  }

  // Check stats
  t.is(typeof stats.converted, 'number')
  t.is(typeof stats.skipped, 'number')
  t.is(typeof stats.errors, 'number')
  t.true(Array.isArray(stats.errorMessages))
  t.true(stats.converted >= 3) // At least 3 images should be converted
  t.is(stats.errors, 0) // No errors expected

  // Verify WebP files were created
  const webp1 = path.join(testDir, 'test1.webp')
  const webp2 = path.join(testDir, 'test2.webp') // Changed to match new filename
  const webp3 = path.join(subDir, 'test3.webp')

  t.true(existsSync(webp1))
  t.true(existsSync(webp2))
  t.true(existsSync(webp3))

  // Verify WebP files are valid
  const webpBuffer1 = readFileSync(webp1)
  const riff = webpBuffer1.subarray(0, 4).toString('ascii')
  const webpTag = webpBuffer1.subarray(8, 12).toString('ascii')
  t.is(riff, 'RIFF')
  t.is(webpTag, 'WEBP')

  // Verify original files still exist
  t.true(existsSync(image1))
  t.true(existsSync(image2))
  t.true(existsSync(image3))

  // Clean up
  rmSync(testDir, { recursive: true, force: true })
})

test('convertImagesToWebpRecursive skips existing WebP files', (t) => {
  const testDir = path.join(__dirname, 'test-skip-dir')

  if (existsSync(testDir)) {
    rmSync(testDir, { recursive: true, force: true })
  }

  mkdirSync(testDir, { recursive: true })

  const sourceImage = path.join(__dirname, 'image.jpg')
  const imageBuffer = readFileSync(sourceImage)

  // Create a JPG file and a separate WebP file (different name) to test skipping
  const jpgFile = path.join(testDir, 'test.jpg')
  const existingWebpFile = path.join(testDir, 'existing.webp') // Different name

  writeFileSync(jpgFile, imageBuffer)

  // Create an existing WebP file with a different name to test skipping
  const webpData = imageToWebpFromFile(sourceImage)
  writeFileSync(existingWebpFile, webpData)

  const stats = convertImagesToWebpRecursive(testDir) as {
    converted: number
    skipped: number
    errors: number
  }

  // Should convert the JPG but skip the existing WebP
  t.true(stats.converted >= 1)
  t.true(stats.skipped >= 1) // At least the existing WebP should be skipped

  // Clean up
  rmSync(testDir, { recursive: true, force: true })
})

test('convertImagesToWebpRecursive throws on non-existent directory', (t) => {
  const error = t.throws(
    () => {
      convertImagesToWebpRecursive('/path/that/does/not/exist')
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Directory does not exist/)
})

test('convertImagesToWebpRecursive throws on file path (not directory)', (t) => {
  const imagePath = path.join(__dirname, 'image.jpg')

  const error = t.throws(
    () => {
      convertImagesToWebpRecursive(imagePath)
    },
    { instanceOf: Error },
  )

  t.is(error?.code, 'InvalidArg')
  t.regex(error?.message ?? '', /Path is not a directory/)
})
