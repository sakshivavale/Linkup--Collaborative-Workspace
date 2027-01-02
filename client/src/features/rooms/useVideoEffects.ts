import { useEffect, useRef, useState, useCallback } from 'react';

export type BackgroundEffect =
  | 'none'
  | 'slight-blur'
  | 'strong-blur'
  | 'office-modern'
  | 'cozy-library'
  | 'minimal-desk'
  | 'loft-studio'
  | 'plants-room'
  | 'classroom';

export type FilterEffect = 'none' | 'warm' | 'cool' | 'vintage' | 'bw';

export interface VideoEffectsSettings {
  background: BackgroundEffect;
  filter: FilterEffect;
  brightness: number; // 50 to 150 (100 = default)
  smoothness: number; // 0 to 100 (0 = default)
}

export const DEFAULT_VIDEO_EFFECTS: VideoEffectsSettings = {
  background: 'none',
  filter: 'none',
  brightness: 100,
  smoothness: 0,
};

const STORAGE_KEY = 'linkup_video_effects';

export interface PresetBackgroundItem {
  id: BackgroundEffect;
  label: string;
  url: string;
}

export const PRESET_BACKGROUNDS: PresetBackgroundItem[] = [
  {
    id: 'office-modern',
    label: 'Modern Office',
    url: 'https://images.unsplash.com/photo-1497366216548-37526070297c?auto=format&fit=crop&w=960&q=80',
  },
  {
    id: 'cozy-library',
    label: 'Study Library',
    url: 'https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&w=960&q=80',
  },
  {
    id: 'minimal-desk',
    label: 'Minimalist Desk',
    url: 'https://images.unsplash.com/photo-1497215728101-856f4ea42174?auto=format&fit=crop&w=960&q=80',
  },
  {
    id: 'loft-studio',
    label: 'Loft Studio',
    url: 'https://images.unsplash.com/photo-1524758631624-e2822e304c36?auto=format&fit=crop&w=960&q=80',
  },
  {
    id: 'plants-room',
    label: 'Bright Plants',
    url: 'https://images.unsplash.com/photo-1545241047-6083a3684587?auto=format&fit=crop&w=960&q=80',
  },
  {
    id: 'classroom',
    label: 'Classroom',
    url: 'https://images.unsplash.com/photo-1580582932707-520aed937b7b?auto=format&fit=crop&w=960&q=80',
  },
];

export function loadVideoEffects(): VideoEffectsSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_VIDEO_EFFECTS;
    const parsed = JSON.parse(raw);
    return {
      background: parsed.background || 'none',
      filter: parsed.filter || 'none',
      brightness: typeof parsed.brightness === 'number' ? parsed.brightness : 100,
      smoothness: typeof parsed.smoothness === 'number' ? parsed.smoothness : 0,
    };
  } catch {
    return DEFAULT_VIDEO_EFFECTS;
  }
}

export function saveVideoEffects(settings: VideoEffectsSettings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function buildCssFilter(settings: VideoEffectsSettings): string {
  const parts: string[] = [];
  if (settings.brightness !== 100) {
    parts.push(`brightness(${settings.brightness}%)`);
  }
  switch (settings.filter) {
    case 'warm':
      parts.push('sepia(0.28) saturate(1.25)');
      break;
    case 'cool':
      parts.push('hue-rotate(185deg) saturate(0.85) contrast(1.05)');
      break;
    case 'vintage':
      parts.push('sepia(0.55) contrast(1.1) brightness(0.95)');
      break;
    case 'bw':
      parts.push('grayscale(1) contrast(1.1)');
      break;
    default:
      break;
  }
  if (settings.smoothness > 0) {
    // Subtle soft-focus touch-up
    const blurPx = (settings.smoothness / 100) * 1.4;
    parts.push(`blur(${blurPx.toFixed(2)}px)`);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function hasActiveEffects(settings: VideoEffectsSettings): boolean {
  return (
    settings.background !== 'none' ||
    settings.filter !== 'none' ||
    settings.brightness !== 100 ||
    settings.smoothness > 0
  );
}

/**
 * Processes a raw MediaStream through an offscreen canvas with optional
 * MediaPipe SelfieSegmentation (blur / virtual background), color filters,
 * brightness, and smoothness, returning a `canvas.captureStream(30)` MediaStream.
 */
export function useVideoEffects(sourceStream: MediaStream | null) {
  const [settings, setSettings] = useState<VideoEffectsSettings>(loadVideoEffects);
  const [processedStream, setProcessedStream] = useState<MediaStream | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const segmentationRef = useRef<any>(null);
  const rafRef = useRef<number | null>(null);
  const capturedStreamRef = useRef<MediaStream | null>(null);

  const updateSettings = useCallback((patch: Partial<VideoEffectsSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveVideoEffects(next);
      return next;
    });
  }, []);

  // Load preset background image when selected
  useEffect(() => {
    const preset = PRESET_BACKGROUNDS.find((b) => b.id === settings.background);
    if (!preset) {
      bgImageRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      bgImageRef.current = img;
    };
    img.src = preset.url;
  }, [settings.background]);

  const active = hasActiveEffects(settings);

  useEffect(() => {
    if (!sourceStream || !active) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (capturedStreamRef.current) {
        capturedStreamRef.current.getTracks().forEach((t) => t.stop());
        capturedStreamRef.current = null;
      }
      setProcessedStream(null);
      return;
    }

    let cancelled = false;

    const canvas = canvasRef.current || document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    canvasRef.current = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const video = videoRef.current || document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = sourceStream;
    video.play().catch(() => {});
    videoRef.current = video;

    const stream = canvas.captureStream(30);
    // Preserve audio tracks from sourceStream if any
    sourceStream.getAudioTracks().forEach((t) => stream.addTrack(t));
    capturedStreamRef.current = stream;
    setProcessedStream(stream);

    // Lazy-init MediaPipe SelfieSegmentation when background segmentation is needed
    const initSegmentation = async () => {
      if (segmentationRef.current) return segmentationRef.current;
      try {
        const mp = await import('@mediapipe/selfie_segmentation');
        const SelfieSegmentation =
          mp.SelfieSegmentation || (window as any).SelfieSegmentation;
        if (!SelfieSegmentation) return null;
        const seg = new SelfieSegmentation({
          locateFile: (file: string) =>
            `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`,
        });
        seg.setOptions({ modelSelection: 1 });
        seg.onResults((results: any) => {
          if (cancelled || !ctx) return;
          const s = settingsRef.current;
          const w = canvas.width;
          const h = canvas.height;

          ctx.save();
          ctx.clearRect(0, 0, w, h);

          // 1. Draw person mask
          ctx.drawImage(results.segmentationMask, 0, 0, w, h);

          // 2. Draw foreground person inside mask
          ctx.globalCompositeOperation = 'source-in';
          ctx.filter = buildCssFilter(s);
          ctx.drawImage(results.image, 0, 0, w, h);

          // 3. Draw background behind person
          ctx.globalCompositeOperation = 'destination-over';
          if (s.background === 'slight-blur') {
            ctx.filter = 'blur(6px)';
            ctx.drawImage(results.image, 0, 0, w, h);
          } else if (s.background === 'strong-blur') {
            ctx.filter = 'blur(16px)';
            ctx.drawImage(results.image, 0, 0, w, h);
          } else if (bgImageRef.current) {
            ctx.filter = 'none';
            ctx.drawImage(bgImageRef.current, 0, 0, w, h);
          } else {
            ctx.filter = 'none';
            ctx.drawImage(results.image, 0, 0, w, h);
          }

          ctx.restore();
        });
        segmentationRef.current = seg;
        return seg;
      } catch {
        return null;
      }
    };

    const renderFrame = async () => {
      if (cancelled) return;
      const s = settingsRef.current;

      if (video.readyState >= 2) {
        if (s.background !== 'none') {
          const seg = await initSegmentation();
          if (seg && !cancelled) {
            try {
              await seg.send({ image: video });
            } catch {
              // fallback to raw frame
              ctx.save();
              ctx.filter = buildCssFilter(s);
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              ctx.restore();
            }
          } else {
            ctx.save();
            ctx.filter = buildCssFilter(s);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            ctx.restore();
          }
        } else {
          ctx.save();
          ctx.filter = buildCssFilter(s);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          ctx.restore();
        }
      }

      if (!cancelled) {
        rafRef.current = requestAnimationFrame(renderFrame);
      }
    };

    rafRef.current = requestAnimationFrame(renderFrame);

    return () => {
      cancelled = true;
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [sourceStream, active]);

  return {
    settings,
    updateSettings,
    processedStream: active ? processedStream : sourceStream,
    hasActiveEffects: active,
  };
}
