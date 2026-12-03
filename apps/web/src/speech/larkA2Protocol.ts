export const LARK_A2_VENDOR_ID = 0x3547;
export const LARK_A2_PRODUCT_ID = 0x0411;
export const LARK_A2_REPORT_ID = 0x55;
export const LARK_A2_PACKET_SIZE = 63;

export const LARK_A2_COMMAND = Object.freeze({
  HEART_GET: 0x10,
  NOISE_LEVEL_SET: 0x06,
  NOISE_SWITCH_SET: 0x19,
});

export type LarkA2NoiseLevel = 0 | 1 | 2 | 3;

const REQUEST_HEADER_0 = 0xaa;
const REQUEST_HEADER_1 = 0xdd;
const RESPONSE_HEADER_0 = 0xbb;
const RESPONSE_HEADER_1 = 0xdd;
const DEVICE_REQUEST_RX = 0x40;
const PAYLOAD_OFFSET = 6;

export interface LarkA2Packet {
  readonly cmd: number;
  readonly deviceByte: number;
  readonly payload: Uint8Array;
}

export interface LarkA2HeartState {
  readonly tx1Online: boolean;
  readonly tx2Online: boolean;
  readonly tx1Battery: number;
  readonly tx2Battery: number;
  readonly tx1Charging: boolean;
  readonly tx2Charging: boolean;
  readonly tx1Muted: boolean;
  readonly tx2Muted: boolean;
  readonly noiseLevel: LarkA2NoiseLevel;
}

export interface LarkA2CommandStep {
  readonly cmd: number;
  readonly payload: Uint8Array;
}

export function clampLarkA2NoiseLevel(level: number): LarkA2NoiseLevel {
  const rounded = Math.round(Number.isFinite(level) ? level : 0);
  if (rounded <= 0) return 0;
  if (rounded === 1) return 1;
  if (rounded === 2) return 2;
  return 3;
}

export function buildLarkA2Packet(
  cmd: number,
  payload: Uint8Array = new Uint8Array(),
): Uint8Array<ArrayBuffer> {
  if (payload.length > LARK_A2_PACKET_SIZE - PAYLOAD_OFFSET) {
    throw new Error(`LARK A2 payload too long: ${payload.length}`);
  }
  const packet = new Uint8Array(new ArrayBuffer(LARK_A2_PACKET_SIZE));
  packet[0] = REQUEST_HEADER_0;
  packet[1] = REQUEST_HEADER_1;
  packet[2] = cmd & 0xff;
  packet[3] = DEVICE_REQUEST_RX;
  packet[4] = (payload.length >> 8) & 0xff;
  packet[5] = payload.length & 0xff;
  packet.set(payload, PAYLOAD_OFFSET);
  return packet;
}

export function parseLarkA2Packet(data: ArrayLike<number>): LarkA2Packet | null {
  const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
  if (
    bytes.length < PAYLOAD_OFFSET ||
    bytes[0] !== RESPONSE_HEADER_0 ||
    bytes[1] !== RESPONSE_HEADER_1
  ) {
    return null;
  }
  const length = ((bytes[4] ?? 0) << 8) | (bytes[5] ?? 0);
  const payloadEnd = Math.min(bytes.length, PAYLOAD_OFFSET + length);
  return {
    cmd: bytes[2] ?? 0,
    deviceByte: bytes[3] ?? 0,
    payload: bytes.slice(PAYLOAD_OFFSET, payloadEnd),
  };
}

export function parseLarkA2Heart(payload: Uint8Array): LarkA2HeartState {
  const byte = (index: number) => payload[index] ?? 0;
  const flags = byte(15);
  return {
    tx1Online: byte(0) === 1,
    tx2Online: byte(1) === 1,
    tx1Battery: Math.max(0, Math.min(100, byte(2))),
    tx2Battery: Math.max(0, Math.min(100, byte(3))),
    noiseLevel: clampLarkA2NoiseLevel(byte(6)),
    tx1Muted: (flags & 0x01) !== 0,
    tx2Muted: (flags & 0x02) !== 0,
    tx1Charging: (flags & 0x04) !== 0,
    tx2Charging: (flags & 0x08) !== 0,
  };
}

function buildLarkA2NoiseLevelPayload(level: LarkA2NoiseLevel): Uint8Array {
  return new Uint8Array([clampLarkA2NoiseLevel(level)]);
}

function buildLarkA2NoiseSwitchPayload(): Uint8Array {
  return new Uint8Array([0x02]);
}

/**
 * Mirrors Hollyland 6118's exact noise-cancellation transition sequence:
 * - Off -> On(level): send 0x19 switch toggle, then 0x06 level
 * - On -> Off: send 0x19 switch toggle
 * - On(a) -> On(b): send 0x06 level directly
 */
export function planLarkA2NoiseTransition(
  currentLevel: LarkA2NoiseLevel,
  targetLevel: LarkA2NoiseLevel,
): ReadonlyArray<LarkA2CommandStep> {
  const from = clampLarkA2NoiseLevel(currentLevel);
  const to = clampLarkA2NoiseLevel(targetLevel);
  if (from === to) {
    return [];
  }
  const wasOpen = from > 0;
  const willOpen = to > 0;
  if (!wasOpen && willOpen) {
    return [
      { cmd: LARK_A2_COMMAND.NOISE_SWITCH_SET, payload: buildLarkA2NoiseSwitchPayload() },
      { cmd: LARK_A2_COMMAND.NOISE_LEVEL_SET, payload: buildLarkA2NoiseLevelPayload(to) },
    ];
  }
  if (wasOpen && !willOpen) {
    return [{ cmd: LARK_A2_COMMAND.NOISE_SWITCH_SET, payload: buildLarkA2NoiseSwitchPayload() }];
  }
  return [{ cmd: LARK_A2_COMMAND.NOISE_LEVEL_SET, payload: buildLarkA2NoiseLevelPayload(to) }];
}

export function canControlLarkA2Noise(
  heart: Pick<LarkA2HeartState, "tx1Online" | "tx2Online" | "tx1Muted" | "tx2Muted">,
): "ok" | "no-tx" | "muted" {
  const hasOnlineTx = heart.tx1Online || heart.tx2Online;
  if (!hasOnlineTx) {
    return "no-tx";
  }
  const allOnlineMuted =
    (!heart.tx1Online || heart.tx1Muted) && (!heart.tx2Online || heart.tx2Muted);
  return allOnlineMuted ? "muted" : "ok";
}
