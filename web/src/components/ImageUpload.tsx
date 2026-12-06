"use client";

import { useRef, useState } from "react";

const MAX_BYTES = 2 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** Coin image picker: click or drop a file, it uploads straight away and reports the hosted link. */
export function ImageUpload({
  value,
  onChange,
  onBusy,
}: {
  value: string;
  onChange: (url: string) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<string | null>(null);

  async function upload(file: File | undefined) {
    if (!file || busy) return;
    setError(null);
    if (!TYPES.includes(file.type)) return setError("Use a PNG, JPG, GIF or WebP image.");
    if (file.size > MAX_BYTES) return setError("Image is larger than 2 MB.");
    const previewUrl = URL.createObjectURL(file);
    setLocal(previewUrl);
    setBusy(true);
    onBusy?.(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? "Upload failed. Try again.");
      onChange(data.url);
    } catch (e) {
      setLocal(null);
      onChange("");
      setError(e instanceof Error ? e.message : "Upload failed. Try again.");
    } finally {
      URL.revokeObjectURL(previewUrl);
      setLocal(null);
      setBusy(false);
      onBusy?.(false);
      if (input.current) input.current.value = "";
    }
  }

  const shown = local ?? value;

  return (
    <div>
      <div
        className={`flex items-center gap-4 rounded-2xl border border-dashed p-4 transition-colors ${over ? "border-coral bg-coral/10" : "border-line"}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void upload(e.dataTransfer.files?.[0]);
        }}
      >
        <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-white/5">
          {shown ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={shown} alt="" className={`h-full w-full object-cover ${busy ? "opacity-50" : ""}`} />
          ) : (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M12 16V5m0 0-4 4m4-4 4 4M5 19h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-muted" />
            </svg>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{busy ? "Uploading…" : value ? "Image uploaded" : "Drop an image here"}</p>
          <p className="text-xs text-muted">PNG, JPG, GIF or WebP, up to 2 MB. Square works best.</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => input.current?.click()}>
            {value ? "Replace" : "Choose file"}
          </button>
          {value && !busy && (
            <button type="button" className="btn btn-ghost" onClick={() => onChange("")}>
              Remove
            </button>
          )}
        </div>
        <input
          ref={input}
          id="image"
          type="file"
          accept={TYPES.join(",")}
          className="sr-only"
          onChange={(e) => void upload(e.target.files?.[0])}
        />
      </div>
      {error && <p className="mt-1 text-sm text-down" role="alert">{error}</p>}
    </div>
  );
}
