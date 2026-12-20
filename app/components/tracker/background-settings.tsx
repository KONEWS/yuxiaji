"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { defaultBackgroundTransform, type BackgroundTransform } from "../../lib/cover-framing";
import { CoverPositionEditor } from "./cover-position-editor";
import { ActionButton } from "./ui";

type BackgroundProps = {
  src: string;
  transform: BackgroundTransform;
  setTransform: (next: BackgroundTransform) => void;
  softness: number;
  setSoftness: (value: number) => void;
  upload: (file?: File) => void;
  uploading: boolean;
  ready: boolean;
};

export default function BackgroundSettings({ src, transform, setTransform, softness, setSoftness, upload, uploading, ready }: BackgroundProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [ratio, setRatio] = useState(16 / 9);
  const [previewFade, setPreviewFade] = useState(false);

  // Match the actual fixed background, including mobile browser chrome and orientation changes.
  useLayoutEffect(() => {
    const frame = document.querySelector(".custom-background");
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setRatio(width / height);
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [src]);

  return <fieldset className="preferences-background" disabled={!ready || uploading} aria-label="背景图片设置">
    <input hidden ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif"
      onChange={event => { upload(event.target.files?.[0]); event.currentTarget.value = ""; }} />
    {src ? <>
      <div className="background-editor" inert={!ready || uploading} data-mirror-x={transform.mirrorX} data-mirror-y={transform.mirrorY}
        data-faded={previewFade} style={{ "--cover-frame-ratio": ratio } as CSSProperties}>
        <CoverPositionEditor key={src} src={src} subject="背景" alt="背景位置预览"
          zoom={transform.coverZoom} offsetX={transform.coverOffsetX} offsetY={transform.coverOffsetY}
          mirrored={transform.mirrorX || transform.mirrorY}
          onReset={() => setTransform(defaultBackgroundTransform)}
          onChange={(_, __, coverZoom, coverOffsetX, coverOffsetY) => setTransform({ ...transform, coverZoom, coverOffsetX, coverOffsetY })} />
      </div>
      <div className="background-mirrors">
        {(["mirrorX", "mirrorY"] as const).map(axis =>
          <ActionButton key={axis} aria-pressed={transform[axis]} onClick={() => setTransform({ ...transform, [axis]: !transform[axis] })}>
            <svg viewBox="0 0 24 24" aria-hidden="true" style={{ rotate: axis === "mirrorY" ? "90deg" : undefined }}>
              <path d="M12 2v20" strokeDasharray="2 3" /><path d="M9 5v14H2zM15 5v14h7z" />
            </svg>
            {axis === "mirrorX" ? "水平镜像" : "垂直镜像"}
          </ActionButton>)}
      </div>
      <div className="background-fade">
        <label htmlFor="background-fade">背景淡化 <b>{softness}%</b></label>
        <label><input type="checkbox" checked={previewFade} onChange={event => setPreviewFade(event.target.checked)} />预览淡化</label>
        <input id="background-fade" type="range" min="35" max="94" value={softness}
          onChange={event => { setPreviewFade(true); setSoftness(Number(event.target.value)); }} />
      </div>
    </> : <div className="background-sample"><b>月下集</b></div>}
    <ActionButton variant={src ? "neutral" : "primary"} onClick={() => fileInput.current?.click()}>
      {uploading ? "正在上传…" : src ? "更换图片" : "选择图片"}
    </ActionButton>
    <small>支持 JPG、PNG、WebP 和 GIF，最大 8 MB。</small>
  </fieldset>;
}
