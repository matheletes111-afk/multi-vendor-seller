import { NextRequest, NextResponse } from "next/server"
import path from "path"
import fs from "fs/promises"
import net from "net"
import dns from "dns/promises"
import { GetObjectCommand } from "@aws-sdk/client-s3"
import sharp from "sharp"
import { auth } from "@/lib/auth"
import { hasBackofficeAccess } from "@/lib/rbac"
import { s3Client, S3_BUCKET_NAME } from "@/lib/s3-client"

export const runtime = "nodejs"

const MAX_SOURCE_BYTES = 30 * 1024 * 1024 // 30 MB

type DownloadFormat = "png" | "jpg" | "jpeg" | "webp" | "original"

function normalizeFormat(raw: string | null): DownloadFormat | null {
  const value = (raw || "original").toLowerCase().trim()
  if (value === "png" || value === "jpg" || value === "jpeg" || value === "webp" || value === "original") {
    return value
  }
  return null
}

function sanitizeBaseFilename(raw: string | null): string {
  const cleaned = (raw || "document")
    .trim()
    .replace(/\.[a-z0-9]{1,8}$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
  return cleaned || "document"
}

function isPrivateOrBlockedIp(ip: string): boolean {
  const normalized = ip.toLowerCase().trim()
  if (normalized.startsWith("::ffff:")) {
    return isPrivateOrBlockedIp(normalized.slice(7))
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split(".").map(Number)
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }

  if (net.isIPv6(normalized)) {
    if (normalized === "::1" || normalized === "::") return true
    if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true
    if (normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb")) {
      return true
    }
    return false
  }

  return true
}

async function assertSafeRemoteUrl(parsed: URL): Promise<void> {
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Unsupported URL protocol")
  }

  const host = parsed.hostname.toLowerCase()
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Disallowed host")
  }

  if (net.isIP(host)) {
    if (isPrivateOrBlockedIp(host)) {
      throw new Error("Disallowed IP address")
    }
    return
  }

  const records = await dns.lookup(host, { all: true })
  if (!records || records.length === 0) {
    throw new Error("Host could not be resolved")
  }
  for (const record of records) {
    if (isPrivateOrBlockedIp(record.address)) {
      throw new Error("Disallowed resolved IP address")
    }
  }
}

function extractOwnS3Key(parsed: URL): string | null {
  if (!S3_BUCKET_NAME) return null

  const host = parsed.hostname.toLowerCase()
  const bucketLower = S3_BUCKET_NAME.toLowerCase()
  const publicBase = (process.env.S3_PUBLIC_BASE_URL || "").trim()
  let matchesPublicBase = false

  if (publicBase) {
    try {
      const baseParsed = new URL(publicBase)
      matchesPublicBase = baseParsed.hostname.toLowerCase() === host
    } catch {
      matchesPublicBase = false
    }
  }

  const isVirtualHostedS3 =
    host === `${bucketLower}.s3.amazonaws.com` ||
    (host.startsWith(`${bucketLower}.s3.`) && host.endsWith(".amazonaws.com"))

  const isPathStyleS3 =
    (host === "s3.amazonaws.com" || (host.startsWith("s3.") && host.endsWith(".amazonaws.com"))) &&
    parsed.pathname.toLowerCase().startsWith(`/${bucketLower}/`)

  if (!isVirtualHostedS3 && !isPathStyleS3 && !matchesPublicBase) {
    return null
  }

  let rawPath = parsed.pathname.replace(/^\/+/, "")
  if (isPathStyleS3) {
    rawPath = rawPath.slice(bucketLower.length + 1)
  }

  const decodedKey = decodeURIComponent(rawPath)
  return decodedKey || null
}

function hasS3Credentials(): boolean {
  const accessKeyId = (
    process.env.AMPLIFY_AWS_ACCESS_KEY_ID ||
    process.env.AWS_ACCESS_KEY_ID ||
    ""
  ).trim()
  const secretAccessKey = (
    process.env.AMPLIFY_AWS_SECRET_ACCESS_KEY ||
    process.env.AWS_SECRET_ACCESS_KEY ||
    ""
  ).trim()
  return Boolean(S3_BUCKET_NAME && accessKeyId && secretAccessKey)
}

async function readStreamToBuffer(body: any): Promise<Buffer> {
  if (!body) throw new Error("Empty S3 response body")
  if (typeof body.transformToByteArray === "function") {
    const bytes = await body.transformToByteArray()
    return Buffer.from(bytes)
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > MAX_SOURCE_BYTES) {
      throw new Error("File exceeds maximum allowed download size")
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

async function fetchSafeRemoteResponse(initialUrl: URL, maxRedirects = 3): Promise<Response> {
  let currentUrl = initialUrl
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await assertSafeRemoteUrl(currentUrl)
    const response = await fetch(currentUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    })

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location")
      if (!location) {
        throw new Error(`Upstream redirect missing location (${response.status})`)
      }
      if (hop === maxRedirects) {
        throw new Error("Too many upstream redirects")
      }
      currentUrl = new URL(location, currentUrl)
      continue
    }

    return response
  }

  throw new Error("Too many upstream redirects")
}

async function loadSourceDocument(rawUrl: string): Promise<{ buffer: Buffer; contentType: string | null }> {
  // 1. Local storage fallback (/uploads/...)
  if (rawUrl.startsWith("/")) {
    const cleanPath = rawUrl.split(/[?#]/)[0]
    if (!cleanPath.startsWith("/uploads/")) {
      throw new Error("Invalid local document path")
    }
    const uploadsRoot = path.resolve(process.cwd(), "public", "uploads")
    const relativePath = decodeURIComponent(cleanPath.replace(/^\/uploads\/+/, ""))
    const resolvedPath = path.resolve(uploadsRoot, relativePath)
    if (!resolvedPath.startsWith(uploadsRoot + path.sep)) {
      throw new Error("Invalid local document path")
    }
    const stat = await fs.stat(resolvedPath)
    if (stat.size > MAX_SOURCE_BYTES) {
      throw new Error("File exceeds maximum allowed download size")
    }
    const buffer = await fs.readFile(resolvedPath)
    return { buffer, contentType: null }
  }

  const parsed = new URL(rawUrl)

  // 2. Direct S3 read when URL belongs to our configured bucket (works even if presigned URL expired)
  const s3Key = extractOwnS3Key(parsed)
  if (s3Key && hasS3Credentials()) {
    try {
      const obj = await s3Client.send(
        new GetObjectCommand({
          Bucket: S3_BUCKET_NAME,
          Key: s3Key,
        })
      )
      const buffer = await readStreamToBuffer(obj.Body)
      return { buffer, contentType: obj.ContentType || null }
    } catch (s3Err) {
      console.warn("[DOC_DOWNLOAD] Direct S3 read failed, falling back to HTTP fetch:", s3Err)
    }
  }

  // 3. Remote HTTPS/HTTP fetch with SSRF validation (follows up to 3 validated redirects)
  const response = await fetchSafeRemoteResponse(parsed, 3)
  if (!response.ok) {
    throw new Error(`Upstream fetch failed with status ${response.status}`)
  }

  const contentLength = Number(response.headers.get("content-length") || "0")
  if (contentLength > MAX_SOURCE_BYTES) {
    throw new Error("File exceeds maximum allowed download size")
  }

  const arrayBuffer = await response.arrayBuffer()
  if (arrayBuffer.byteLength > MAX_SOURCE_BYTES) {
    throw new Error("File exceeds maximum allowed download size")
  }

  return {
    buffer: Buffer.from(arrayBuffer),
    contentType: response.headers.get("content-type"),
  }
}

function detectMimeAndExt(
  buffer: Buffer,
  headerContentType: string | null,
  sourceUrl: string
): { contentType: string; ext: string; isPdf: boolean; isImage: boolean } {
  // Magic bytes detection
  if (buffer.length >= 4 && buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
    return { contentType: "application/pdf", ext: ".pdf", isPdf: true, isImage: false }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { contentType: "image/jpeg", ext: ".jpg", isPdf: false, isImage: true }
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { contentType: "image/png", ext: ".png", isPdf: false, isImage: true }
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { contentType: "image/webp", ext: ".webp", isPdf: false, isImage: true }
  }
  if (buffer.length >= 4 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
    return { contentType: "image/gif", ext: ".gif", isPdf: false, isImage: true }
  }

  const ct = (headerContentType || "").split(";")[0].trim().toLowerCase()
  if (ct === "application/pdf") {
    return { contentType: ct, ext: ".pdf", isPdf: true, isImage: false }
  }
  if (ct.startsWith("image/") && ct !== "image/svg+xml") {
    const extMap: Record<string, string> = {
      "image/jpeg": ".jpg",
      "image/jpg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "image/heic": ".heic",
      "image/heif": ".heif",
      "image/avif": ".avif",
      "image/bmp": ".bmp",
      "image/tiff": ".tiff",
    }
    return { contentType: ct, ext: extMap[ct] || ".img", isPdf: false, isImage: true }
  }

  const cleanUrlPath = sourceUrl.split(/[?#]/)[0].toLowerCase()
  const extMatch = cleanUrlPath.match(/\.(pdf|jpe?g|png|webp|gif|bmp|tiff?|heic|heif|avif)$/)
  if (extMatch) {
    const ext = `.${extMatch[1]}`
    if (ext === ".pdf") {
      return { contentType: "application/pdf", ext: ".pdf", isPdf: true, isImage: false }
    }
    return { contentType: "application/octet-stream", ext, isPdf: false, isImage: true }
  }

  return {
    contentType: ct || "application/octet-stream",
    ext: "",
    isPdf: false,
    isImage: false,
  }
}

export async function GET(request: NextRequest) {
  try {
    const session = await auth()
    if (!session?.user || !hasBackofficeAccess(session.user)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const rawUrl = searchParams.get("url")?.trim()
    const format = normalizeFormat(searchParams.get("format"))
    const baseFilename = sanitizeBaseFilename(searchParams.get("filename"))

    if (!rawUrl) {
      return NextResponse.json({ error: "Missing document url" }, { status: 400 })
    }
    if (!format) {
      return NextResponse.json({ error: "Invalid format. Supported: png, jpg, webp, original" }, { status: 400 })
    }

    const { buffer, contentType: headerContentType } = await loadSourceDocument(rawUrl)
    const detected = detectMimeAndExt(buffer, headerContentType, rawUrl)

    let outBuffer: Buffer = buffer
    let outContentType = detected.contentType
    let outExt = detected.ext

    if (format !== "original" && detected.isImage && !detected.isPdf) {
      if (format === "png") {
        outBuffer = await sharp(buffer).rotate().png().toBuffer()
        outContentType = "image/png"
        outExt = ".png"
      } else if (format === "jpg" || format === "jpeg") {
        outBuffer = await sharp(buffer)
          .rotate()
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 92, mozjpeg: true })
          .toBuffer()
        outContentType = "image/jpeg"
        outExt = ".jpg"
      } else if (format === "webp") {
        outBuffer =
          detected.ext === ".webp"
            ? buffer
            : await sharp(buffer).rotate().webp({ quality: 90 }).toBuffer()
        outContentType = "image/webp"
        outExt = ".webp"
      }
    }

    const downloadFilename = `${baseFilename}${outExt}`

    return new NextResponse(new Uint8Array(outBuffer), {
      status: 200,
      headers: {
        "Content-Type": outContentType,
        "Content-Disposition": `attachment; filename="${downloadFilename}"`,
        "Cache-Control": "private, no-store",
      },
    })
  } catch (error) {
    console.error("[ADMIN_DOCUMENT_DOWNLOAD]", error)
    const message = error instanceof Error ? error.message : "Failed to download document"
    const status = message.includes("Disallowed") || message.includes("Invalid") || message.includes("Unsupported")
      ? 400
      : 500
    return NextResponse.json({ error: message }, { status })
  }
}
