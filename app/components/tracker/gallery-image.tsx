"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type RefObject } from "react";
import { acquireGalleryImage, discardBrokenImage, galleryStore } from "../../lib/gallery-cache";

// A thumbnail strip can contain 60 images. One observer can watch all
// of them, including replacements while swiping through a group.
let observer: IntersectionObserver | undefined;
const waiting = new Map<Element, () => void>();
function observeThumbnail(element: HTMLImageElement, load: () => void) {
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const start = waiting.get(entry.target);
      if (!start) continue;
      waiting.delete(entry.target);
      observer?.unobserve(entry.target);
      start();
    }
  }, { rootMargin: "200px" });
  waiting.set(element, load);
  observer.observe(element);
  return () => {
    if (waiting.delete(element)) observer?.unobserve(element);
  };
}

type Props = Omit<ComponentPropsWithoutRef<"img">, "src"> & {
  src: string;
  fallback?: string;
  imageRef?: RefObject<HTMLImageElement | null>;
};

export function GalleryImage({ src, alt, imageRef, fallback, loading, onError, ...props }: Props) {
  const localRef = useRef<HTMLImageElement>(null);
  const ref = imageRef ?? localRef;
  const [failed, setFailed] = useState("");
  const url = failed === src && fallback ? fallback : src;
  const managed = !!galleryStore(url);
  useEffect(() => {
    const element = ref.current;
    if (!element || !managed) return;
    let active = true;
    let resource: ReturnType<typeof acquireGalleryImage>;
    function load(image: HTMLImageElement) {
      if (!active) return;
      resource = acquireGalleryImage(url);
      if (!resource) image.src = url;
      else void resource.url.then(value => { if (active) image.src = value; });
    }
    let stopObserving: (() => void) | undefined;
    if (loading === "lazy" && typeof IntersectionObserver !== "undefined") {
      stopObserving = observeThumbnail(element, () => load(element));
    } else load(element);
    return () => {
      active = false;
      stopObserving?.();
      resource?.release();
    };
  }, [url, ref, managed, loading]);
  return <img {...props} alt={alt ?? ""} key={url} ref={ref} src={managed ? undefined : url} loading={loading}
    onError={event => {
      if (managed && event.currentTarget.src.startsWith("blob:")) void discardBrokenImage(url);
      if (fallback && fallback !== url) setFailed(src);
      else onError?.(event);
    }} />;
}
