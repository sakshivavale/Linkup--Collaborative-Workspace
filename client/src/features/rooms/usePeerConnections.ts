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
  pendingNegotiation: boolean;
  remoteIceUfrag: string | null;
}

function extractIceUfrag(sdp?: string): string | null {
  if (!sdp) return null;
  const match = sdp.match(/^a=ice-ufrag:([^\r\n]+)/m);
  return match ? match[1].trim() : null;
}

function findTransceiverByKind(
  pc: RTCPeerConnection,
  kind: 'audio' | 'video'
): RTCRtpTransceiver | undefined {
  if (typeof pc.getTransceivers !== 'function') return undefined;
  const transceivers = pc.getTransceivers().filter((t) => !(t as any).stopped);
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

function hasLiveRemoteVideoTrack(stream: MediaStream | undefined): boolean {
  if (!stream || typeof stream.getVideoTracks !== 'function') return false;
  return stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled && !t.muted);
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
  // Fallback timers for non-initiator peers in case initiator didn't send an offer (e.g. fast reload)
  const fallbackOfferTimersRef = useRef<Map<string, number>>(new Map());

  // Refs for current media & stream states so async callbacks access latest values without recreation
  const localStreamRef = useRef<MediaStream | null>(localStream);
  localStreamRef.current = localStream;
  const camOnRef = useRef<boolean>(camOn);
  camOnRef.current = camOn;
  const micOnRef = useRef<boolean>(micOn);
  micOnRef.current = micOn;
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(remoteStreams);
  remoteStreamsRef.current = remoteStreams;
  const participantsRef = useRef<Participant[]>(participants);
  participantsRef.current = participants;

  const getOrCreateMeta = useCallback((peerId: string): PeerMeta => {
    let meta = peerMetaRef.current.get(peerId);
    if (!meta) {
      meta = {
        makingOffer: false,
        pendingNegotiation: false,
        remoteIceUfrag: null,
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
   * Initiate or renegotiate SDP offer with a remote peer using Perfect Negotiation locking.
   */
  const negotiatePeer = useCallback(
    async (peerId: string, pcOverride?: RTCPeerConnection) => {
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
        const offer = await pc.createOffer();
        if (pc.signalingState !== 'stable') {
          meta.pendingNegotiation = true;
          return;
        }
        await pc.setLocalDescription(offer);
        // Always route by targetUserId (never pin a potentially stale targetSocketId)
        socket.emit('webrtc:offer', {
          roomId,
          targetUserId: peerId,
          sdp: pc.localDescription || offer,
          streamType: 'video',
        });
        console.log(`[WebRTC] Sent video offer to ${peerId}`, {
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
    [roomId, getOrCreateMeta]
  );

  /**
   * Attach or replace local audio/video tracks on a peer connection, keep transceivers
   * bidirectional (sendrecv), and trigger renegotiation when needed.
   */
  const syncLocalTracksToPeer = useCallback(
    async (pc: RTCPeerConnection, peerId: string, allowRenegotiate = true) => {
      if (pc.signalingState === 'closed') return;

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

      let needsRenegotiation = false;

      const syncKind = async (kind: 'audio' | 'video', targetTrack: MediaStreamTrack | null) => {
        let transceiver = findTransceiverByKind(pc, kind);

        if (!transceiver) {
          if (!targetTrack) return;
          // Remote SDP did not include this media section yet (e.g. audio-only initial offer)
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

        // Always keep negotiated transceivers sendrecv on both offerer and answerer so a peer
        // joining with camera off can start sending video immediately when camera turns on.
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
          if (
            targetTrack &&
            transceiver.currentDirection !== 'sendrecv' &&
            transceiver.currentDirection !== 'sendonly'
          ) {
            needsRenegotiation = true;
          }
        }

        const previousTrack = transceiver.sender.track;
        if (previousTrack !== targetTrack) {
          try {
            await transceiver.sender.replaceTrack(targetTrack);

            // Ensure sender encoding remains active when attaching a live track
            if (targetTrack && typeof transceiver.sender.getParameters === 'function') {
              try {
                const params = transceiver.sender.getParameters();
                if (Array.isArray(params.encodings) && params.encodings[0]?.active === false) {
                  params.encodings[0].active = true;
                  await transceiver.sender.setParameters(params);
                }
              } catch {
                // Ignore read-only encoding parameters
              }
            }

            // Transitioning from null -> live track triggers a clean renegotiation/keyframe
            if (!previousTrack && targetTrack) {
              needsRenegotiation = true;
            }

            console.log(`[WebRTC] Replaced ${kind} track for ${peerId}`, {
              hadPreviousTrack: Boolean(previousTrack),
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

        // If we now have an active track to send, ensure the negotiated m-line actually permits sending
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

      if (allowRenegotiate && needsRenegotiation) {
        await negotiatePeer(peerId, pc);
      }
    },
    [negotiatePeer]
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

      // Handle ICE candidates generated by this browser
      pc.onicecandidate = (event) => {
        if (event.candidate) {
          socket.emit('webrtc:ice-candidate', {
            roomId,
            targetUserId: remoteUserId,
            candidate: event.candidate.toJSON(),
            streamType: 'video',
          });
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
          try {
            pc.restartIce();
          } catch {
            // Ignore
          }
        }
      };

      pc.onconnectionstatechange = () => {
        console.log(`[WebRTC] Peer connection state for ${remoteUserId}: ${pc.connectionState}`);
        if (pc.connectionState === 'failed') {
          try {
            pc.restartIce();
          } catch {
            // Ignore
          }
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
   * Watchdog: if any remote participant reports cameraOn (cameraOff === false) but we still
   * have no live unmuted video track after 4s, log diagnostics and trigger renegotiation / ICE restart.
   */
  useEffect(() => {
    if (!inCall || !roomId || !currentUserId) return;

    const remoteCameraOnPeers = (participants || []).filter(
      (p) => p && p.id && p.id !== currentUserId && !p.cameraOff
    );
    if (remoteCameraOnPeers.length === 0) return;

    const timer = window.setTimeout(() => {
      for (const peer of remoteCameraOnPeers) {
        const stream = remoteStreamsRef.current.get(peer.id);
        if (hasLiveRemoteVideoTrack(stream)) continue;

        const pc = peerConnectionsRef.current.get(peer.id);
        if (!pc) {
          console.warn(`[WebRTC Watchdog] Missing PeerConnection for camera-on peer ${peer.id}; initiating`);
          const newPc = createPeerConnection(peer.id, true);
          negotiatePeer(peer.id, newPc);
          continue;
        }

        const transceivers =
          typeof pc.getTransceivers === 'function'
            ? pc.getTransceivers().map((t) => ({
                mid: t.mid,
                kind: t.receiver?.track?.kind || t.sender?.track?.kind,
                dir: t.direction,
                curDir: t.currentDirection,
                recvTrackState: t.receiver?.track?.readyState,
                recvTrackMuted: t.receiver?.track?.muted,
              }))
            : [];

        console.warn(`[WebRTC Watchdog] Peer ${peer.id} has cameraOn but no live unmuted remote video`, {
          signalingState: pc.signalingState,
          connectionState: pc.connectionState,
          iceConnectionState: pc.iceConnectionState,
          hasStream: Boolean(stream),
          streamVideoTracks: stream
            ? stream.getVideoTracks().map((t) => ({
                id: t.id,
                readyState: t.readyState,
                muted: t.muted,
                enabled: t.enabled,
              }))
            : [],
          transceivers,
        });

        if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') {
          try {
            pc.restartIce();
          } catch {
            // Ignore
          }
        }
        if (pc.signalingState === 'stable') {
          negotiatePeer(peer.id, pc);
        }
      }
    }, 4000);

    return () => window.clearTimeout(timer);
  }, [inCall, roomId, currentUserId, participants, remoteStreams, createPeerConnection, negotiatePeer]);

  /**
   * Main peer lifecycle effect:
   * Sets up socket signaling listeners for video calls and initiates connections to in-call peers
   */
  useEffect(() => {
    if (!inCall || !roomId || !currentUserId) {
      // Clean up all peer connections if user leaves call
      for (const peerId of Array.from(peerConnectionsRef.current.keys())) {
        closePeerConnection(peerId);
      }
      fallbackOfferTimersRef.current.forEach((t) => window.clearTimeout(t));
      fallbackOfferTimersRef.current.clear();
      pendingIceCandidatesRef.current.clear();
      setRemoteStreams(new Map());
      return;
    }

    // Handle incoming video offer from another peer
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

      const polite = currentUserId.localeCompare(peerUserId) < 0;
      const offerCollision = meta!.makingOffer || pc.signalingState !== 'stable';
      if (offerCollision && !polite) {
        console.log(
          `[WebRTC] Ignoring colliding offer from ${peerUserId} (impolite peer, makingOffer=${meta!.makingOffer}, signalingState=${pc.signalingState})`
        );
        return;
      }

      console.log(`[WebRTC] Handling video offer from ${peerUserId} (collision=${offerCollision}, polite=${polite})`);

      try {
        if (offerCollision && pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (incomingUfrag) {
          meta!.remoteIceUfrag = incomingUfrag;
        }

        // Flush any buffered candidates for this peer
        await flushPendingIceCandidates(peerUserId, pc);

        // Attach local tracks and ensure sendrecv transceivers before creating answer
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
        console.log(`[WebRTC] Sent video answer to ${peerUserId}`);
      } catch (err) {
        console.warn(`[WebRTC] Failed to handle offer from ${peerUserId}:`, err);
      }
    };

    // Handle incoming video answer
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
      const incomingUfrag = extractIceUfrag(data.sdp?.sdp);
      if (incomingUfrag) {
        meta.remoteIceUfrag = incomingUfrag;
      }

      console.log(`[WebRTC] Received video answer from ${peerUserId}`);
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        await flushPendingIceCandidates(peerUserId, pc);
      } catch (err) {
        console.warn(`[WebRTC] Failed to apply answer from ${peerUserId}:`, err);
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
      if (existingPc && existingPc.signalingState !== 'closed') {
        return;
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

    return () => {
      socket.off('webrtc:offer', onOffer);
      socket.off('webrtc:answer', onAnswer);
      socket.off('webrtc:ice-candidate', onIceCandidate);
    };
  }, [
    inCall,
    roomId,
    currentUserId,
    participants,
    createPeerConnection,
    closePeerConnection,
    flushPendingIceCandidates,
    getOrCreateMeta,
    negotiatePeer,
    syncLocalTracksToPeer,
  ]);

  return {
    remoteStreams,
  };
}
