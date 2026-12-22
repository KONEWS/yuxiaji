"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type RefObject } from "react";
import { acquireGalleryImage, discardBrokenImage, galleryStore } from "../../lib/gallery-cache";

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
    let observer: IntersectionObserver | undefined;
    if (loading === "lazy" && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        load(element);
      }, { rootMargin: "200px" });
      observer.observe(element);
    } else load(element);
    return () => {
      active = false;
      observer?.disconnect();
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
