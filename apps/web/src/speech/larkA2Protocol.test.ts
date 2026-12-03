import { describe, expect, it } from "vite-plus/test";

import {
  buildLarkA2Packet,
  canControlLarkA2Noise,
  LARK_A2_COMMAND,
  LARK_A2_PACKET_SIZE,
  parseLarkA2Heart,
  parseLarkA2Packet,
  planLarkA2NoiseTransition,
} from "./larkA2Protocol";

describe("larkA2Protocol", () => {
  it("builds 63-byte request packets with 0xAA 0xDD header and length", () => {
    const packet = buildLarkA2Packet(LARK_A2_COMMAND.NOISE_LEVEL_SET, new Uint8Array([2]));
    expect(packet.length).toBe(LARK_A2_PACKET_SIZE);
    expect(Array.from(packet.slice(0, 8))).toEqual([
      0xaa, 0xdd, 0x06, 0x40, 0x00, 0x01, 0x02, 0x00,
    ]);
  });

  it("parses valid 0xBB 0xDD response packets and ignores non-6118 reports", () => {
    const raw = new Uint8Array(63);
    raw[0] = 0xbb;
    raw[1] = 0xdd;
    raw[2] = LARK_A2_COMMAND.HEART_GET;
    raw[3] = 0x80;
    raw[4] = 0x00;
    raw[5] = 16;
    raw[6] = 1; // tx1Online
    raw[7] = 0; // tx2Online
    raw[8] = 84; // tx1Battery
    raw[9] = 0; // tx2Battery
    raw[12] = 2; // noiseLevel = medium
    raw[21] = 0x04; // tx1Charging

    const parsed = parseLarkA2Packet(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.cmd).toBe(LARK_A2_COMMAND.HEART_GET);

    const heart = parseLarkA2Heart(parsed!.payload);
    expect(heart).toEqual({
      tx1Online: true,
      tx2Online: false,
      tx1Battery: 84,
      tx2Battery: 0,
      tx1Charging: true,
      tx2Charging: false,
      tx1Muted: false,
      tx2Muted: false,
      noiseLevel: 2,
    });

    expect(parseLarkA2Packet(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
  });

  it("plans exact noise transition command sequences", () => {
    expect(planLarkA2NoiseTransition(0, 0)).toEqual([]);

    const offToMed = planLarkA2NoiseTransition(0, 2);
    expect(offToMed.map((step) => [step.cmd, [...step.payload]])).toEqual([
      [LARK_A2_COMMAND.NOISE_SWITCH_SET, [0x02]],
      [LARK_A2_COMMAND.NOISE_LEVEL_SET, [2]],
    ]);

    const medToHigh = planLarkA2NoiseTransition(2, 3);
    expect(medToHigh.map((step) => [step.cmd, [...step.payload]])).toEqual([
      [LARK_A2_COMMAND.NOISE_LEVEL_SET, [3]],
    ]);

    const highToOff = planLarkA2NoiseTransition(3, 0);
    expect(highToOff.map((step) => [step.cmd, [...step.payload]])).toEqual([
      [LARK_A2_COMMAND.NOISE_SWITCH_SET, [0x02]],
    ]);
  });

  it("guards noise control when TX is disconnected or all online TXs are muted", () => {
    expect(
      canControlLarkA2Noise({
        tx1Online: false,
        tx2Online: false,
        tx1Muted: false,
        tx2Muted: false,
      }),
    ).toBe("no-tx");
    expect(
      canControlLarkA2Noise({ tx1Online: true, tx2Online: false, tx1Muted: true, tx2Muted: false }),
    ).toBe("muted");
    expect(
      canControlLarkA2Noise({ tx1Online: true, tx2Online: true, tx1Muted: true, tx2Muted: false }),
    ).toBe("ok");
  });
});
