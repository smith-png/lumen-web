# Lumen Transfer Test Protocol (v1)

This document specifies the exact pairing, signalling, WebRTC data channel, and file transfer protocol implemented by **Lumen Web - Transfer Test** so other clients (such as an Android app) can interoperate directly.

## 1. Pairing Code Format

- **Alphabet** (31 characters, omitting visually ambiguous `I`, `L`, `O`, `0`, `1`):
  ```
  ABCDEFGHJKMNPQRSTUVWXYZ23456789
  ```
- **Length**: 6 characters.
- **Generation**: Cryptographically random bytes with rejection sampling (accept byte `< 248`, then index `byte % 31`) to avoid modulo bias.
- **Normalization**: Trim whitespace, convert to uppercase, strip non-alphanumeric characters.
- **Validation regex**:
  ```
  ^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$
  ```
- **Join URL format**:
  ```
  <origin>/?code=<CODE>
  ```
  Opening this URL automatically starts joining `<CODE>` when Supabase environment variables are configured.

## 2. Signalling Transport (Supabase Realtime Broadcast)

Signalling uses **Supabase Realtime Broadcast only** (no database tables, auth sessions, or storage).

- **Client configuration**:
  - `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (no hardcoded credentials).
  - Auth persistence disabled (`persistSession: false`, `autoRefreshToken: false`, `detectSessionInUrl: false`).
- **Channel name**:
  ```
  share:<CODE>
  ```
  Example: `share:K7M2P9`
- **Channel broadcast config**:
  ```json
  {
    "broadcast": {
      "self": false
    }
  }
  ```
- **Broadcast event name**: `signal`
- **Peer ID**: Unique string generated per session (UUID v4 via `crypto.randomUUID()`, falling back to 16 random bytes encoded as 32 lowercase hex characters).

## 3. Signalling Messages

Every broadcast payload has the exact top-level shape:

```json
{
  "v": 1,
  "from": "<senderPeerId>",
  "type": "join | offer | answer | ice | busy",
  "data": {}
}
```

Receiver validation rules:
- Drop messages where `v !== 1`.
- Drop messages where `from` is empty/missing or `from === selfPeerId`.
- Drop messages with unknown `type` or missing/non-object `data`.

### Message Types

#### `join` (Joiner -> Broadcast)
Sent by the joiner **only after** its Supabase channel subscription reports status `SUBSCRIBED`: sent immediately once, and then repeated every **2,000 ms** until an `offer` or `busy` reply arrives, the session fails or is destroyed, or the 20-second timeout ends (at most one retry timer runs at a time).

```json
{
  "v": 1,
  "from": "<joinerPeerId>",
  "type": "join",
  "data": {}
}
```

#### `offer` (Creator -> Joiner)
Sent by the creator after receiving the first `join` message and creating the `RTCPeerConnection` and data channel.

```json
{
  "v": 1,
  "from": "<creatorPeerId>",
  "type": "offer",
  "data": {
    "to": "<joinerPeerId>",
    "sdp": "<offer SDP string>"
  }
}
```

#### `answer` (Joiner -> Creator)
Sent by the joiner after applying the remote offer and flushing any queued ICE candidates.

```json
{
  "v": 1,
  "from": "<joinerPeerId>",
  "type": "answer",
  "data": {
    "to": "<creatorPeerId>",
    "sdp": "<answer SDP string>"
  }
}
```

#### `ice` (Peer -> Peer)
Sent as local non-null ICE candidates are gathered (while still subscribed to the signalling channel).

```json
{
  "v": 1,
  "from": "<senderPeerId>",
  "type": "ice",
  "data": {
    "to": "<targetPeerId>",
    "candidate": "<SDP candidate string>",
    "sdpMid": "0",
    "sdpMLineIndex": 0
  }
}
```
(`sdpMid` may be `null` and `sdpMLineIndex` may be `null`.)

#### `busy` (Paired peer -> Third peer)
Sent when a third peer sends `join` while two peers are already paired on the channel.

```json
{
  "v": 1,
  "from": "<pairedPeerId>",
  "type": "busy",
  "data": {
    "to": "<thirdPeerId>",
    "reason": "This code already has two devices connected."
  }
}
```

### Pairing Rules & Edge Cases

1. **Two devices per code**:
   - Creator locks `remotePeerId` to the `from` of the first `join` message it receives.
   - Duplicate `join` messages from the same `remotePeerId` are ignored (idempotent).
   - Any `join` from a different `peerId` receives a `busy` message with `data.to` set to that third peer's ID.
   - While still on the signalling channel, if the joiner has locked onto a creator `remotePeerId` and sees a `join` from a third peer, it also replies `busy` addressed to that third peer.
   - On receiving `busy`, a client checks `data.to === selfPeerId`. If it does not match, the connected/pairing pair ignores it. If it matches, the third peer closes its channel and peer connection and shows the busy message.
   - Once the data channel opens, both peers leave the Supabase channel. If a third device joins after both have left, nobody responds and the third device times out after 20 seconds.
2. **Join retry & idempotent creator offer**:
   - After subscribing (`SUBSCRIBED`), the joiner sends `join` immediately and retries every **2,000 ms** on a single timer.
   - The joiner stops retrying as soon as an `offer` or `busy` addressed to it arrives, the session fails or is destroyed, or the 20-second connection timeout expires.
   - The creator locks `remotePeerId` on the first `join` it receives, ignores repeat `join` messages from that same `remotePeerId`, and creates only one offer.
3. **Creator signalling recovery (while waiting for a peer)**:
   - While the creator has not yet received a peer (`remotePeerId` is unset), a channel `CHANNEL_ERROR`, `TIMED_OUT`, or `CLOSED` status does not fail the session immediately.
   - The creator removes the old channel first (ignoring any late callbacks from it) and displays `"Reconnecting..."`.
   - If the page is hidden (`document.visibilityState === "hidden"`), the creator waits without counting a visible failure. When the page becomes visible again, it checks the channel and resubscribes if not `"joined"`, reusing the same pairing `code` and `peerId`.
   - While visible, after **3 failed attempts** (`CHANNEL_ERROR`, `TIMED_OUT`, or `CLOSED`), the creator fails the session and shows the failure screen. A successful `SUBSCRIBED` resets the visible failure counter.
   - The visibility listener is removed when the session ends. Once a peer has joined, any subsequent signalling channel failure fails the session immediately as normal.
4. **Addressing filter**:
   - For `offer`, `answer`, and `ice`, receivers ignore any message where `data.to !== selfPeerId`.
   - Once `remotePeerId` is locked, messages from any other `from` (except answering a new `join` with `busy`) are ignored.
5. **ICE candidate queueing**:
   - If an `ice` message arrives before `remoteDescription` is set (including before `offer` arrives on the joiner), append it to an in-memory queue.
   - Immediately after `setRemoteDescription(...)` succeeds, flush all queued candidates via `addIceCandidate(...)` in arrival order.
6. **Leaving signalling channel**:
   - As soon as the WebRTC data channel emits `open`, both peers unsubscribe and remove the Supabase channel (`removeChannel`).
7. **20-second connection timeout**:
   - **Joiner**: Starts a 20,000 ms timer immediately when beginning to join the code.
   - **Creator**: Waits for the first `join` message (so the user has time to scan the QR code), then starts a 20,000 ms timer when creating the offer.
   - If the data channel is not open when the timer fires, the client stops any join retries, stops signalling, closes the peer connection, and shows a failure message with a "Try again" action.

## 4. WebRTC & Data Channel Settings

- **ICE servers** (STUN only, **no TURN**):
  ```json
  [
    { "urls": "stun:stun.l.google.com:19302" }
  ]
  ```
- **Data channel** (created by the creator before `createOffer()`):
  - Label: `file-transfer`
  - Options: `{ "ordered": true }` (reliable and ordered; neither `maxRetransmits` nor `maxPacketLifeTime` is set)
  - `binaryType`: `"arraybuffer"` (set on both creator and joiner)
  - `bufferedAmountLowThreshold`: `1048576` bytes (1 MB)
- **Candidate diagnostics**:
  - After the data channel opens, call `RTCPeerConnection.getStats()` (and re-check at 1s and 3s if not yet populated).
  - Prefer `transport.selectedCandidatePairId`; fall back to a `candidate-pair` with `selected === true` or (`nominated === true && state === "succeeded"`).
  - Read `candidateType` (`host`, `srflx`, `prflx`, or `relay`) and optional `protocol` from the local and remote candidate reports.
  - Never log raw IP addresses, mDNS `.local` hostnames, SDP bodies, or API keys.

## 5. File Transfer Protocol

Transfers work in both directions independently over the single ordered, reliable `file-transfer` data channel. Within each direction, files are sent **one at a time** (sequential FIFO queue).

### Constants

| Constant | Value | Meaning |
| --- | --- | --- |
| `CHUNK_SIZE` | `16384` (16 KB) | Binary slice size sent per data channel message |
| `HIGH_WATER_MARK` | `4194304` (4 MB) | Sender pauses when `bufferedAmount > 4 MB` |
| `LOW_WATER_MARK` | `1048576` (1 MB) | Sender resumes on `bufferedamountlow` with 1 MB threshold |
| `MAX_FILE_SIZE` | `314572800` (300 MB) | Per-file limit (receiver assembles chunks in memory) |

### Control Messages (JSON text frames)

#### `file-start` (Sender -> Receiver)
Sent before the first binary chunk for a file.

```json
{
  "type": "file-start",
  "id": "<uniqueTransferId>",
  "name": "photo.jpg",
  "size": 123456,
  "mime": "image/jpeg"
}
```
- `size` is a non-negative integer byte count (0 is allowed for empty files).
- `mime` defaults to `"application/octet-stream"` if unknown.
- If `size > 314572800`, the receiver rejects the file immediately with `file-error` and discards subsequent chunks until `file-end`.

#### Binary Chunks (Sender -> Receiver)
- Raw `ArrayBuffer` binary frames of up to `16384` bytes (the final chunk may be smaller; a 0-byte file sends 0 binary frames).
- Sender reads each chunk with `file.slice(offset, offset + 16384).arrayBuffer()` and never loads the entire file into memory.
- Backpressure: before sending each chunk, while `dataChannel.bufferedAmount > 4194304`, wait for `bufferedamountlow` (with `bufferedAmountLowThreshold = 1048576`). Also guard against channel close/error so waits never hang.

#### `file-end` (Sender -> Receiver)
Sent immediately after the last binary chunk.

```json
{
  "type": "file-end",
  "id": "<uniqueTransferId>"
}
```

#### `file-received` (Receiver -> Sender)
Sent after `file-end` when the total received byte count equals `size` and the file blob was assembled successfully.

```json
{
  "type": "file-received",
  "id": "<uniqueTransferId>",
  "bytes": 123456
}
```

#### `file-error` (Receiver -> Sender)
Sent if `file-start` exceeds 300 MB, `file-end` has no matching `file-start`, the received byte count does not match `size`, or file assembly fails.

```json
{
  "type": "file-error",
  "id": "<uniqueTransferId>",
  "reason": "Byte count mismatch: expected 123456, received 120000"
}
```

### Sequencing
After sending `file-end`, the sender waits for the matching `file-received` or `file-error` reply before marking that transfer finished and starting the next queued file.

### Wake Lock
During active sending or receiving transfers, the web app requests `navigator.wakeLock.request("screen")` and releases it once idle. Unsupported or denied wake lock requests are ignored.
