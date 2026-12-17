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
  // Pending ICE candidates received before remote description was ready
  const pendingIceCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  // Perfect negotiation tracking per remote peer
  const makingOfferRef = useRef<Map<string, boolean>>(new Map());
  const ignoreOfferRef = useRef<Map<string, boolean>>(new Map());
  const isSettingRemoteAnswerPendingRef = useRef<Map<string, boolean>>(new Map());
  const offerWatchdogsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Refs for current media states and participants so async callbacks access latest values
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

  const isTransceiverActive = (t: RTCRtpTransceiver): boolean =>
    t.direction !== 'stopped' && t.currentDirection !== 'stopped';

  /**
   * Helper to attach or replace tracks on a given RTCPeerConnection.
   * Returns true if renegotiation is needed because a transceiver is not yet sending in SDP.
   */
  const syncLocalTracksToPeer = useCallback((pc: RTCPeerConnection, peerId?: string): boolean => {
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

    // Use transceivers where supported to accurately pair media kinds even if sender.track is null
    const transceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
    const senders = pc.getSenders();

    const pickTransceiver = (kind: 'audio' | 'video') => {
      const matching = transceivers.filter(
        (t) =>
          isTransceiverActive(t) &&
          (t.receiver?.track?.kind === kind ||
            t.sender?.track?.kind === kind ||
            (t.sender as any)?.trackType === kind)
      );
      // Prefer an already-negotiated transceiver (mid !== null) over unassociated ones
      return matching.find((t) => t.mid !== null) || matching[0];
    };

    let needsRenegotiation = false;

    // 1. Audio track sync — always keep negotiated audio transceiver sendrecv so
    // the answerer never gets locked into recvonly before getUserMedia resolves.
    const audioTransceiver = pickTransceiver('audio');
    const audioSender =
      audioTransceiver?.sender ||
      senders.find((s) => s.track?.kind === 'audio' || (!s.track && (s as any).trackType === 'audio'));

    if (audioSender) {
      if (audioTransceiver && isTransceiverActive(audioTransceiver) && audioTransceiver.direction !== 'sendrecv') {
        try {
          audioTransceiver.direction = 'sendrecv';
        } catch {}
      }
      if (audioSender.track !== audioTrack) {
        audioSender.replaceTrack(audioTrack).catch((err) => {
          console.warn(`[WebRTC] Error replacing audio track for ${peerId || 'peer'}:`, err);
        });
      }
      if (
        audioTrack &&
        audioTransceiver &&
        audioTransceiver.currentDirection &&
        audioTransceiver.currentDirection !== 'sendrecv' &&
        audioTransceiver.currentDirection !== 'sendonly'
      ) {
        needsRenegotiation = true;
      }
    } else if (audioTrack && pc.signalingState !== 'closed') {
      try {
        const added = pc.addTransceiver(audioTrack, { direction: 'sendrecv' });
        (added.sender as any).trackType = 'audio';
        needsRenegotiation = true;
      } catch (err) {
        console.warn(`[WebRTC] Error adding audio transceiver for ${peerId || 'peer'}:`, err);
      }
    }

    // 2. Video track sync — always keep negotiated video transceiver sendrecv
    const videoTransceiver = pickTransceiver('video');
    const videoSender =
      videoTransceiver?.sender ||
      senders.find((s) => s.track?.kind === 'video' || (!s.track && (s as any).trackType === 'video'));

    if (videoSender) {
      if (videoTransceiver && isTransceiverActive(videoTransceiver) && videoTransceiver.direction !== 'sendrecv') {
        try {
          videoTransceiver.direction = 'sendrecv';
        } catch {}
      }
      if (videoSender.track !== videoTrack) {
        videoSender.replaceTrack(videoTrack).catch((err) => {
          console.warn(`[WebRTC] Error replacing video track for ${peerId || 'peer'}:`, err);
        });
      }
      if (
        videoTrack &&
        videoTransceiver &&
        videoTransceiver.currentDirection &&
        videoTransceiver.currentDirection !== 'sendrecv' &&
        videoTransceiver.currentDirection !== 'sendonly'
      ) {
        needsRenegotiation = true;
      }
    }

    return needsRenegotiation;
  }, []);

  /**
   * Negotiate / renegotiate an SDP offer with a remote peer using Perfect Negotiation guards.
   */
  const negotiatePeer = useCallback(
    async (remoteUserId: string, pc: RTCPeerConnection, iceRestart = false) => {
      if (pc.signalingState === 'closed') return;
      if (makingOfferRef.current.get(remoteUserId)) return;
      if (pc.signalingState !== 'stable') return;

      makingOfferRef.current.set(remoteUserId, true);
      try {
        // Ensure offerer always has bidirectional audio & video transceivers
        const existingTransceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
        const hasAudio = existingTransceivers.some(
          (t) => isTransceiverActive(t) && (t.receiver?.track?.kind === 'audio' || t.sender?.track?.kind === 'audio' || (t.sender as any)?.trackType === 'audio')
        );
        const hasVideo = existingTransceivers.some(
          (t) => isTransceiverActive(t) && (t.receiver?.track?.kind === 'video' || t.sender?.track?.kind === 'video' || (t.sender as any)?.trackType === 'video')
        );
        if (!hasAudio) {
          const audioT = pc.addTransceiver('audio', { direction: 'sendrecv' });
          (audioT.sender as any).trackType = 'audio';
        }
        if (!hasVideo) {
          const videoT = pc.addTransceiver('video', { direction: 'sendrecv' });
          (videoT.sender as any).trackType = 'video';
        }

        syncLocalTracksToPeer(pc, remoteUserId);

        console.log(`[WebRTC] Creating offer for ${remoteUserId} (iceRestart=${iceRestart})`);
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (pc.signalingState !== 'stable') {
          console.log(`[WebRTC] Aborting offer send to ${remoteUserId}; signalingState=${pc.signalingState}`);
          return;
        }
        await pc.setLocalDescription(offer);
        socket.emit('webrtc:offer', {
          roomId,
          targetUserId: remoteUserId,
          sdp: pc.localDescription || offer,
          streamType: 'video',
        });
        console.log(`[WebRTC] Sent offer to ${remoteUserId}`);
      } catch (err) {
        console.warn(`[WebRTC] Failed to negotiate offer to ${remoteUserId}:`, err);
      } finally {
        makingOfferRef.current.set(remoteUserId, false);
      }
    },
    [roomId, syncLocalTracksToPeer]
  );

  /**
   * Create and configure an RTCPeerConnection for a remote peer.
   * Only the offerer pre-adds transceivers; the answerer lets setRemoteDescription(offer)
   * create the negotiated transceivers so no orphan mid=null transceivers are left behind.
   */
  const createPeerConnection = useCallback(
    (remoteUserId: string, initTransceivers = false): RTCPeerConnection => {
      console.log(`[WebRTC] Creating RTCPeerConnection for user: ${remoteUserId} (initTransceivers=${initTransceivers})`);
      const pc = new RTCPeerConnection(ICE_SERVERS);
      peerConnectionsRef.current.set(remoteUserId, pc);
      makingOfferRef.current.set(remoteUserId, false);
      ignoreOfferRef.current.set(remoteUserId, false);
      isSettingRemoteAnswerPendingRef.current.set(remoteUserId, false);

      if (initTransceivers) {
        const audioTransceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
        const videoTransceiver = pc.addTransceiver('video', { direction: 'sendrecv' });

        // Tag senders so we can identify them even when track is null
        (audioTransceiver.sender as any).trackType = 'audio';
        (videoTransceiver.sender as any).trackType = 'video';

        // Attach current local tracks if active
        const stream = localStreamRef.current;
        if (micOnRef.current && stream) {
          const aTrack = stream.getAudioTracks().find((t) => t.readyState === 'live');
          if (aTrack) audioTransceiver.sender.replaceTrack(aTrack).catch(() => {});
        }
        if (camOnRef.current && stream) {
          const vTrack = stream.getVideoTracks().find((t) => t.readyState === 'live');
          if (vTrack) videoTransceiver.sender.replaceTrack(vTrack).catch(() => {});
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
          socket.emit('webrtc:ice-candidate', {
            roomId,
            targetUserId: remoteUserId,
            candidate: event.candidate.toJSON(),
            streamType: 'video',
          });
        }
      };

      // Handle incoming remote media tracks
      pc.ontrack = (event) => {
        console.log(
          `[WebRTC] Received remote track (${event.track.kind}) from ${remoteUserId}: id=${event.track.id}, muted=${event.track.muted}, readyState=${event.track.readyState}, mid=${event.transceiver?.mid}`
        );
        setRemoteStreams((prev) => {
          const next = new Map(prev);
          const existing = next.get(remoteUserId);
          if (existing) {
            // Remove ended tracks of the same kind and add the newly arrived track
            const keptTracks = existing
              .getTracks()
              .filter((t) => t.id === event.track.id || t.readyState !== 'ended' || t.kind !== event.track.kind);
            if (!keptTracks.some((t) => t.id === event.track.id)) {
              keptTracks.push(event.track);
            }
            next.set(remoteUserId, new MediaStream(keptTracks));
          } else {
            const baseStream = event.streams[0];
            if (baseStream) {
              const tracks = baseStream.getTracks();
              if (!tracks.some((t) => t.id === event.track.id)) {
                baseStream.addTrack(event.track);
              }
              next.set(remoteUserId, new MediaStream(baseStream.getTracks()));
            } else {
              next.set(remoteUserId, new MediaStream([event.track]));
            }
          }
          return next;
        });

        // Trigger remote stream update when track un-mutes (e.g. remote peer enables mic/camera)
        event.track.onunmute = () => {
          console.log(`[WebRTC] Remote track unmuted (${event.track.kind}) from ${remoteUserId}`);
          setRemoteStreams((prev) => {
            const next = new Map(prev);
            const current = next.get(remoteUserId);
            if (current) {
              next.set(remoteUserId, new MediaStream(current.getTracks()));
            }
            return next;
          });
        };

        event.track.onended = () => {
          console.log(`[WebRTC] Remote track ended (${event.track.kind}) from ${remoteUserId}`);
        };
      };

      pc.onconnectionstatechange = () => {
        console.log(`[WebRTC] Connection state to ${remoteUserId}: ${pc.connectionState}`);
        if (pc.connectionState === 'failed') {
          negotiatePeer(remoteUserId, pc, true);
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          console.warn(`[WebRTC] ICE failed for ${remoteUserId}; triggering ICE restart`);
          negotiatePeer(remoteUserId, pc, true);
        }
      };

      return pc;
    },
    [roomId, negotiatePeer]
  );

  /**
   * Whenever localStream, camOn, or micOn changes, sync tracks across all active peer connections
   * and renegotiate if any transceiver's negotiated direction wasn't sending yet.
   */
  useEffect(() => {
    peerConnectionsRef.current.forEach((pc, peerId) => {
      const needsRenegotiation = syncLocalTracksToPeer(pc, peerId);
      if (needsRenegotiation && pc.signalingState === 'stable') {
        console.log(`[WebRTC] Transceiver direction requires renegotiation with ${peerId}`);
        negotiatePeer(peerId, pc);
      }
    });
  }, [localStream, camOn, micOn, syncLocalTracksToPeer, negotiatePeer]);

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

      console.log(`[WebRTC] Received offer from ${peerUserId}`);
      const existingTimer = offerWatchdogsRef.current.get(peerUserId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        offerWatchdogsRef.current.delete(peerUserId);
      }
      let pc = peerConnectionsRef.current.get(peerUserId);
      if (!pc || pc.signalingState === 'closed') {
        // Create without pre-adding orphan transceivers so setRemoteDescription binds cleanly
        pc = createPeerConnection(peerUserId, false);
      }

      const polite = isPolitePeer(peerUserId);
      const readyForOffer =
        !makingOfferRef.current.get(peerUserId) &&
        (pc.signalingState === 'stable' || Boolean(isSettingRemoteAnswerPendingRef.current.get(peerUserId)));
      const offerCollision = !readyForOffer;
      const ignoreOffer = !polite && offerCollision;
      ignoreOfferRef.current.set(peerUserId, ignoreOffer);

      if (ignoreOffer) {
        console.log(`[WebRTC] Ignoring colliding offer from ${peerUserId} (impolite peer)`);
        return;
      }

      try {
        if (offerCollision && pc.signalingState === 'have-local-offer') {
          console.log(`[WebRTC] Rolling back local offer on glare with ${peerUserId} (polite peer)`);
          await pc.setLocalDescription({ type: 'rollback' });
        }

        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));

        // Flush any buffered ICE candidates for this peer
        const buffered = pendingIceCandidatesRef.current.get(peerUserId) || [];
        for (const candidate of buffered) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        }
        pendingIceCandidatesRef.current.delete(peerUserId);

        // Bind local audio/video tracks and enforce sendrecv BEFORE creating the answer
        syncLocalTracksToPeer(pc, peerUserId);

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

      console.log(`[WebRTC] Received answer from ${peerUserId}`);
      const pc = peerConnectionsRef.current.get(peerUserId);
      if (!pc || pc.signalingState === 'closed') return;
      if (pc.signalingState !== 'have-local-offer') {
        console.log(`[WebRTC] Ignoring stale answer from ${peerUserId} in state=${pc.signalingState}`);
        return;
      }

      isSettingRemoteAnswerPendingRef.current.set(peerUserId, true);
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));

        // Flush buffered candidates
        const buffered = pendingIceCandidatesRef.current.get(peerUserId) || [];
        for (const candidate of buffered) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
        }
        pendingIceCandidatesRef.current.delete(peerUserId);

        // Verify local tracks are attached to the now-negotiated transceivers
        syncLocalTracksToPeer(pc, peerUserId);
      } catch (err) {
        console.warn(`[WebRTC] Failed to apply answer from ${peerUserId}:`, err);
      } finally {
        isSettingRemoteAnswerPendingRef.current.set(peerUserId, false);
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
      if (ignoreOfferRef.current.get(peerUserId)) return;

      const pc = peerConnectionsRef.current.get(peerUserId);
      if (pc && pc.remoteDescription && pc.remoteDescription.type) {
        try {
          await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
        } catch {
          // Ignore stale candidate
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
  }, [inCall, roomId, currentUserId, createPeerConnection, syncLocalTracksToPeer, isPolitePeer]);

  /**
   * Peer lifecycle effect:
   * Manages creating/closing RTCPeerConnections as participants join or leave the live call.
   */
  useEffect(() => {
    if (!inCall || !roomId || !currentUserId) {
      // Clean up all peer connections if user leaves call
      offerWatchdogsRef.current.forEach((timer) => clearTimeout(timer));
      offerWatchdogsRef.current.clear();
      peerConnectionsRef.current.forEach((pc) => pc.close());
      peerConnectionsRef.current.clear();
      pendingIceCandidatesRef.current.clear();
      makingOfferRef.current.clear();
      ignoreOfferRef.current.clear();
      isSettingRemoteAnswerPendingRef.current.clear();
      setRemoteStreams(new Map());
      return;
    }

    // Identify all remote peers who are currently in the live call
    const inLiveRemotePeers = (participants || []).filter(
      (p): p is Participant => Boolean(p && p.id && (!currentUserId || p.id !== currentUserId))
    );

    // Clean up connections for participants who left
    const inLiveRemoteIds = new Set(inLiveRemotePeers.map((p) => p.id));
    for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
      if (!inLiveRemoteIds.has(peerId)) {
        console.log(`[WebRTC] Closing peer connection for departed user ${peerId}`);
        const timer = offerWatchdogsRef.current.get(peerId);
        if (timer) {
          clearTimeout(timer);
          offerWatchdogsRef.current.delete(peerId);
        }
        pc.close();
        peerConnectionsRef.current.delete(peerId);
        pendingIceCandidatesRef.current.delete(peerId);
        makingOfferRef.current.delete(peerId);
        ignoreOfferRef.current.delete(peerId);
        isSettingRemoteAnswerPendingRef.current.delete(peerId);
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
      let pc = peerConnectionsRef.current.get(peerId);
      if (pc && (pc.signalingState === 'closed' || pc.connectionState === 'failed')) {
        pc.close();
        peerConnectionsRef.current.delete(peerId);
        pc = undefined;
      }

      if (!pc) {
        // Deterministic initiator tie-breaker:
        // Lexicographically greater user ID initiates the offer and owns initial transceivers.
        const shouldInitiate = currentUserId.localeCompare(peerId) > 0;
        if (shouldInitiate) {
          pc = createPeerConnection(peerId, true);
          negotiatePeer(peerId, pc);
        } else {
          // Wait for offer from initiator without pre-creating orphan transceivers
          const passivePc = createPeerConnection(peerId, false);
          // Fallback watchdog: if this user refreshed while the remote peer stayed in-call,
          // the remote peer may still hold a stale PC and not send a fresh offer promptly.
          const watchdog = setTimeout(() => {
            offerWatchdogsRef.current.delete(peerId);
            const currentPc = peerConnectionsRef.current.get(peerId);
            if (
              currentPc === passivePc &&
              currentPc.signalingState === 'stable' &&
              !currentPc.currentRemoteDescription
            ) {
              console.log(`[WebRTC] Offer watchdog expired for ${peerId}; initiating fallback offer`);
              negotiatePeer(peerId, currentPc);
            }
          }, 2500);
          offerWatchdogsRef.current.set(peerId, watchdog);
        }
      }
    });
  }, [inCall, roomId, currentUserId, participants, createPeerConnection, negotiatePeer]);

  return {
    remoteStreams,
  };
}
