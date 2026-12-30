import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { LogLevel } from './logger';
import {
  BROADCAST_EVENT,
  CHANNEL_PREFIX,
  CONNECTION_TIMEOUT_MS,
  CREATOR_MAX_VISIBLE_FAILURES,
  CREATOR_RECONNECT_DELAY_MS,
  DATA_CHANNEL_LABEL,
  ICE_SERVERS,
  JOIN_RETRY_INTERVAL_MS,
  LOW_WATER_MARK,
  PROTOCOL_VERSION,
  extractCandidateType,
  generatePeerId,
  parseSignalMessage,
  shortPeerId,
  type CandidateInfo,
  type SignalMessage,
} from './protocol';
import { createSignallingClient } from './supabaseClient';

export type SessionPhase =
  | 'waiting-for-peer'
  | 'subscribing'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'busy'
  | 'disconnected';

export type SessionRole = 'creator' | 'joiner';

export interface WebRTCSessionCallbacks {
  onPhaseChange: (phase: SessionPhase, message?: string) => void;
  onCandidateInfo: (info: CandidateInfo | null) => void;
  onDataChannelOpen: (channel: RTCDataChannel) => void;
  onDataChannelMessage: (data: string | ArrayBuffer) => void;
  onDataChannelClose: (reason: string) => void;
  onConnectionWarning: (warning: string | null) => void;
  onTimeoutDeadline: (deadlineMs: number | null) => void;
  onLog: (level: LogLevel, message: string) => void;
}

export class WebRTCSession {
  readonly code: string;
  readonly role: SessionRole;
  readonly peerId: string;

  private callbacks: WebRTCSessionCallbacks;
  private supabase: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private channelLeft = false;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private remotePeerId: string | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  private joinRetryTimer: ReturnType<typeof setInterval> | null = null;
  private hasReceivedOffer = false;
  private creatorReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private visibleFailedAttempts = 0;
  private isResubscribing = false;
  private channelRemovalPromise: Promise<void> | null = null;
  private visibilityListener: (() => void) | null = null;
  private statsTimers: ReturnType<typeof setTimeout>[] = [];
  private lastCandidateSummary = '';
  private destroyed = false;
  private everConnected = false;
  private failedOrBusy = false;

  constructor(code: string, role: SessionRole, callbacks: WebRTCSessionCallbacks) {
    this.code = code;
    this.role = role;
    this.peerId = generatePeerId();
    this.callbacks = callbacks;
  }

  get dataChannel(): RTCDataChannel | null {
    return this.dc;
  }

  start(): void {
    if (this.destroyed) return;

    this.callbacks.onLog(
      'info',
      `Starting ${this.role} session for code ${this.code} (peer ${shortPeerId(this.peerId)})`,
    );

    try {
      this.supabase = createSignallingClient();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize signalling client.';
      this.fail(msg);
      return;
    }

    if (this.role === 'creator') {
      this.attachVisibilityListener();
    }

    // Joiners enforce the 20s timeout right away so a dead/missing code fails cleanly.
    // Creators start the 20s timeout once a joiner arrives so the user has time to scan the QR code.
    if (this.role === 'joiner') {
      this.startTimeout('No response within 20 seconds. Make sure the creator screen is open and try again.');
    }

    const channelName = `${CHANNEL_PREFIX}${this.code}`;
    this.callbacks.onPhaseChange('subscribing', `Joining signalling channel ${channelName}...`);
    this.subscribeToChannel();
  }

  private subscribeToChannel(): void {
    if (this.destroyed || this.failedOrBusy || this.channelLeft || !this.supabase) return;

    const channelName = `${CHANNEL_PREFIX}${this.code}`;
    this.callbacks.onLog('info', `Subscribing to channel ${channelName} (broadcast self: false)`);

    const channel = this.supabase.channel(channelName, {
      config: {
        broadcast: { self: false },
      },
    });
    this.channel = channel;

    channel.on('broadcast', { event: BROADCAST_EVENT }, (envelope: { payload?: unknown }) => {
      if (channel !== this.channel || this.destroyed || this.failedOrBusy || this.channelLeft) return;
      const msg = parseSignalMessage(envelope.payload);
      if (!msg) {
        this.callbacks.onLog('warn', 'Ignored malformed signalling message');
        return;
      }
      if (msg.from === this.peerId) {
        return;
      }
      void this.handleSignal(msg);
    });

    channel.subscribe((status, err) => {
      if (channel !== this.channel || this.destroyed || this.channelLeft) return;

      if (err) {
        this.callbacks.onLog('error', `Channel status ${status}: ${err.message}`);
      } else {
        this.callbacks.onLog('info', `Channel subscription status: ${status}`);
      }

      if (status === 'SUBSCRIBED') {
        if (this.role === 'creator') {
          this.visibleFailedAttempts = 0;
          if (!this.remotePeerId) {
            this.callbacks.onPhaseChange('waiting-for-peer', 'Waiting for the other device to join...');
          }
        } else {
          this.callbacks.onPhaseChange('connecting', 'Joined channel. Sending join signal...');
          this.startJoinRetry();
        }
        return;
      }

      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (this.isCreatorWaitingForPeer()) {
          this.handleCreatorChannelLoss(status);
          return;
        }

        if (status === 'CHANNEL_ERROR') {
          this.fail('Signalling channel error. Check your network and try again.');
        } else if (status === 'TIMED_OUT') {
          this.fail('Signalling channel subscription timed out. Try again.');
        } else if (!this.everConnected && !this.failedOrBusy) {
          this.fail('Signalling channel closed before connection completed.');
        }
      }
    });
  }

  private isCreatorWaitingForPeer(): boolean {
    return (
      this.role === 'creator' &&
      this.remotePeerId === null &&
      !this.everConnected &&
      !this.failedOrBusy &&
      !this.destroyed &&
      !this.channelLeft
    );
  }

  private isPageHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private attachVisibilityListener(): void {
    if (typeof document === 'undefined') return;
    this.removeVisibilityListener();

    this.visibilityListener = () => {
      if (document.visibilityState !== 'visible') return;
      if (!this.isCreatorWaitingForPeer()) return;
      if (this.channel && this.channel.state === 'joined') return;

      this.callbacks.onLog(
        'info',
        'Page became visible while waiting for peer; checking signalling channel',
      );
      void this.resubscribeCreatorChannel();
    };
    document.addEventListener('visibilitychange', this.visibilityListener);
  }

  private removeVisibilityListener(): void {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
    }
    this.visibilityListener = null;
  }

  private clearCreatorReconnectTimer(): void {
    if (this.creatorReconnectTimer !== null) {
      clearTimeout(this.creatorReconnectTimer);
      this.creatorReconnectTimer = null;
    }
  }

  private detachAndRemoveOldChannel(): void {
    const oldChannel = this.channel;
    this.channel = null;
    if (!oldChannel) return;

    const removePromise = (
      this.supabase ? this.supabase.removeChannel(oldChannel) : oldChannel.unsubscribe()
    )
      .then(() => undefined)
      .catch((err) => {
        const text = err instanceof Error ? err.message : String(err);
        this.callbacks.onLog('warn', `Error removing old channel: ${text}`);
      });

    const prev = this.channelRemovalPromise;
    this.channelRemovalPromise = prev
      ? prev.then(() => removePromise)
      : removePromise;
  }

  private handleCreatorChannelLoss(status: string): void {
    this.detachAndRemoveOldChannel();
    this.clearCreatorReconnectTimer();

    if (this.isPageHidden()) {
      this.callbacks.onLog(
        'warn',
        `Channel ${status} while page is hidden; waiting until visible to reconnect`,
      );
      this.callbacks.onPhaseChange('subscribing', 'Reconnecting...');
      return;
    }

    this.visibleFailedAttempts += 1;
    this.callbacks.onLog(
      'warn',
      `Channel ${status} while waiting for peer (attempt ${this.visibleFailedAttempts}/${CREATOR_MAX_VISIBLE_FAILURES})`,
    );

    if (this.visibleFailedAttempts >= CREATOR_MAX_VISIBLE_FAILURES) {
      this.fail('Signalling channel unavailable after 3 attempts. Check your network and try again.');
      return;
    }

    this.callbacks.onPhaseChange('subscribing', 'Reconnecting...');
    this.creatorReconnectTimer = setTimeout(() => {
      this.creatorReconnectTimer = null;
      if (!this.isCreatorWaitingForPeer() || this.isPageHidden()) return;
      void this.resubscribeCreatorChannel();
    }, CREATOR_RECONNECT_DELAY_MS);
  }

  private async resubscribeCreatorChannel(): Promise<void> {
    if (this.isResubscribing || !this.isCreatorWaitingForPeer() || this.isPageHidden()) return;

    this.isResubscribing = true;
    this.clearCreatorReconnectTimer();
    this.callbacks.onPhaseChange('subscribing', 'Reconnecting...');

    try {
      if (this.channel && this.channel.state !== 'joined') {
        this.detachAndRemoveOldChannel();
      }
      if (this.channelRemovalPromise) {
        await this.channelRemovalPromise;
        this.channelRemovalPromise = null;
      }
      if (!this.isCreatorWaitingForPeer() || this.isPageHidden()) return;
      if (this.channel && this.channel.state === 'joined') return;

      this.subscribeToChannel();
    } finally {
      this.isResubscribing = false;
    }
  }

  private startJoinRetry(): void {
    this.stopJoinRetry();
    if (
      this.role !== 'joiner' ||
      this.destroyed ||
      this.failedOrBusy ||
      this.channelLeft ||
      this.everConnected ||
      this.hasReceivedOffer
    ) {
      return;
    }

    void this.sendJoinSignal();
    this.joinRetryTimer = setInterval(() => {
      if (
        this.destroyed ||
        this.failedOrBusy ||
        this.channelLeft ||
        this.everConnected ||
        this.hasReceivedOffer
      ) {
        this.stopJoinRetry();
        return;
      }
      void this.sendJoinSignal();
    }, JOIN_RETRY_INTERVAL_MS);
  }

  private stopJoinRetry(): void {
    if (this.joinRetryTimer !== null) {
      clearInterval(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
  }

  private sendJoinSignal(): Promise<void> {
    return this.sendSignal({
      v: PROTOCOL_VERSION,
      from: this.peerId,
      type: 'join',
      data: {},
    });
  }

  private startTimeout(message: string): void {
    this.clearTimeout();
    const deadline = Date.now() + CONNECTION_TIMEOUT_MS;
    this.callbacks.onTimeoutDeadline(deadline);
    this.timeoutHandle = setTimeout(() => {
      if (this.destroyed || this.everConnected || this.failedOrBusy) return;
      this.stopJoinRetry();
      this.callbacks.onLog('error', `Connection timed out after ${CONNECTION_TIMEOUT_MS / 1000}s`);
      this.fail(message);
    }, CONNECTION_TIMEOUT_MS);
  }

  private clearTimeout(): void {
    if (this.timeoutHandle !== null) {
      clearTimeout(this.timeoutHandle);
      this.timeoutHandle = null;
    }
    this.callbacks.onTimeoutDeadline(null);
  }

  private async sendSignal(message: SignalMessage): Promise<void> {
    if (!this.channel || this.channelLeft || this.destroyed) return;

    const targetNote =
      'to' in message.data && typeof message.data.to === 'string'
        ? ` -> ${shortPeerId(message.data.to)}`
        : '';
    this.callbacks.onLog('info', `tx signal: ${message.type}${targetNote}`);

    try {
      const result = await this.channel.send({
        type: 'broadcast',
        event: BROADCAST_EVENT,
        payload: message,
      });
      if (result !== 'ok') {
        this.callbacks.onLog('warn', `Signal ${message.type} broadcast result: ${result}`);
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      this.callbacks.onLog('error', `Failed to send signal ${message.type}: ${text}`);
    }
  }

  private async handleSignal(msg: SignalMessage): Promise<void> {
    // Handle busy first: only the addressed peer reacts, the connected pair ignores it.
    if (msg.type === 'busy') {
      if (msg.data.to !== this.peerId) {
        return;
      }
      this.callbacks.onLog('warn', `rx signal: busy from ${shortPeerId(msg.from)} (${msg.data.reason})`);
      this.failedOrBusy = true;
      this.stopJoinRetry();
      this.clearCreatorReconnectTimer();
      this.clearTimeout();
      this.removeVisibilityListener();
      this.callbacks.onPhaseChange('busy', msg.data.reason || 'This code already has two devices connected.');
      await this.leaveChannel();
      this.closePeerConnection();
      return;
    }

    if (msg.type === 'join') {
      this.callbacks.onLog('info', `rx signal: join from ${shortPeerId(msg.from)}`);

      if (this.role === 'creator') {
        if (!this.remotePeerId) {
          this.remotePeerId = msg.from;
          this.clearCreatorReconnectTimer();
          this.callbacks.onPhaseChange('connecting', 'Peer joined. Creating WebRTC offer...');
          this.startTimeout(
            'Could not open a direct WebRTC connection within 20 seconds (no TURN server is used).',
          );
          await this.createOfferForPeer(msg.from);
          return;
        }
        if (this.remotePeerId === msg.from) {
          // Idempotent ignore for duplicate join from the paired peer
          return;
        }
        // Third device attempting to join the same code
        this.callbacks.onLog('warn', `Rejecting third peer ${shortPeerId(msg.from)} with busy`);
        await this.sendSignal({
          v: PROTOCOL_VERSION,
          from: this.peerId,
          type: 'busy',
          data: {
            to: msg.from,
            reason: 'This code already has two devices connected.',
          },
        });
        return;
      }

      // Joiner: if another device tries to join this code while pairing, reply busy to that third device
      if (this.remotePeerId && msg.from !== this.remotePeerId) {
        this.callbacks.onLog('warn', `Rejecting extra peer ${shortPeerId(msg.from)} with busy`);
        await this.sendSignal({
          v: PROTOCOL_VERSION,
          from: this.peerId,
          type: 'busy',
          data: {
            to: msg.from,
            reason: 'This code already has two devices connected.',
          },
        });
      }
      return;
    }

    // For offer, answer, and ice, ignore messages addressed to a different peer.
    if (msg.data.to !== this.peerId) {
      return;
    }

    if (msg.type === 'offer') {
      this.callbacks.onLog('info', `rx signal: offer from ${shortPeerId(msg.from)}`);
      if (this.role !== 'joiner') return;
      if (this.remotePeerId && this.remotePeerId !== msg.from) {
        this.callbacks.onLog('warn', `Ignoring offer from unexpected peer ${shortPeerId(msg.from)}`);
        return;
      }
      this.hasReceivedOffer = true;
      this.stopJoinRetry();
      this.remotePeerId = msg.from;
      this.callbacks.onPhaseChange('connecting', 'Received offer. Creating WebRTC answer...');
      await this.handleOffer(msg.from, msg.data.sdp);
      return;
    }

    if (msg.type === 'answer') {
      this.callbacks.onLog('info', `rx signal: answer from ${shortPeerId(msg.from)}`);
      if (this.role !== 'creator') return;
      if (msg.from !== this.remotePeerId || !this.pc) return;
      await this.handleAnswer(msg.data.sdp);
      return;
    }

    if (msg.type === 'ice') {
      if (this.remotePeerId && msg.from !== this.remotePeerId) return;
      const candType = extractCandidateType(msg.data.candidate);
      this.callbacks.onLog('info', `rx signal: ice (${candType}) from ${shortPeerId(msg.from)}`);

      const candidateInit: RTCIceCandidateInit = {
        candidate: msg.data.candidate,
        sdpMid: msg.data.sdpMid,
        sdpMLineIndex: msg.data.sdpMLineIndex,
      };

      if (this.pc && this.pc.remoteDescription) {
        try {
          await this.pc.addIceCandidate(candidateInit);
        } catch (err) {
          const text = err instanceof Error ? err.message : String(err);
          this.callbacks.onLog('warn', `Failed to add ICE candidate (${candType}): ${text}`);
        }
      } else {
        this.pendingIce.push(candidateInit);
        this.callbacks.onLog('info', `Queued ICE candidate (${candType}); total queued: ${this.pendingIce.length}`);
      }
    }
  }

  private ensurePeerConnection(): RTCPeerConnection {
    if (this.pc) return this.pc;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    this.pc = pc;

    this.callbacks.onLog(
      'info',
      'Created RTCPeerConnection (STUN only: stun:stun.l.google.com:19302, no TURN)',
    );

    pc.onicegatheringstatechange = () => {
      if (this.destroyed) return;
      this.callbacks.onLog('info', `ICE gathering state: ${pc.iceGatheringState}`);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      this.callbacks.onLog('info', `ICE connection state: ${pc.iceConnectionState}`);
    };

    pc.onsignalingstatechange = () => {
      if (this.destroyed) return;
      this.callbacks.onLog('info', `Signalling state: ${pc.signalingState}`);
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      const state = pc.connectionState;
      this.callbacks.onLog('info', `Peer connection state: ${state}`);

      if (state === 'disconnected') {
        if (this.everConnected) {
          this.callbacks.onConnectionWarning('Peer connection interrupted. Attempting to recover...');
        }
      } else if (state === 'connected') {
        this.callbacks.onConnectionWarning(null);
      } else if (state === 'failed') {
        if (!this.everConnected) {
          this.fail(
            'Direct WebRTC connection failed (STUN only, no TURN). These networks may block direct peer-to-peer traffic.',
          );
        } else {
          this.handlePostConnectDrop('Peer connection failed.');
        }
      } else if (state === 'closed') {
        if (this.everConnected) {
          this.handlePostConnectDrop('Peer connection closed.');
        }
      }
    };

    pc.onicecandidate = (event) => {
      if (this.destroyed || this.failedOrBusy || this.channelLeft) return;
      if (!event.candidate || !this.remotePeerId) return;

      const candType = extractCandidateType(event.candidate.candidate);
      this.callbacks.onLog('info', `Local ICE candidate gathered (${candType})`);

      void this.sendSignal({
        v: PROTOCOL_VERSION,
        from: this.peerId,
        type: 'ice',
        data: {
          to: this.remotePeerId,
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
        },
      });
    };

    pc.onicecandidateerror = (event) => {
      if (this.destroyed) return;
      const errEvent = event as RTCPeerConnectionIceErrorEvent;
      // Only log numeric error code and sanitized text; never log address or URL with sensitive host info.
      this.callbacks.onLog(
        'warn',
        `ICE candidate error code ${errEvent.errorCode || 'unknown'}: ${errEvent.errorText || 'STUN lookup issue'}`,
      );
    };

    pc.ondatachannel = (event) => {
      if (this.destroyed) return;
      this.callbacks.onLog(
        'info',
        `Incoming data channel: "${event.channel.label}" (ordered: ${event.channel.ordered})`,
      );
      this.attachDataChannel(event.channel);
    };

    return pc;
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.dc = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = LOW_WATER_MARK;

    channel.onopen = () => {
      if (this.destroyed) return;
      this.everConnected = true;
      this.stopJoinRetry();
      this.clearCreatorReconnectTimer();
      this.clearTimeout();
      this.callbacks.onConnectionWarning(null);
      this.callbacks.onLog(
        'info',
        `Data channel "${channel.label}" open (binaryType: ${channel.binaryType}, ordered: ${channel.ordered})`,
      );
      this.callbacks.onPhaseChange('connected', 'Direct WebRTC data channel open.');
      this.callbacks.onDataChannelOpen(channel);

      // Leave the Supabase channel once the data channel is open.
      void this.leaveChannel();

      // Inspect selected ICE candidate types via getStats().
      void this.inspectCandidateStats();
      this.statsTimers.push(setTimeout(() => void this.inspectCandidateStats(), 1000));
      this.statsTimers.push(setTimeout(() => void this.inspectCandidateStats(), 3000));
    };

    channel.onmessage = (event) => {
      if (this.destroyed) return;
      if (typeof event.data === 'string' || event.data instanceof ArrayBuffer) {
        this.callbacks.onDataChannelMessage(event.data);
      } else if (event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buf) => {
          if (!this.destroyed) this.callbacks.onDataChannelMessage(buf);
        });
      }
    };

    channel.onerror = (event) => {
      if (this.destroyed) return;
      const errMsg =
        'error' in event && event.error instanceof Error
          ? event.error.message
          : 'Data channel encountered an error.';
      this.callbacks.onLog('error', `Data channel error: ${errMsg}`);
      if (this.everConnected) {
        this.handlePostConnectDrop(`Data channel error: ${errMsg}`);
      } else {
        this.fail(`Data channel error: ${errMsg}`);
      }
    };

    channel.onclose = () => {
      if (this.destroyed) return;
      this.callbacks.onLog('info', 'Data channel closed');
      if (this.everConnected) {
        this.handlePostConnectDrop('The other device disconnected.');
      }
    };
  }

  private async createOfferForPeer(targetPeerId: string): Promise<void> {
    try {
      const pc = this.ensurePeerConnection();
      const channel = pc.createDataChannel(DATA_CHANNEL_LABEL, { ordered: true });
      this.attachDataChannel(channel);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (!pc.localDescription?.sdp) {
        throw new Error('Offer SDP missing after setLocalDescription.');
      }

      await this.sendSignal({
        v: PROTOCOL_VERSION,
        from: this.peerId,
        type: 'offer',
        data: {
          to: targetPeerId,
          sdp: pc.localDescription.sdp,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create WebRTC offer.';
      this.callbacks.onLog('error', `Offer creation failed: ${msg}`);
      this.fail(`Failed to create WebRTC offer: ${msg}`);
    }
  }

  private async handleOffer(fromPeerId: string, sdp: string): Promise<void> {
    try {
      const pc = this.ensurePeerConnection();
      await pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushPendingIce();

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (!pc.localDescription?.sdp) {
        throw new Error('Answer SDP missing after setLocalDescription.');
      }

      await this.sendSignal({
        v: PROTOCOL_VERSION,
        from: this.peerId,
        type: 'answer',
        data: {
          to: fromPeerId,
          sdp: pc.localDescription.sdp,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process WebRTC offer.';
      this.callbacks.onLog('error', `Offer handling failed: ${msg}`);
      this.fail(`Failed to process WebRTC offer: ${msg}`);
    }
  }

  private async handleAnswer(sdp: string): Promise<void> {
    if (!this.pc) return;
    try {
      await this.pc.setRemoteDescription({ type: 'answer', sdp });
      await this.flushPendingIce();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to apply WebRTC answer.';
      this.callbacks.onLog('error', `Answer handling failed: ${msg}`);
      this.fail(`Failed to apply WebRTC answer: ${msg}`);
    }
  }

  private async flushPendingIce(): Promise<void> {
    if (!this.pc || !this.pc.remoteDescription || this.pendingIce.length === 0) return;
    const queued = this.pendingIce.splice(0, this.pendingIce.length);
    this.callbacks.onLog('info', `Flushing ${queued.length} queued ICE candidate(s)`);

    for (const candidate of queued) {
      try {
        await this.pc.addIceCandidate(candidate);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        const candType = candidate.candidate ? extractCandidateType(candidate.candidate) : 'unknown';
        this.callbacks.onLog('warn', `Failed to apply queued ICE candidate (${candType}): ${text}`);
      }
    }
  }

  private async inspectCandidateStats(): Promise<void> {
    if (!this.pc || this.destroyed) return;
    try {
      const stats = await this.pc.getStats();
      let selectedPair: Record<string, unknown> | undefined;

      // Prefer transport.selectedCandidatePairId when available (standard in Chrome & Safari)
      stats.forEach((report) => {
        if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
          const pair = stats.get(report.selectedCandidatePairId) as Record<string, unknown> | undefined;
          if (pair) selectedPair = pair;
        }
      });

      // Fallback to candidate-pair marked selected or nominated+succeeded
      if (!selectedPair) {
        stats.forEach((report) => {
          if (report.type === 'candidate-pair') {
            if (report.selected === true) {
              selectedPair = report as Record<string, unknown>;
            } else if (!selectedPair && report.nominated === true && report.state === 'succeeded') {
              selectedPair = report as Record<string, unknown>;
            }
          }
        });
      }

      if (!selectedPair) {
        return;
      }

      const localId = selectedPair.localCandidateId as string | undefined;
      const remoteId = selectedPair.remoteCandidateId as string | undefined;
      const localCand = localId ? (stats.get(localId) as Record<string, unknown> | undefined) : undefined;
      const remoteCand = remoteId ? (stats.get(remoteId) as Record<string, unknown> | undefined) : undefined;

      const info: CandidateInfo = {
        localType: typeof localCand?.candidateType === 'string' ? localCand.candidateType : 'unknown',
        remoteType: typeof remoteCand?.candidateType === 'string' ? remoteCand.candidateType : 'unknown',
        localProtocol: typeof localCand?.protocol === 'string' ? localCand.protocol : undefined,
        remoteProtocol: typeof remoteCand?.protocol === 'string' ? remoteCand.protocol : undefined,
      };

      const summary = `${info.localType}${info.localProtocol ? '/' + info.localProtocol : ''} <-> ${info.remoteType}${info.remoteProtocol ? '/' + info.remoteProtocol : ''}`;
      if (summary !== this.lastCandidateSummary) {
        this.lastCandidateSummary = summary;
        this.callbacks.onCandidateInfo(info);
        this.callbacks.onLog('info', `Selected ICE candidates: local=${info.localType}, remote=${info.remoteType}`);
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      this.callbacks.onLog('warn', `Could not read WebRTC stats: ${text}`);
    }
  }

  private fail(message: string): void {
    if (this.destroyed || this.failedOrBusy) return;
    this.failedOrBusy = true;
    this.stopJoinRetry();
    this.clearCreatorReconnectTimer();
    this.clearTimeout();
    this.removeVisibilityListener();
    this.callbacks.onLog('error', message);
    this.callbacks.onPhaseChange('failed', message);
    void this.leaveChannel();
    this.closePeerConnection();
  }

  private handlePostConnectDrop(reason: string): void {
    if (this.destroyed || this.failedOrBusy) return;
    this.failedOrBusy = true;
    this.stopJoinRetry();
    this.clearCreatorReconnectTimer();
    this.removeVisibilityListener();
    this.clearStatsTimers();
    this.callbacks.onConnectionWarning(null);
    this.callbacks.onDataChannelClose(reason);
    this.callbacks.onPhaseChange('disconnected', reason);
  }

  private async leaveChannel(): Promise<void> {
    if (this.channelLeft) return;
    this.channelLeft = true;
    this.clearCreatorReconnectTimer();
    const ch = this.channel;
    this.channel = null;
    if (!ch) return;

    this.callbacks.onLog('info', `Leaving signalling channel ${CHANNEL_PREFIX}${this.code}`);
    try {
      if (this.supabase) {
        await this.supabase.removeChannel(ch);
      } else {
        await ch.unsubscribe();
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      this.callbacks.onLog('warn', `Error leaving channel: ${text}`);
    }
  }

  private clearStatsTimers(): void {
    for (const t of this.statsTimers) clearTimeout(t);
    this.statsTimers = [];
  }

  private closePeerConnection(): void {
    this.clearStatsTimers();
    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onmessage = null;
      this.dc.onerror = null;
      this.dc.onclose = null;
      try {
        this.dc.close();
      } catch {
        // Ignore close errors
      }
      this.dc = null;
    }
    if (this.pc) {
      this.pc.onicegatheringstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.onsignalingstatechange = null;
      this.pc.onconnectionstatechange = null;
      this.pc.onicecandidate = null;
      this.pc.onicecandidateerror = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        // Ignore close errors
      }
      this.pc = null;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopJoinRetry();
    this.clearCreatorReconnectTimer();
    this.clearTimeout();
    this.removeVisibilityListener();
    void this.leaveChannel();
    this.closePeerConnection();
  }
}
