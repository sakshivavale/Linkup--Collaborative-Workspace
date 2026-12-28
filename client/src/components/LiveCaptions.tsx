import React, { useEffect, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import { Captions, Mic, MicOff, ChevronDown, AlertCircle, X } from 'lucide-react';

export interface SpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence: number;
}

export interface SpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  item(index: number): SpeechRecognitionAlternative;
  [index: number]: SpeechRecognitionAlternative;
}

export interface SpeechRecognitionResultList {
  readonly length: number;
  item(index: number): SpeechRecognitionResult;
  [index: number]: SpeechRecognitionResult;
}

export interface SpeechRecognitionEvent extends Event {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultList;
}

export interface SpeechRecognitionErrorEvent extends Event {
  readonly error: string;
  readonly message: string;
}

export interface SpeechRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface SpeechRecognitionConstructor {
  new (): SpeechRecognition;
}

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

export interface LiveCaption {
  en: string;
  mr: string;
  hi: string;
  timestamp: number;
}

export type CaptionLang = 'en' | 'mr' | 'hi';

export interface LiveCaptionsProps {
  socket: Socket;
  roomCode: string;
  isTeacher: boolean;
  onClose?: () => void;
}

const LANG_LABELS: Record<CaptionLang, string> = {
  en: 'English',
  mr: 'मराठी (Marathi)',
  hi: 'हिंदी (Hindi)',
};

export const LiveCaptions: React.FC<LiveCaptionsProps> = ({ socket, roomCode, isTeacher, onClose }) => {
  const [caption, setCaption] = useState<LiveCaption | null>(null);
  const [lang, setLang] = useState<CaptionLang>('mr');
  const [isListening, setIsListening] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const isListeningRef = useRef(false);
  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;

  // Subscribe to real-time live captions from the room socket
  useEffect(() => {
    const handleLiveCaption = (payload: LiveCaption) => {
      if (!payload || typeof payload.en !== 'string') return;
      setCaption({
        en: payload.en,
        mr: typeof payload.mr === 'string' && payload.mr ? payload.mr : payload.en,
        hi: typeof payload.hi === 'string' && payload.hi ? payload.hi : payload.en,
        timestamp: typeof payload.timestamp === 'number' ? payload.timestamp : Date.now(),
      });
    };

    socket.on('live-caption', handleLiveCaption);
    return () => {
      socket.off('live-caption', handleLiveCaption);
    };
  }, [socket]);

  const stopRecognition = () => {
    isListeningRef.current = false;
    setIsListening(false);
    const rec = recognitionRef.current;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore if already stopped
      }
      recognitionRef.current = null;
    }
  };

  // Cleanup recognition on unmount
  useEffect(() => {
    return () => {
      stopRecognition();
    };
  }, []);

  const handleToggleCaptions = () => {
    if (!isTeacher) return;

    if (isListening) {
      stopRecognition();
      return;
    }

    setErrorMsg(null);

    const SpeechRecognitionCtor =
      typeof window !== 'undefined'
        ? window.SpeechRecognition || window.webkitSpeechRecognition
        : undefined;

    if (!SpeechRecognitionCtor) {
      setErrorMsg('Live speech recognition is not supported in this browser. Try Chrome or Edge.');
      return;
    }

    try {
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = 'en-IN';
      recognition.continuous = true;
      recognition.interimResults = false;

      recognition.onresult = (event: SpeechRecognitionEvent) => {
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result && result.isFinal) {
            const transcript = result[0]?.transcript?.trim();
            if (transcript && roomCodeRef.current) {
              socket.emit('teacher-speech', {
                roomCode: roomCodeRef.current,
                text: transcript,
              });
            }
          }
        }
      };

      recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
        if (event.error === 'no-speech' || event.error === 'aborted') {
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setErrorMsg('Microphone permission denied. Please allow mic access to broadcast captions.');
          stopRecognition();
          return;
        }
        setErrorMsg(`Speech recognition error (${event.error}).`);
      };

      recognition.onend = () => {
        if (isListeningRef.current && recognitionRef.current === recognition) {
          try {
            recognition.start();
          } catch {
            stopRecognition();
          }
        }
      };

      recognitionRef.current = recognition;
      isListeningRef.current = true;
      setIsListening(true);
      recognition.start();
    } catch {
      setErrorMsg('Unable to start microphone captions. Please check browser permissions.');
      stopRecognition();
    }
  };

  const activeText = caption ? caption[lang] || caption.en : '';

  return (
    <section
      id="live-captions-bar"
      data-testid="live-captions-bar"
      aria-label="Live regional language captions"
      className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-30 w-[calc(100%-2rem)] max-w-2xl px-2"
    >
      <div className="pointer-events-auto rounded-2xl bg-slate-900/90 backdrop-blur-md border border-indigo-500/30 shadow-xl shadow-black/40 px-3.5 py-2 text-slate-100 flex flex-col gap-1.5">
        {/* Controls Row */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-indigo-300 shrink-0">
              <Captions className="w-3.5 h-3.5 text-indigo-400" />
              <span>Live Captions</span>
            </span>

            {isListening && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
                <span>Listening</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Language Selector */}
            <div className="relative">
              <select
                id="live-captions-lang-select"
                data-testid="live-captions-lang-select"
                aria-label="Caption language"
                value={lang}
                onChange={(e) => setLang(e.target.value as CaptionLang)}
                className="appearance-none pl-2.5 pr-7 py-1 rounded-xl text-[11px] font-semibold bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer transition-colors"
              >
                {(Object.keys(LANG_LABELS) as CaptionLang[]).map((key) => (
                  <option key={key} value={key}>
                    {LANG_LABELS[key]}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3 h-3 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            {/* Teacher Start/Stop Captions Toggle */}
            {isTeacher && (
              <button
                id="live-captions-toggle-btn"
                data-testid="live-captions-toggle-btn"
                type="button"
                onClick={handleToggleCaptions}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-semibold transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                  isListening
                    ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-sm shadow-rose-600/30'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-600/30'
                }`}
              >
                {isListening ? (
                  <>
                    <MicOff className="w-3.5 h-3.5 shrink-0" />
                    <span>Stop Captions</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5 shrink-0" />
                    <span>Start Captions</span>
                  </>
                )}
              </button>
            )}

            {/* Close Captions Bar Button */}
            {onClose && (
              <button
                id="live-captions-close-btn"
                data-testid="live-captions-close-btn"
                type="button"
                onClick={() => {
                  stopRecognition();
                  onClose();
                }}
                title="Hide Live Captions"
                aria-label="Hide Live Captions"
                className="w-6 h-6 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Inline Error Message */}
        {errorMsg && (
          <div
            id="live-captions-error"
            data-testid="live-captions-error"
            role="alert"
            className="flex items-center gap-1.5 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-2.5 py-1"
          >
            <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Subtitle Display Area */}
        <p
          id="live-captions-text"
          data-testid="live-captions-text"
          aria-live="polite"
          className={`text-xs sm:text-sm leading-snug line-clamp-2 ${
            activeText ? 'text-slate-100 font-medium' : 'text-slate-400 italic text-[11px]'
          }`}
        >
          {activeText ||
            (isTeacher
              ? 'Click "Start Captions" to stream live English, Marathi & Hindi subtitles.'
              : 'Waiting for teacher captions…')}
        </p>
      </div>
    </section>
  );
};

export default LiveCaptions;
