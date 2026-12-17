import { useEffect, useRef, useState, useCallback } from 'react';
import { socket } from '../../lib/socket';
import { Participant } from './participantUtils';

export const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:global.stun.twilio.com:3478' },
  ],
  iceCandidatePoolSize: 10,
};

interface UsePeerConnectionsOptions {
  roomId: string;
  currentUserId?: string;
  inCall: boolean;
  participants: Participant[];
  localStream: MediaStream | null;
  camOn: boolean;
  micOn: boolean;
}

interface PeerMeta {
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingNegotiation: boolean;
  remoteIceUfrag: string | null;
  targetSocketId: string | null;
}

function extractIceUfrag(sdp?: string): string | null {
  if (!sdp) return null;
  const match = sdp.match(/^a=ice-ufrag:([^\r\n]+)/m);
  return match ? match[1].trim() : null;
}

function isTransceiverActive(t: RTCRtpTransceiver): boolean {
  return t.direction !== 'stopped' && t.currentDirection !== 'stopped';
}

function findTransceiverByKind(
  pc: RTCPeerConnection,
  kind: 'audio' | 'video'
): RTCRtpTransceiver | undefined {
  if (typeof pc.getTransceivers !== 'function') return undefined;
  const transceivers = pc.getTransceivers().filter(isTransceiverActive);
  // Prefer negotiated transceivers (mid !== null) so local tracks attach to active m-lines
  return (
    transceivers.find(
      (t) =>
        t.mid !== null &&
        (t.receiver?.track?.kind === kind ||
          t.sender?.track?.kind === kind ||
          (t.sender as any)?.trackType === kind)
    ) ||
    transceivers.find(
      (t) =>
        t.receiver?.track?.kind === kind ||
        t.sender?.track?.kind === kind ||
        (t.sender as any)?.trackType === kind
    )
  );
}

export function usePeerConnections({
  roomId,
  currentUserId,
  inCall,
  participants,
  localStream,
  camOn,
  micOn,
}: UsePeerConnectionsOptions) {
  // Map of remote userId -> MediaStream received from peer
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map());

  // RTCPeerConnections keyed by remote userId
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  // Per-peer signaling & negotiation state
  const peerMetaRef = useRef<Map<string, PeerMeta>>(new Map());
  // Pending ICE candidates received before remote description was ready
  const pendingIceCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  // Fallback timers for polite peers in case initiator held a stale session (e.g. fast reload)
  const fallbackOfferTimersRef = useRef<Map<string, number>>(new Map());

  // Refs for current media states and userId so async callbacks always access latest values
  const localStreamRef = useRef<MediaStream | null>(localStream);
  localStreamRef.current = localStream;
  const camOnRef = useRef<boolean>(camOn);
  camOnRef.current = camOn;
  const micOnRef = useRef<boolean>(micOn);
  micOnRef.current = micOn;
  const currentUserIdRef = useRef<string | undefined>(currentUserId);
  currentUserIdRef.current = currentUserId;

  const isPolitePeer = useCallback((remoteUserId: string): boolean => {
    const myId = currentUserIdRef.current;
    if (!myId) return true;
    return myId.localeCompare(remoteUserId) < 0;
  }, []);

  const getOrCreateMeta = useCallback((peerId: string): PeerMeta => {
    let meta = peerMetaRef.current.get(peerId);
    if (!meta) {
      meta = {
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        pendingNegotiation: false,
        remoteIceUfrag: null,
        targetSocketId: null,
      };
      peerMetaRef.current.set(peerId, meta);
    }
    return meta;
  }, []);

  const closePeerConnection = useCallback((peerId: string) => {
    const timerId = fallbackOfferTimersRef.current.get(peerId);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      fallbackOfferTimersRef.current.delete(peerId);
    }
    const existingPc = peerConnectionsRef.current.get(peerId);
    if (existingPc) {
      try {
        existingPc.onicecandidate = null;
        existingPc.ontrack = null;
        existingPc.onnegotiationneeded = null;
        existingPc.onconnectionstatechange = null;
        existingPc.oniceconnectionstatechange = null;
        existingPc.onsignalingstatechange = null;
        existingPc.close();
      } catch {
        // Ignore close errors
      }
      peerConnectionsRef.current.delete(peerId);
    }
    peerMetaRef.current.delete(peerId);
    pendingIceCandidatesRef.current.delete(peerId);
  }, []);

  const flushPendingIceCandidates = useCallback(
    async (peerId: string, pc: RTCPeerConnection) => {
      const buffered = pendingIceCandidatesRef.current.get(peerId);
      if (!buffered || buffered.length === 0) return;
      pendingIceCandidatesRef.current.delete(peerId);
      console.log(`[WebRTC] Flushing ${buffered.length} buffered ICE candidate(s) for ${peerId}`);
      for (const candidate of buffered) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn(`[WebRTC] Failed adding buffered ICE candidate for ${peerId}:`, err);
        }
      }
    },
    []
  );

  /**
   * Synchronize local live audio/video tracks onto the peer's transceivers without initiating
   * signaling; returns true if renegotiation is required because a transceiver cannot send yet.
   */
  const syncTracksInternal = useCallback(
    async (pc: RTCPeerConnection, peerId: string): Promise<boolean> => {
      if (pc.signalingState === 'closed') return false;

      const stream = localStreamRef.current;
      const isCam = camOnRef.current;
      const isMic = micOnRef.current;

      const audioTrack =
        isMic && stream
          ? stream.getAudioTracks().find((t) => t.readyState === 'live') ?? null
          : null;
      const videoTrack =
        isCam && stream
          ? stream.getVideoTracks().find((t) => t.readyState === 'live') ?? null
          : null;

      if (audioTrack) {
        audioTrack.enabled = true;
      }

      let needsRenegotiation = false;

      const syncKind = async (kind: 'audio' | 'video', targetTrack: MediaStreamTrack | null) => {
        const transceiver = findTransceiverByKind(pc, kind);

        if (!transceiver) {
          if (!targetTrack) return;
          const addedTransceiver = pc.addTransceiver(kind, {
            direction: 'sendrecv',
            streams: stream ? [stream] : [],
          });
          (addedTransceiver.sender as any).trackType = kind;
          await addedTransceiver.sender.replaceTrack(targetTrack);
          needsRenegotiation = true;
          console.log(`[WebRTC] Added missing ${kind} transceiver for ${peerId}; scheduling renegotiation`);
          return;
        }

        // Always keep negotiated transceivers sendrecv so an answerer never locks into
        // recvonly before getUserMedia resolves.
        if (transceiver.direction !== 'sendrecv') {
          try {
            if (kind === 'video') {
              const videoTransceiver = transceiver;
              videoTransceiver.direction = 'sendrecv';
            } else {
              transceiver.direction = 'sendrecv';
            }
          } catch {
            // Ignore read-only direction in older browsers
          }
        }

        if (transceiver.sender.track !== targetTrack) {
          try {
            await transceiver.sender.replaceTrack(targetTrack);
            console.log(`[WebRTC] Replaced ${kind} track for ${peerId}`, {
              hasTrack: Boolean(targetTrack),
              trackId: targetTrack?.id,
              readyState: targetTrack?.readyState,
              mid: transceiver.mid,
              direction: transceiver.direction,
              currentDirection: transceiver.currentDirection,
            });
          } catch (err) {
            console.warn(`[WebRTC] Error replacing ${kind} track for ${peerId}:`, err);
          }
        }

        // If we now have an active track to send, ensure the negotiated m-line permits sending
        if (
          targetTrack &&
          transceiver.mid !== null &&
          transceiver.currentDirection !== null &&
          transceiver.currentDirection !== 'sendrecv' &&
          transceiver.currentDirection !== 'sendonly'
        ) {
          needsRenegotiation = true;
        }
      };

      await syncKind('audio', audioTrack);
      await syncKind('video', videoTrack);

      return needsRenegotiation;
    },
    []
  );

  /**
   * Initiate or renegotiate SDP offer with a remote peer using Perfect Negotiation locking.
   */
  const negotiatePeer = useCallback(
    async (peerId: string, pcOverride?: RTCPeerConnection, iceRestart = false) => {
      const pc = pcOverride || peerConnectionsRef.current.get(peerId);
      if (!pc || pc.signalingState === 'closed') return;

      const meta = getOrCreateMeta(peerId);
      if (meta.makingOffer || pc.signalingState !== 'stable') {
        meta.pendingNegotiation = true;
        console.log(
          `[WebRTC] Deferring negotiation for ${peerId} (makingOffer=${meta.makingOffer}, signalingState=${pc.signalingState})`
        );
        return;
      }

      meta.makingOffer = true;
      meta.pendingNegotiation = false;
      try {
        // Ensure offerer always carries both audio and video sendrecv m-lines
        if (!findTransceiverByKind(pc, 'audio')) {
          const audioT = pc.addTransceiver('audio', { direction: 'sendrecv' });
          (audioT.sender as any).trackType = 'audio';
        }
        if (!findTransceiverByKind(pc, 'video')) {
          const videoT = pc.addTransceiver('video', { direction: 'sendrecv' });
          (videoT.sender as any).trackType = 'video';
        }

        await syncTracksInternal(pc, peerId);

        console.log(`[WebRTC] Creating video/audio offer for ${peerId} (iceRestart=${iceRestart})`);
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (pc.signalingState !== 'stable') {
          meta.pendingNegotiation = true;
          return;
        }
        await pc.setLocalDescription(offer);
        const payload: Record<string, any> = {
          roomId,
          targetUserId: peerId,
          sdp: pc.localDescription || offer,
          streamType: 'video',
        };
        if (meta.targetSocketId) {
          payload.targetSocketId = meta.targetSocketId;
        }
        socket.emit('webrtc:offer', payload);
        console.log(`[WebRTC] Sent offer to ${peerId}`, {
          targetSocketId: meta.targetSocketId,
          transceivers:
            typeof pc.getTransceivers === 'function'
              ? pc.getTransceivers().map((t) => ({
                  mid: t.mid,
                  kind: t.receiver?.track?.kind || t.sender?.track?.kind,
                  dir: t.direction,
                  curDir: t.currentDirection,
                  hasSenderTrack: Boolean(t.sender?.track),
                }))
              : [],
        });
      } catch (err) {
        console.warn(`[WebRTC] Failed to create/send offer to ${peerId}:`, err);
      } finally {
        meta.makingOffer = false;
      }
    },
    [roomId, getOrCreateMeta, syncTracksInternal]
  );

  /**
   * Attach or replace local audio/video tracks on a peer connection, and trigger renegotiation
   * if a transceiver needs its negotiated direction upgraded to send media.
   */
  const syncLocalTracksToPeer = useCallback(
    async (pc: RTCPeerConnection, peerId: string, allowRenegotiate = true) => {
      const needsRenegotiation = await syncTracksInternal(pc, peerId);
      if (allowRenegotiate && needsRenegotiation) {
        await negotiatePeer(peerId, pc);
      }
    },
    [syncTracksInternal, negotiatePeer]
  );

  /**
   * Create and configure an RTCPeerConnection for a remote peer.
   * Only add initial sendrecv transceivers when creating as the offerer;
   * answerers let setRemoteDescription(offer) create the mid-associated transceivers first.
   */
  const createPeerConnection = useCallback(
    (remoteUserId: string, asOfferer: boolean): RTCPeerConnection => {
      console.log(`[WebRTC] Creating RTCPeerConnection for user ${remoteUserId} (asOfferer=${asOfferer})`);
      const pc = new RTCPeerConnection(ICE_SERVERS);
      peerConnectionsRef.current.set(remoteUserId, pc);
      getOrCreateMeta(remoteUserId);

      if (asOfferer) {
        const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
        const videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });
        (audioTransceiver.sender as any).trackType = 'audio';
        (videoTransceiver.sender as any).trackType = 'video';

        const stream = localStreamRef.current;
        if (micOnRef.current && stream) {
          const aTrack = stream.getAudioTracks().find((t) => t.readyState === 'live');
          if (aTrack) {
            audioTransceiver.sender.replaceTrack(aTrack).catch((err) => {
              console.warn(`[WebRTC] Initial audio attach failed for ${remoteUserId}:`, err);
            });
          }
        }
        if (camOnRef.current && stream) {
          const vTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
          if (vTrack) {
            videoTransceiver.sender.replaceTrack(vTrack).catch((err) => {
              console.warn(`[WebRTC] Initial video attach failed for ${remoteUserId}:`, err);
            });
          }
        }
      }

      // Trigger renegotiation cleanly if tracks/directions change after initial negotiation
      pc.onnegotiationneeded = () => {
        if (pc.currentRemoteDescription && pc.signalingState === 'stable') {
          console.log(`[WebRTC] negotiationneeded for ${remoteUserId}`);
          negotiatePeer(remoteUserId, pc);
        }
      };

      // Handle ICE candidates generated by this browser
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          const meta = peerMetaRef.current.get(remoteUserId);
          const payload: Record<string, any> = {
            roomId,
            targetUserId: remoteUserId,
            candidate: event.candidate.toJSON(),
            streamType: 'video',
          };
          if (meta?.targetSocketId) {
            payload.targetSocketId = meta.targetSocketId;
          }
          socket.emit('webrtc:ice-candidate', payload);
        } else {
          console.log(`[WebRTC] ICE gathering complete for ${remoteUserId}`);
        }
      };

      // Handle incoming remote media tracks
      pc.ontrack = (event) => {
        const track = event.track;
        console.log(`[WebRTC] ontrack (${track.kind}) from ${remoteUserId}`, {
          trackId: track.id,
          readyState: track.readyState,
          muted: track.muted,
          enabled: track.enabled,
          mid: event.transceiver?.mid,
          streamsCount: event.streams?.length ?? 0,
        });

        const refreshPeerStream = (incomingTrack?: MediaStreamTrack) => {
          setRemoteStreams((prev) => {
            const next = new Map(prev);
            const existing = next.get(remoteUserId);
            const tracks = existing ? [...existing.getTracks()] : [];

            if (incomingTrack) {
              // Replace older/ended tracks of the same kind so stale tracks do not shadow new ones
              const filtered = tracks.filter(
                (t) =>
                  t.id === incomingTrack.id ||
                  (t.kind !== incomingTrack.kind && t.readyState !== 'ended')
              );
              if (!filtered.some((t) => t.id === incomingTrack.id)) {
                filtered.push(incomingTrack);
              }
              next.set(remoteUserId, new MediaStream(filtered));
            } else if (existing) {
              const liveTracks = tracks.filter((t) => t.readyState !== 'ended');
              if (liveTracks.length > 0) {
                next.set(remoteUserId, new MediaStream(liveTracks));
              } else {
                next.delete(remoteUserId);
              }
            }
            return next;
          });
        };

        refreshPeerStream(track);

        event.track.onunmute = () => {
          console.log(`[WebRTC] Remote track unmuted (${track.kind}) from ${remoteUserId}`, {
            trackId: track.id,
            readyState: track.readyState,
            enabled: track.enabled,
          });
          refreshPeerStream(track);
        };

        const handleMute = () => {
          console.log(`[WebRTC] Remote track muted (${track.kind}) from ${remoteUserId}`, {
            trackId: track.id,
          });
        };

        const handleEnded = () => {
          console.log(`[WebRTC] Remote track ended (${track.kind}) from ${remoteUserId}`, {
            trackId: track.id,
          });
          refreshPeerStream();
        };

        track.addEventListener('mute', handleMute);
        track.addEventListener('ended', handleEnded);
      };

      pc.onsignalingstatechange = () => {
        console.log(`[WebRTC] Signaling state for ${remoteUserId}: ${pc.signalingState}`);
        if (pc.signalingState === 'stable') {
          const meta = peerMetaRef.current.get(remoteUserId);
          if (meta?.pendingNegotiation) {
            meta.pendingNegotiation = false;
            negotiatePeer(remoteUserId, pc);
          }
        }
      };

      pc.oniceconnectionstatechange = () => {
        console.log(`[WebRTC] ICE connection state for ${remoteUserId}: ${pc.iceConnectionState}`);
        if (pc.iceConnectionState === 'failed') {
          console.warn(`[WebRTC] ICE failed for ${remoteUserId}; triggering ICE restart`);
          negotiatePeer(remoteUserId, pc, true);
        }
      };

      pc.onconnectionstatechange = () => {
        console.log(`[WebRTC] Peer connection state for ${remoteUserId}: ${pc.connectionState}`);
        if (pc.connectionState === 'failed') {
          negotiatePeer(remoteUserId, pc, true);
        }
      };

      return pc;
    },
    [roomId, getOrCreateMeta, negotiatePeer]
  );

  /**
   * Whenever localStream, camOn, or micOn changes, sync tracks across all active peer connections
   */
  useEffect(() => {
    peerConnectionsRef.current.forEach((pc, peerId) => {
      syncLocalTracksToPeer(pc, peerId, true);
    });
  }, [localStream, camOn, micOn, syncLocalTracksToPeer]);

  /**
   * Socket signaling listeners for WebRTC call negotiation (kept independent of presence updates)
   */
  useEffect(() => {
    if (!inCall || !roomId || !currentUserId) {
      return;
    }

    // Handle incoming video/audio offer from another peer using Perfect Negotiation
    const onOffer = async (data: {
      roomId: string;
      sdp: RTCSessionDescriptionInit;
      fromSocketId: string;
      fromUserId?: string;
      streamType?: string;
    }) => {
      if (data.roomId !== roomId) return;
      if (data.streamType && data.streamType !== 'video') return; // Ignore screen share offers

      const peerUserId = data.fromUserId;
      if (!peerUserId || peerUserId === currentUserId) return;

      // Cancel fallback offer timer since we received the peer's offer
      const pendingTimer = fallbackOfferTimersRef.current.get(peerUserId);
      if (pendingTimer !== undefined) {
        window.clearTimeout(pendingTimer);
        fallbackOfferTimersRef.current.delete(peerUserId);
      }

      const incomingUfrag = extractIceUfrag(data.sdp?.sdp);
      let pc = peerConnectionsRef.current.get(peerUserId);
      let meta = peerMetaRef.current.get(peerUserId);

      // If the remote peer refreshed/recreated its RTCPeerConnection (new ICE ufrag), reset our stale pc
      if (
        pc &&
        (pc.signalingState === 'closed' ||
          pc.connectionState === 'failed' ||
          pc.iceConnectionState === 'failed' ||
          (incomingUfrag && meta?.remoteIceUfrag && meta.remoteIceUfrag !== incomingUfrag))
      ) {
        console.log(`[WebRTC] Recreating peer connection for ${peerUserId} (fresh remote session)`);
        closePeerConnection(peerUserId);
        pc = undefined;
        meta = undefined;
      }

      if (!pc) {
        pc = createPeerConnection(peerUserId, false);
        meta = getOrCreateMeta(peerUserId);
      }

      if (data.fromSocketId) {
        meta!.targetSocketId = data.fromSocketId;
      }

      const polite = isPolitePeer(peerUserId);
      const readyForOffer =
        !meta!.makingOffer &&
        (pc.signalingState === 'stable' || meta!.isSettingRemoteAnswerPending);
      const offerCollision = !readyForOffer;
      const ignoreOffer = !polite && offerCollision;
      meta!.ignoreOffer = ignoreOffer;

      if (ignoreOffer) {
        console.log(`[WebRTC] Ignoring colliding offer from ${peerUserId} (impolite peer)`);
        return;
      }

      console.log(`[WebRTC] Handling video/audio offer from ${peerUserId} (collision=${offerCollision}, polite=${polite})`);

      try {
        if (offerCollision && pc.signalingState === 'have-local-offer') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (incomingUfrag) {
          meta!.remoteIceUfrag = incomingUfrag;
        }

        await flushPendingIceCandidates(peerUserId, pc);

        // Attach local tracks onto the newly associated mid transceivers and keep sendrecv before answering
        await syncLocalTracksToPeer(pc, peerUserId, false);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        socket.emit('webrtc:answer', {
          roomId,
          targetUserId: peerUserId,
          targetSocketId: data.fromSocketId,
          sdp: pc.localDescription || answer,
          streamType: 'video',
        });
        console.log(`[WebRTC] Sent answer to ${peerUserId}`);
      } catch (err) {
        console.warn(`[WebRTC] Failed to handle offer from ${peerUserId}:`, err);
      }
    };

    // Handle incoming video/audio answer
    const onAnswer = async (data: {
      roomId: string;
      sdp: RTCSessionDescriptionInit;
      fromSocketId: string;
      fromUserId?: string;
      streamType?: string;
    }) => {
      if (data.roomId !== roomId) return;
      if (data.streamType && data.streamType !== 'video') return;

      const peerUserId = data.fromUserId;
      if (!peerUserId || peerUserId === currentUserId) return;

      const pc = peerConnectionsRef.current.get(peerUserId);
      if (!pc || pc.signalingState === 'closed') return;
      if (pc.signalingState !== 'have-local-offer') {
        console.warn(`[WebRTC] Ignoring answer from ${peerUserId} in state ${pc.signalingState}`);
        return;
      }

      const meta = getOrCreateMeta(peerUserId);
      if (data.fromSocketId) {
        meta.targetSocketId = data.fromSocketId;
      }
      const incomingUfrag = extractIceUfrag(data.sdp?.sdp);
      if (incomingUfrag) {
        meta.remoteIceUfrag = incomingUfrag;
      }

      console.log(`[WebRTC] Received answer from ${peerUserId}`);
      meta.isSettingRemoteAnswerPending = true;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        await flushPendingIceCandidates(peerUserId, pc);
        await syncLocalTracksToPeer(pc, peerUserId, false);
      } catch (err) {
        console.warn(`[WebRTC] Failed to apply answer from ${peerUserId}:`, err);
      } finally {
        meta.isSettingRemoteAnswerPending = false;
      }
    };

    // Handle incoming ICE candidate
    const onIceCandidate = async (data: {
      roomId: string;
      candidate: RTCIceCandidateInit;
      fromSocketId: string;
      fromUserId?: string;
      streamType?: string;
    }) => {
      if (data.roomId !== roomId) return;
      if (data.streamType && data.streamType !== 'video') return;

      const peerUserId = data.fromUserId;
      if (!peerUserId || peerUserId === currentUserId) return;
      if (peerMetaRef.current.get(peerUserId)?.ignoreOffer) return;

      const pc = peerConnectionsRef.current.get(peerUserId);
      if (pc && pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch (err) {
          console.warn(`[WebRTC] Error adding ICE candidate from ${peerUserId}:`, err);
        }
      } else {
        // Buffer candidate until remote description is set
        const queue = pendingIceCandidatesRef.current.get(peerUserId) || [];
        queue.push(data.candidate);
        pendingIceCandidatesRef.current.set(peerUserId, queue);
      }
    };

    socket.on('webrtc:offer', onOffer);
    socket.on('webrtc:answer', onAnswer);
    socket.on('webrtc:ice-candidate', onIceCandidate);

    return () => {
      socket.off('webrtc:offer', onOffer);
      socket.off('webrtc:answer', onAnswer);
      socket.off('webrtc:ice-candidate', onIceCandidate);
    };
  }, [
    inCall,
    roomId,
    currentUserId,
    closePeerConnection,
    createPeerConnection,
    flushPendingIceCandidates,
    getOrCreateMeta,
    isPolitePeer,
    syncLocalTracksToPeer,
  ]);

  /**
   * Peer lifecycle effect:
   * Manages creating/closing RTCPeerConnections as participants join or leave the live call.
   */
  useEffect(() => {
    if (!inCall || !roomId || !currentUserId) {
      for (const peerId of Array.from(peerConnectionsRef.current.keys())) {
        closePeerConnection(peerId);
      }
      fallbackOfferTimersRef.current.forEach((t) => window.clearTimeout(t));
      fallbackOfferTimersRef.current.clear();
      pendingIceCandidatesRef.current.clear();
      setRemoteStreams(new Map());
      return;
    }

    // Identify all remote peers who are currently in the live call
    const inLiveRemotePeers = (participants || []).filter(
      (p): p is Participant => Boolean(p && p.id && (!currentUserId || p.id !== currentUserId))
    );

    // Clean up connections for participants who left
    const inLiveRemoteIds = new Set(inLiveRemotePeers.map((p) => p.id));
    for (const peerId of Array.from(peerConnectionsRef.current.keys())) {
      if (!inLiveRemoteIds.has(peerId)) {
        console.log(`[WebRTC] Closing peer connection for departed user ${peerId}`);
        closePeerConnection(peerId);
        setRemoteStreams((prev) => {
          const next = new Map(prev);
          next.delete(peerId);
          return next;
        });
      }
    }

    // Connect to each in-call remote peer using deterministic tie-breaker
    inLiveRemotePeers.forEach((peer) => {
      const peerId = peer.id;
      const existingPc = peerConnectionsRef.current.get(peerId);
      if (existingPc && existingPc.signalingState !== 'closed' && existingPc.connectionState !== 'failed') {
        return;
      }
      if (existingPc) {
        closePeerConnection(peerId);
      }

      // Deterministic initiator tie-breaker:
      // Lexicographically greater user ID initiates the offer immediately.
      const shouldInitiate = currentUserId.localeCompare(peerId) > 0;
      if (shouldInitiate) {
        const pc = createPeerConnection(peerId, true);
        negotiatePeer(peerId, pc);
      } else if (!fallbackOfferTimersRef.current.has(peerId)) {
        // Polite peer waits briefly for the initiator's offer; if the initiator still had a stale
        // session (e.g. fast page reload), politely initiate after 1.5s via Perfect Negotiation.
        const timerId = window.setTimeout(() => {
          fallbackOfferTimersRef.current.delete(peerId);
          const currentPc = peerConnectionsRef.current.get(peerId);
          if (!currentPc || currentPc.signalingState === 'closed') {
            console.log(`[WebRTC] No offer received from ${peerId}; politely initiating fallback offer`);
            const pc = createPeerConnection(peerId, true);
            negotiatePeer(peerId, pc);
          }
        }, 1500);
        fallbackOfferTimersRef.current.set(peerId, timerId);
      }
    });
  }, [
    inCall,
    roomId,
    currentUserId,
    participants,
    createPeerConnection,
    closePeerConnection,
    negotiatePeer,
  ]);

  return {
    remoteStreams,
  };
}
