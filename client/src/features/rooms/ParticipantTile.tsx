import { useEffect, useRef, useState } from 'react';
import { Participant } from './participantUtils';

export type { Participant };

const MuteIcon = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M9 9v6h4l5 5V4l-5 5H9z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M2 2l20 20" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CameraOffIcon = () => (
  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M15 10l4-3v10l-4-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M2 2l20 20" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export default function ParticipantTile({
  participant,
  isStrip = false,
}: {
  participant?: Participant | null;
  isStrip?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const attachedAudioTrackIdRef = useRef<string | null>(null);
  const [hasLiveVideoFrame, setHasLiveVideoFrame] = useState(false);

  const participantId = participant?.id;
  const participantStream = participant?.stream;
  const cameraOff = Boolean(participant?.cameraOff);
  const isSelf = Boolean(participant?.isSelf);
  const isSpeaking = Boolean(participant?.isSpeaking);
  const handRaised = Boolean(participant && participant.handRaised);
  const name = participant?.name || 'Anonymous';
  const isMuted = Boolean(participant?.isMuted);

  // Attach video stream to video element when stream is present and camera is on
  useEffect(() => {
    if (!videoRef.current) return;

    if (!participantStream || cameraOff) {
      videoRef.current.srcObject = null;
      setHasLiveVideoFrame(false);
      return;
    }

    const videoEl = videoRef.current;
    const stream = participantStream as MediaStream;

    const tryPlay = () => {
      if (!videoRef.current) return;
      const playPromise = videoRef.current.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (err?.name !== 'AbortError') {
            console.warn(`[ParticipantTile:${participantId}] video.play() notice:`, err?.message || err);
          }
        });
      }
    };

    const evaluateVideoTracks = () => {
      const vTracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
      const activeTrack = vTracks.find((t) => t.readyState === 'live' && t.enabled && !t.muted);
      setHasLiveVideoFrame(Boolean(activeTrack) || isSelf);
      if (vTracks.some((t) => t.readyState === 'live')) {
        tryPlay();
      }
    };

    try {
      // Always mute the video element so browser autoplay policy never blocks video rendering;
      // audio for remote participants is played via the dedicated audio element.
      videoRef.current.muted = true;
      if (videoRef.current.srcObject !== stream) {
        videoRef.current.srcObject = stream;
      }
      const vTracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
      console.log(`[ParticipantTile:${participantId}] Attached video stream`, {
        isSelf,
        videoTracks: vTracks.map((t) => ({
          id: t.id,
          readyState: t.readyState,
          enabled: t.enabled,
          muted: t.muted,
        })),
      });
      evaluateVideoTracks();
      tryPlay();
    } catch (err) {
      console.warn(`[ParticipantTile:${participantId}] Failed to attach video stream:`, err);
    }

    const handlePlaying = () => {
      setHasLiveVideoFrame(true);
    };

    const handleLoadedMetadata = () => {
      tryPlay();
      evaluateVideoTracks();
    };

    const trackedVideoTracks = typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks() : [];
    const handleTrackUnmute = () => {
      console.log(`[ParticipantTile:${participantId}] Video track unmuted`);
      evaluateVideoTracks();
      tryPlay();
    };
    const handleTrackEnded = () => {
      evaluateVideoTracks();
    };
    const handleStreamTrackChange = () => {
      if (videoRef.current && videoRef.current.srcObject !== stream) {
        videoRef.current.srcObject = stream;
      }
      evaluateVideoTracks();
      tryPlay();
    };

    videoEl.addEventListener('playing', handlePlaying);
    videoEl.addEventListener('loadeddata', handlePlaying);
    videoEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    trackedVideoTracks.forEach((t) => {
      t.onunmute = handleTrackUnmute;
      t.addEventListener('ended', handleTrackEnded);
    });
    if (typeof stream.addEventListener === 'function') {
      stream.addEventListener('addtrack', handleStreamTrackChange);
      stream.addEventListener('removetrack', handleStreamTrackChange);
    }

    return () => {
      videoEl.removeEventListener('playing', handlePlaying);
      videoEl.removeEventListener('loadeddata', handlePlaying);
      videoEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
      trackedVideoTracks.forEach((t) => {
        if (t.onunmute === handleTrackUnmute) {
          t.onunmute = null;
        }
        t.removeEventListener('ended', handleTrackEnded);
      });
      if (typeof stream.removeEventListener === 'function') {
        stream.removeEventListener('addtrack', handleStreamTrackChange);
        stream.removeEventListener('removetrack', handleStreamTrackChange);
      }
    };
  }, [participantId, participantStream, cameraOff, isSelf]);

  // For remote participants, play audio even if camera is off
  useEffect(() => {
    const audioEl = audioRef.current;
    if (!audioEl || isSelf) return;

    let cleanupFns: Array<() => void> = [];
    let gestureRetryAttached = false;

    const applyPreferredSink = () => {
      try {
        const preferredOut = localStorage.getItem('linkup_preferred_audio_output');
        if (
          preferredOut &&
          preferredOut !== 'default' &&
          !preferredOut.startsWith('audiooutput-') &&
          typeof (audioEl as any).setSinkId === 'function'
        ) {
          (audioEl as any).setSinkId(preferredOut).catch(() => {});
        }
      } catch {
        // ignore storage errors
      }
    };

    const tryPlayAudio = () => {
      audioEl.muted = false;
      audioEl.volume = 1;
      const playPromise = audioEl.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err: any) => {
          if (err?.name !== 'AbortError') {
            console.warn(`[Audio] Playback blocked or interrupted for ${name} (${participantId}):`, err?.name || err);
          }
          if (!gestureRetryAttached && typeof window !== 'undefined') {
            gestureRetryAttached = true;
            const retryOnGesture = () => {
              gestureRetryAttached = false;
              window.removeEventListener('pointerdown', retryOnGesture);
              window.removeEventListener('keydown', retryOnGesture);
              audioEl.muted = false;
              audioEl.play().catch(() => {});
            };
            window.addEventListener('pointerdown', retryOnGesture, { once: true });
            window.addEventListener('keydown', retryOnGesture, { once: true });
            cleanupFns.push(() => {
              window.removeEventListener('pointerdown', retryOnGesture);
              window.removeEventListener('keydown', retryOnGesture);
            });
          }
        });
      }
    };

    const bindAudioTrack = () => {
      if (!participantStream) {
        attachedAudioTrackIdRef.current = null;
        audioEl.srcObject = null;
        return;
      }

      try {
        const stream = participantStream as MediaStream;
        const audioTracks = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
        const liveAudioTrack = audioTracks.find((t) => t.readyState === 'live') || audioTracks[0];

        if (!liveAudioTrack) {
          return;
        }

        // Only replace srcObject when the underlying audio track actually changes so
        // video track updates don't interrupt ongoing audio playback.
        if (attachedAudioTrackIdRef.current !== liveAudioTrack.id || !audioEl.srcObject) {
          attachedAudioTrackIdRef.current = liveAudioTrack.id;
          audioEl.srcObject = new MediaStream([liveAudioTrack]);
          applyPreferredSink();
          console.log(
            `[Audio] Attached remote audio track for ${name} (${participantId}): trackId=${liveAudioTrack.id}, muted=${liveAudioTrack.muted}, enabled=${liveAudioTrack.enabled}`
          );
        }

        if (audioEl.paused) {
          tryPlayAudio();
        }

        const handleUnmute = () => {
          console.log(`[Audio] Remote audio track unmuted for ${name} (${participantId})`);
          tryPlayAudio();
        };
        liveAudioTrack.addEventListener('unmute', handleUnmute);
        cleanupFns.push(() => {
          liveAudioTrack.removeEventListener('unmute', handleUnmute);
        });
      } catch {
        // ignore audio attach errors
      }
    };

    bindAudioTrack();

    const stream = participantStream as MediaStream | null | undefined;
    if (stream && typeof stream.addEventListener === 'function') {
      const handleAddTrack = (e: MediaStreamTrackEvent) => {
        if (e.track?.kind === 'audio') {
          bindAudioTrack();
        }
      };
      stream.addEventListener('addtrack', handleAddTrack);
      cleanupFns.push(() => {
        stream.removeEventListener('addtrack', handleAddTrack);
      });
    }

    const handleSinkChanged = (e: Event) => {
      const deviceId = (e as CustomEvent<{ deviceId?: string }>)?.detail?.deviceId;
      if (deviceId && typeof (audioEl as any).setSinkId === 'function') {
        (audioEl as any).setSinkId(deviceId).catch(() => {});
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('linkup:audio-output-changed', handleSinkChanged);
      cleanupFns.push(() => {
        window.removeEventListener('linkup:audio-output-changed', handleSinkChanged);
      });
    }

    return () => {
      cleanupFns.forEach((fn) => fn());
    };
  }, [participantStream, isSelf, participantId, name]);

  if (!participant || !participantId) {
    return null;
  }

  const ringClass = isSpeaking ? 'ring-4 ring-indigo-400' : 'ring-0';

  return (
    <div
      id={`participant-tile-${participantId}`}
      data-testid={`participant-tile-${participantId}`}
      className={`relative bg-slate-900 rounded-xl overflow-hidden shadow-md border border-slate-800 ${ringClass} ${
        isStrip ? 'w-44 shrink-0' : 'w-full'
      }`}
    >
      {/* Remote participant audio (plays continuously even if video is off, muted for self to prevent echo) */}
      {!isSelf && (
        <audio
          ref={audioRef}
          autoPlay
          playsInline
          className="hidden"
          data-testid={`participant-audio-${participantId}`}
        />
      )}

      {/* Hand raised indicator badge (US-PERM-07, FR-4.8) */}
      {handRaised && (
        <div
          id={`participant-hand-raised-${participantId}`}
          data-testid={`participant-hand-raised-${participantId}`}
          className="absolute top-2 right-2 px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[11px] font-bold flex items-center gap-1 shadow-md z-10 animate-bounce"
          title={`${name} raised hand`}
        >
          <span>✋</span>
        </div>
      )}

      {cameraOff ? (
        <div
          className={`flex items-center justify-center w-full bg-slate-800/90 ${
            isStrip ? 'h-28' : 'h-36 sm:h-40'
          }`}
        >
          <div className="w-10 h-10 rounded-full bg-slate-700 border border-slate-600 flex items-center justify-center text-white font-bold text-sm shadow">
            {(name.charAt(0) || '?').toUpperCase()}
          </div>
        </div>
      ) : (
        <div className={`relative w-full ${isStrip ? 'h-28' : 'h-36 sm:h-40'} bg-black`}>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-cover bg-black"
          />
          {!isSelf && !hasLiveVideoFrame && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-slate-900/85 text-slate-300 pointer-events-none">
              <div className="w-9 h-9 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-white font-bold text-xs shadow">
                {(name.charAt(0) || '?').toUpperCase()}
              </div>
              <span className="text-[10px] font-medium text-slate-400">Connecting video…</span>
            </div>
          )}
        </div>
      )}

      <div className="absolute left-0 right-0 bottom-0 p-2 bg-gradient-to-t from-black/85 via-black/50 to-transparent flex items-center justify-between">
        <div className="text-xs font-medium text-white truncate max-w-[100px]">
          {name} {isSelf ? '(You)' : ''}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {isMuted && (
            <div
              className="text-white/80"
              data-testid={`participant-muted-${participantId}`}
              title="Microphone muted"
            >
              <MuteIcon />
            </div>
          )}
          {cameraOff && (
            <div
              className="text-white/80"
              data-testid={`participant-camera-off-${participantId}`}
              title="Camera off"
            >
              <CameraOffIcon />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
