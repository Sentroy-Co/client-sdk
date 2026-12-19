import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Cropper, type CropperRef } from "react-mobile-cropper"
import { motion, AnimatePresence } from "motion/react"

/**
 * Image crop dialog — iOS Photos benzeri full-screen crop UI.
 * `react-mobile-cropper` üzerine kurulu; paket native olarak iOS-vari
 * stencil + handler + transition davranışı veriyor (manual layout/icon
 * gerek yok).
 *
 * iOS Photos pattern:
 *   - Header: Cancel (sol) — "Crop" başlığı (orta) — Done (sağ)
 *   - Main: Cropper full width, stencil ile karartılmış kenar
 *   - Bottom toolbar: aspect chip'leri (Free / 1:1 / 4:3 / 16:9 / 3:2 / 9:16)
 *     + sağ tarafta tek rotate ikonu
 *
 * Preview thumbnail kasıtlı olarak yok — iOS Photos'ta da yok; kullanıcı
 * stencil'in içini direkt görüyor.
 *
 * Lazy subpath (`@sentroy-co/client-sdk/react/crop`) — ana SDK import'u
 * cropper bundle'ı yutmasın.
 */

const ASPECT_PRESETS: Array<{
  id: string
  label: string
  aspect: number | null
}> = [
  { id: "free", label: "Free", aspect: null },
  { id: "1:1", label: "1:1", aspect: 1 },
  { id: "16:9", label: "16:9", aspect: 16 / 9 },
  { id: "4:3", label: "4:3", aspect: 4 / 3 },
  { id: "3:2", label: "3:2", aspect: 3 / 2 },
  { id: "9:16", label: "9:16", aspect: 9 / 16 },
]

const MAX_PIXEL_GUARD = 50_000_000 // ~24 MP

/** Stencil in rotated image coordinates, before encoding or rounding. */
export interface CropRegion {
  left: number
  top: number
  width: number
  height: number
  source: { width: number; height: number }
  rotate: number
  flip: { horizontal: boolean; vertical: boolean }
}

export interface CropDialogProps {
  open: boolean
  /** Crop edilecek dosya. Image MIME değilse modal hiç açılmaz (caller'da
   *  filter). */
  file: File
  /** Apply: cropped File döner. Cancel: null. Use original: orijinal File. */
  onClose: (result: File | null) => void
  /** Default aspect preset id'si — 'free' (default) veya '1:1', '16:9', vb. */
  defaultAspect?: string
  /** Output JPEG quality 0-1 (default 0.92). PNG'ler için PNG korunur. */
  outputQuality?: number
  /** When set, Apply hands off the region instead of encoding a File.
   * Cancel and Use original still go through onClose. */
  onApplyRegion?: (region: CropRegion) => void
  /** Optional batch controls or save information in the lightbox toolbar. */
  toolbarSlot?: ReactNode
  hideOriginal?: boolean
  /** Optional stacking order above app-level toasts and popovers. */
  zIndex?: number
  labels?: Partial<Record<
    "cancel" | "title" | "done" | "busy" | "rotate" | "original" | "free" | "unavailable",
    string
  >>
}

export function CropDialog({
  open,
  file,
  onClose,
  defaultAspect = "free",
  outputQuality = 0.92,
  onApplyRegion,
  toolbarSlot,
  hideOriginal = false,
  zIndex,
  labels = {},
}: CropDialogProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null)
  const [aspectId, setAspectId] = useState(defaultAspect)
  const [busy, setBusy] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [ready, setReady] = useState(false)
  const lightboxRef = useRef<HTMLDivElement>(null)
  const cropperRef = useRef<CropperRef | null>(null)

  // Object URL lifecycle
  useEffect(() => {
    if (!open) return
    setImageUrl(null)
    const url = URL.createObjectURL(file)
    setAspectId(defaultAspect)
    setUnavailable(false)
    setReady(false)
    const img = new Image()
    img.onload = () => {
      setUnavailable(img.naturalWidth * img.naturalHeight > MAX_PIXEL_GUARD)
      setImageUrl(url)
    }
    img.onerror = () => {
      setUnavailable(true)
      setImageUrl(url)
    }
    img.src = url
    return () => {
      img.onload = img.onerror = null
      URL.revokeObjectURL(url)
    }
  }, [open, file, defaultAspect])

  const aspectRatio =
    ASPECT_PRESETS.find((p) => p.id === aspectId)?.aspect ?? undefined

  // Aspect preset değişirse stencil koordinatlarını yeni aspect'e snap'le
  useEffect(() => {
    const cropper = cropperRef.current
    if (!cropper || !ready || aspectRatio === undefined) return
    const state = cropper.getState()
    const c = state?.coordinates
    if (!c) return
    const newWidth = c.width
    const newHeight = c.width / aspectRatio
    cropper.setCoordinates({ width: newWidth, height: newHeight })
  }, [aspectRatio, aspectId, ready])

  const handleApply = useCallback(async () => {
    const cropper = cropperRef.current
    if (!cropper || !ready || unavailable) return
    if (onApplyRegion) {
      const state = cropper.getState()
      if (!state?.coordinates) return
      onApplyRegion({
        ...state.coordinates,
        source: { ...state.imageSize },
        rotate: state.transforms.rotate,
        flip: { ...state.transforms.flip },
      })
      return
    }
    setBusy(true)
    try {
      const canvas = cropper.getCanvas({ imageSmoothingQuality: "high" })
      if (!canvas) {
        setBusy(false)
        return
      }
      const outputMime =
        file.type === "image/png" ? "image/png" : "image/jpeg"
      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(
          (b) => resolve(b),
          outputMime,
          outputMime === "image/jpeg" ? outputQuality : undefined,
        )
      })
      if (!blob) {
        setBusy(false)
        return
      }
      const ext = blob.type === "image/png" ? "png" : "jpg"
      const baseName = file.name.replace(/\.[^.]+$/, "")
      const cropped = new File([blob], `${baseName}.${ext}`, {
        type: blob.type,
      })
      onClose(cropped)
    } finally {
      setBusy(false)
    }
  }, [file, onClose, outputQuality, onApplyRegion, ready, unavailable])

  const handleUseOriginal = useCallback(() => onClose(file), [file, onClose])
  const handleCancel = useCallback(() => onClose(null), [onClose])
  const handleRotate = useCallback(() => {
    cropperRef.current?.rotateImage(90)
  }, [])

  useEffect(() => {
    if (!open || !imageUrl) return
    const previous = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    lightboxRef.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = overflow
      if (previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [open, imageUrl])

  // ESC kapat, R rotate
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const root = lightboxRef.current
      if (root && e.key === "Tab") {
        const buttons = root.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], [tabindex="0"]:not(:disabled)',
        )
        const first = buttons[0]
        const last = buttons[buttons.length - 1]
        if (!first || !last) return
        const target = document.activeElement
        if (!root.contains(target) || target === root || target === (e.shiftKey ? first : last)) {
          e.preventDefault()
          const next = e.shiftKey ? last : first
          next.focus()
        }
        return
      }
      if (busy || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) handleCancel()
        return
      }
      if (e.target instanceof HTMLElement &&
          e.target.closest('input, textarea, [contenteditable="true"]')) return
      if (e.key === "r" || e.key === "R") {
        e.preventDefault()
        handleRotate()
      }
    }
    // Escape belongs to the editor before any underlying upload popover.
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [open, busy, handleCancel, handleRotate])

  return (
    <AnimatePresence>
      {open && imageUrl && (
        <motion.div
          key="backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          // Inline color — host app'in tema değişkenleri text-white
          // utility'sini override etse bile child icon/text bu rengi
          // inherit eder (rotate ikonu, chip metinleri vs).
          ref={lightboxRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label={labels.title ?? "Crop"}
          style={{ color: "#ffffff", zIndex }}
          className="fixed inset-0 z-[60] flex flex-col overflow-hidden overscroll-none bg-black outline-none"
        >
          {/* Header — iOS Photos: Cancel sol / başlık orta / Done sağ */}
          <header
            className="grid shrink-0 grid-cols-[1fr_minmax(0,2fr)_1fr] items-center gap-1 px-2 py-3 sm:px-4"
            style={{
              paddingTop: "max(env(safe-area-inset-top), 12px)",
              borderBottom: "1px solid rgba(255,255,255,0.08)",
              background: "rgba(0,0,0,0.4)",
              backdropFilter: "blur(8px)",
            }}
          >
            <button
              type="button"
              onClick={handleCancel}
              disabled={busy}
              style={{ color: "rgba(255,255,255,0.85)" }}
              className="justify-self-start rounded-full px-3 py-2 text-sm transition-colors hover:bg-white/10 disabled:opacity-50"
            >
              {labels.cancel ?? "Cancel"}
            </button>
            <div className="flex min-w-0 flex-col items-center text-center">
              <span className="max-w-full truncate text-sm font-semibold">{labels.title ?? "Crop"}</span>
              <span
                style={{ color: "rgba(255,255,255,0.5)" }}
                className="w-full max-w-xs truncate text-[11px]"
              >
                {file.name}
              </span>
            </div>
            <button
              type="button"
              onClick={handleApply}
              disabled={busy || unavailable || !ready}
              style={{ backgroundColor: "#fff", color: "#0a0a0a" }}
              className="justify-self-end rounded-full px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {busy ? (labels.busy ?? "Cropping…") : (labels.done ?? "Done")}
            </button>
          </header>

          {/* Main: cropper full bleed */}
          <div className="relative flex-1 min-h-0 bg-black">
            {unavailable ? (
              <div
                style={{ color: "rgba(255,255,255,0.7)" }}
                className="flex h-full w-full items-center justify-center p-6 text-center text-sm"
              >
                {labels.unavailable ?? "This image cannot be cropped in your browser."}
              </div>
            ) : (
              <Cropper
                ref={cropperRef}
                src={imageUrl}
                onReady={() => setReady(true)}
                onError={() => setUnavailable(true)}
                checkOrientation={!onApplyRegion}
                stencilProps={{
                  aspectRatio: aspectRatio,
                }}
                className="sentroy-mobile-cropper"
              />
            )}
          </div>

          {/* Bottom toolbar — aspect chips (sol) + rotate (sağ).
              iOS Photos pattern. */}
          <footer
            className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-3"
            style={{
              paddingBottom: "max(env(safe-area-inset-bottom), 12px)",
              borderTop: "1px solid rgba(255,255,255,0.08)",
              background: "rgba(0,0,0,0.4)",
              backdropFilter: "blur(8px)",
            }}
          >
            <div
              className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
              style={{ scrollbarWidth: "none" }}
            >
              {ASPECT_PRESETS.map((p) => {
                const active = aspectId === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!ready || busy}
                    onClick={() => setAspectId(p.id)}
                    style={
                      active
                        ? { backgroundColor: "#fff", color: "#0a0a0a" }
                        : { color: "rgba(255,255,255,0.7)" }
                    }
                    className={
                      "shrink-0 rounded-full px-3 py-1.5 text-xs transition-colors " +
                      (active ? "font-medium" : "hover:bg-white/10")
                    }
                  >
                    {p.id === "free" ? (labels.free ?? p.label) : p.label}
                  </button>
                )
              })}
            </div>
            <div
              className="mx-2 hidden h-5 w-px md:block"
              style={{ background: "rgba(255,255,255,0.15)" }}
            />
            <button
              type="button"
              onClick={handleRotate}
              title={(labels.rotate ?? "Rotate") + " (R)"}
              aria-label={labels.rotate ?? "Rotate"}
              disabled={!ready || busy}
              style={{ color: "rgba(255,255,255,0.85)" }}
              className="inline-flex shrink-0 size-9 items-center justify-center rounded-full transition-colors hover:bg-white/10"
            >
              <RotateIcon />
            </button>
            {(toolbarSlot || !hideOriginal) && (
              <div className="flex w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 lg:ml-auto lg:w-auto">
                {toolbarSlot}
                {!hideOriginal && (
                  <button
                    type="button"
                    onClick={handleUseOriginal}
                    disabled={busy}
                    className="shrink-0 rounded-full bg-white/10 px-4 py-2 text-xs font-medium transition-colors hover:bg-white/20 disabled:opacity-50"
                  >
                    {labels.original ?? "Use original"}
                  </button>
                )}
              </div>
            )}
          </footer>

          {/* Cropper container sizing — paketin kendi style.css'i çoğu
              görseli sağlar; bizim sadece full-bleed boyutlama. Cropper'ın
              ana rengini (stencil border + handler accent) `color`
              property'si üzerinden geçir; root'a beyaz set ettik. */}
          <style>{`
            .sentroy-mobile-cropper {
              height: 100%;
              width: 100%;
              background: #000;
              color: #fff;
            }
          `}</style>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function RotateIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 4v5h-5" />
    </svg>
  )
}
