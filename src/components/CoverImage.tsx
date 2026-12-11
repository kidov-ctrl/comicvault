import React, { useEffect, useRef, useState } from 'react';
import { BookOpen } from 'lucide-react';
import { fetchCoverBlob } from '../services/googleDrive';

const objectUrlCache = new Map<string, string>();

interface CoverImageProps {
  coverPath: string | null;
  alt: string;
  accessToken: string;
  rootFolderId: string;
  className?: string;
}

export const CoverImage: React.FC<CoverImageProps> = ({
  coverPath,
  alt,
  accessToken,
  rootFolderId,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(() =>
    coverPath ? objectUrlCache.get(coverPath) ?? null : null,
  );
  const [isVisible, setIsVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!coverPath) {
      setSrc(null);
      return;
    }
    const cached = objectUrlCache.get(coverPath);
    if (cached) {
      setSrc(cached);
    } else {
      setSrc(null);
    }
  }, [coverPath]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '250px' },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [coverPath]);

  useEffect(() => {
    if (!isVisible || !coverPath || src || failed) return;

    let cancelled = false;
    fetchCoverBlob(accessToken, rootFolderId, coverPath).then((blob) => {
      if (cancelled) return;
      if (!blob) {
        setFailed(true);
        return;
      }
      let url = objectUrlCache.get(coverPath);
      if (!url) {
        url = URL.createObjectURL(blob);
        objectUrlCache.set(coverPath, url);
      }
      setSrc(url);
    });

    return () => {
      cancelled = true;
    };
  }, [isVisible, coverPath, src, failed, accessToken, rootFolderId]);

  return (
    <div
      ref={containerRef}
      className={`relative overflow-hidden bg-zinc-900 ${className}`}
    >
      {src ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
        />
      ) : !coverPath || failed ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-zinc-800 to-zinc-950 p-3 text-center text-zinc-500">
          <BookOpen className="h-8 w-8 opacity-40" />
          <span className="line-clamp-2 text-[11px] font-medium opacity-60">{alt}</span>
        </div>
      ) : (
        <div className="h-full w-full animate-pulse bg-zinc-800/80" />
      )}
    </div>
  );
};
