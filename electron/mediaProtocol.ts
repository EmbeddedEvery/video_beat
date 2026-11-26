import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

function mediaPathFromUrl(requestUrl: string): string {
  const url = new URL(requestUrl)
  const filePath = url.searchParams.get('path')
  if (!filePath) throw new Error('invalid media url')
  return filePath
}

function parseByteRange(
  rangeHeader: string | null,
  size: number,
): { start: number; end: number } | null {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null
  const spec = rangeHeader.slice('bytes='.length).split(',')[0]?.trim()
  if (!spec) return null
  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1))
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    const length = Math.min(suffix, size)
    return { start: size - length, end: size - 1 }
  }
  const [startRaw, endRaw] = spec.split('-')
  const start = Number(startRaw)
  if (!Number.isFinite(start) || start < 0) return null
  const end =
    endRaw === undefined || endRaw === ''
      ? size - 1
      : Math.min(Number(endRaw), size - 1)
  if (!Number.isFinite(end) || end < start) return null
  return { start, end }
}

export async function serveMediaFile(request: Request): Promise<Response> {
  let filePath: string
  try {
    filePath = mediaPathFromUrl(request.url)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }

  let stat
  try {
    stat = await fs.stat(filePath)
  } catch {
    return new Response('Not Found', { status: 404 })
  }
  if (!stat.isFile()) return new Response('Not Found', { status: 404 })

  const size = stat.size
  const mime =
    MIME_BY_EXT[path.extname(filePath).toLowerCase()] ??
    'application/octet-stream'
  const range = parseByteRange(request.headers.get('range'), size)

  if (range) {
    const { start, end } = range
    if (start >= size) {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${size}`,
          'Accept-Ranges': 'bytes',
        },
      })
    }
    const stream = createReadStream(filePath, { start, end })
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 206,
      headers: {
        'Content-Type': mime,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
      },
    })
  }

  const stream = createReadStream(filePath)
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(size),
      'Accept-Ranges': 'bytes',
    },
  })
}

export function toMediaUrl(filePath: string) {
  return `media://local/?path=${encodeURIComponent(filePath)}`
}
