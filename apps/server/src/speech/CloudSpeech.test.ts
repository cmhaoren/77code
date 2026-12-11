import { it } from "@effect/vitest";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, SecretProviderId } from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";

it.effect.each(["openai", "xai"] as const)("sends only to %s using its own saved key", (provider) =>
  Effect.gen(function* () {
    const reference = {
      provider: SecretProviderId.make("work"),
      reference: "op://Work/Voice/key",
    };
    let resolved: string | undefined;
    let cached: string | undefined;
    const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "hello" }));
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(
            Layer.mock(SecretResolver.SecretResolver)({
              read,
              label: () => Effect.succeed("Work"),
              invalidate: () =>
                Effect.sync(() => {
                  cached = undefined;
                }),
            }),
          ),
        ),
      ),
    );
    // A full dictionary plus a hint still stays within xAI's 100-term limit.
    const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
    const transcribe = (pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer)) =>
      service
        .transcribe(provider, pcm, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: ["T3 Code", ...words].map((term) => ({ term, aliases: [] })),
          speechHints: ["Server"],
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey(provider === "openai" ? "xai" : "openai", Redacted.make("other"));
    expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
    yield* service.setKey(provider, Redacted.make("chosen"));
    expect(yield* service.configured).toEqual({
      openai: true,
      xai: true,
      openrouter: false,
      google: false,
      mimo: false,
      qianwen: false,
    });
    yield* Effect.flip(transcribe(new Uint8Array(3)));
    expect(upstream).not.toHaveBeenCalled();
    expect(yield* transcribe()).toBe("hello");
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(
      {
        openai: "https://api.openai.com/v1/audio/transcriptions",
        xai: "https://api.x.ai/v1/stt",
      }[provider],
    );
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer chosen");
    const form = init?.body as FormData;
    expect(form.get("model")).toBe(
      provider === "openai" ? "gpt-transcribe" : "grok-voice-transcribe-2.0",
    );
    expect(form.getAll(provider === "openai" ? "keywords[]" : "keyterm")).toEqual([
      "Server",
      "T3 Code",
      ...words.slice(0, 98),
    ]);
    expect(form.get(provider === "openai" ? "languages[]" : "language")).toBe("en");
    expect([...form.keys()].at(-1)).toBe("file");
    const wav = new DataView(yield* Effect.promise(() => (form.get("file") as Blob).arrayBuffer()));
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.byteLength).toBe(44 + (4_000 + 2 + 1_600) * 2);
    expect(wav.getInt16(44, true)).toBe(0);
    expect(wav.getInt16(44 + 4_000 * 2 + 2, true)).toBe(16384);
    expect(wav.getInt16(wav.byteLength - 2, true)).toBe(0);
    upstream.mockResolvedValueOnce(new Response("sensitive upstream diagnostic", { status: 401 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({ provider, reason: "rejected-key" });
    yield* service.setKey(provider, null);
    expect((yield* service.configured)[provider]).toBe(false);
    yield* Effect.flip(transcribe());
    expect(upstream).toHaveBeenCalledTimes(2);
    yield* service.setKey(provider, reference);
    expect((yield* service.configured)[provider]).toBe(true);
    expect(read).not.toHaveBeenCalled();
    resolved = "resolved-fixture";
    expect(yield* transcribe()).toBe("hello");
    expect(read).toHaveBeenCalledWith([reference]);
    expect(new Headers(upstream.mock.calls[2]?.[1]?.headers).get("authorization")).toBe(
      "Bearer resolved-fixture",
    );
    resolved = undefined;
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider,
      reason: "unreadable-key",
    });
    expect(upstream).toHaveBeenCalledTimes(3);
  }),
);

it.effect("uploads to OpenRouter only for a listed exact model, as zero-retention JSON WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "acme/transcribe-1" }, { id: "acme/transcribe-2" }] })
        : Response.json({ text: "hello" }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const uploads = () =>
      upstream.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"));
    const transcribe = (model: string | undefined) =>
      service
        .transcribe(
          "openrouter",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    expect(yield* Effect.flip(transcribe(undefined))).toMatchObject({ provider: "openrouter" });
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(yield* Effect.flip(transcribe("acme/transcribe-2"))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
      provider: "openrouter",
    });
    expect(uploads()).toEqual([]);
    expect(yield* transcribe("acme/transcribe-2")).toBe("hello");
    const [[url, init]] = uploads() as [[URL, RequestInit]];
    expect(new URL(String(upstream.mock.calls[0]![0])).searchParams.get("zdr")).toBe("true");
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer router-key");
    expect(headers.get("content-type")).toContain("application/json");
    const body = JSON.parse(yield* Effect.promise(() => new Response(init.body).text())) as {
      model: string;
      models?: unknown;
      provider: { zdr: boolean };
      input_audio: { format: string; data: string };
    };
    expect(body).toMatchObject({
      model: "acme/transcribe-2",
      provider: { zdr: true },
      input_audio: { format: "wav" },
    });
    expect(body.models).toBeUndefined();
    const wav = Buffer.from(body.input_audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readInt16LE(44 + 4_000 * 2 + 2)).toBe(16384);
  }),
);

it.effect("removing a key while a catalog read is pending prevents the upload", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const catalogStarted = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<Response>();
    const uploads: string[] = [];
    const upstream: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith("/models")) {
        catalogStarted.resolve();
        return catalog.promise;
      }
      uploads.push(String(input));
      return Response.json({ text: "unexpected" });
    };
    yield* service.setKey("openrouter", Redacted.make("old-key"));
    const job = yield* service
      .transcribe(
        "openrouter",
        new Uint8Array(4),
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        "acme/voice",
      )
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.forkChild);
    yield* Effect.promise(() => catalogStarted.promise);
    yield* service.setKey("openrouter", null);
    catalog.resolve(Response.json({ data: [{ id: "acme/voice" }] }));
    const exit = yield* Fiber.await(job);
    expect(uploads).toEqual([]);
    expect(exit._tag).toBe("Failure");
  }),
);

it.effect(
  "sends Google AI Studio audio to Interactions API with x-goog-api-key, mode, BCP-47 language, and custom vocabulary",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () =>
        Response.json({
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: "你好，这是 七七 语音转写测试。" }],
            },
          ],
        }),
      );
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);
      const run = (overrides?: Partial<typeof DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS>) =>
        service
          .transcribe("google", pcm, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            ...overrides,
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "missing-key",
      });

      yield* service.setKey("google", Redacted.make("google-fixture-key"));
      expect((yield* service.configured).google).toBe(true);

      const text = yield* run({
        speechLanguage: "zh",
        speechCustomWords: [{ term: "77 Code", aliases: ["七七"] }],
        speechHints: ["Gemini Transcribe 1"],
        speechRemoveFillerWords: true,
      });
      expect(text).toBe("你好，这是 77 Code 语音转写测试。");

      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/interactions");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("x-goog-api-key")).toBe("google-fixture-key");
      expect(headers.get("authorization")).toBeNull();
      expect(headers.get("content-type")).toContain("application/json");

      const body = JSON.parse(yield* Effect.promise(() => new Response(init?.body).text())) as {
        model: string;
        store: boolean;
        input: Array<{ type: string; data: string; mime_type: string }>;
        generation_config: {
          transcription_config: {
            mode: string;
            language_codes?: string[];
            custom_vocabulary?: string[];
          };
        };
      };
      expect(body).toMatchObject({
        model: "gemini-transcribe-1",
        store: false,
        input: [{ type: "audio", mime_type: "audio/wav" }],
        generation_config: {
          transcription_config: {
            mode: "smart",
            language_codes: ["cmn-Hans-CN"],
            custom_vocabulary: ["Gemini Transcribe 1", "77 Code"],
          },
        },
      });
      const wav = Buffer.from(body.input[0]!.data, "base64");
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readInt16LE(44 + 4_000 * 2 + 2)).toBe(16384);

      // Verbatim mode when filler removal is disabled or a correction cue is configured; auto omits language_codes.
      yield* run({ speechLanguage: "auto", speechRemoveFillerWords: false });
      const verbatimBody = JSON.parse(
        yield* Effect.promise(() => new Response(upstream.mock.calls[1]![1]?.body).text()),
      ) as typeof body;
      expect(verbatimBody.generation_config.transcription_config).toEqual({ mode: "verbatim" });

      yield* run({
        speechLanguage: "en",
        speechRemoveFillerWords: true,
        speechCorrectionWord: "sorry",
      });
      const correctionBody = JSON.parse(
        yield* Effect.promise(() => new Response(upstream.mock.calls[2]![1]?.body).text()),
      ) as typeof body;
      expect(correctionBody.generation_config.transcription_config).toEqual({
        mode: "verbatim",
        language_codes: ["en-US"],
      });

      // Error mappings: 400 API_KEY_INVALID, 401, 403 -> rejected-key; 429 -> rate-limit.
      upstream.mockResolvedValueOnce(
        Response.json(
          [
            {
              error: {
                code: 400,
                message: "API key not valid.",
                details: [{ reason: "API_KEY_INVALID" }],
              },
            },
          ],
          { status: 400 },
        ),
      );
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "rejected-key",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "rejected-key",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 403 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "rejected-key",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "rate-limit",
      });

      upstream.mockResolvedValueOnce(Response.json({ unexpected: true }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "google",
        reason: "unavailable",
      });
    }),
);

it.effect(
  "sends Xiaomi MiMo audio to chat completions and auto-routes standard vs Token Plan keys",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () =>
        Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                content: "你好，这是 小米 语音转写测试。",
              },
            },
          ],
        }),
      );
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);
      const run = (overrides?: Partial<typeof DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS>) =>
        service
          .transcribe("mimo", pcm, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            ...overrides,
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "mimo",
        reason: "missing-key",
      });

      // Standard pay-as-you-go key (`sk-`) routes to api.xiaomimimo.com.
      yield* service.setKey("mimo", Redacted.make("sk-mimo-standard-fixture"));
      expect((yield* service.configured).mimo).toBe(true);

      const text = yield* run({
        speechLanguage: "zh",
        speechCustomWords: [{ term: "Xiaomi MiMo", aliases: ["小米"] }],
        speechRemoveFillerWords: true,
      });
      expect(text).toBe("你好，这是 Xiaomi MiMo 语音转写测试。");

      const [standardUrl, standardInit] = upstream.mock.calls[0]!;
      expect(String(standardUrl)).toBe("https://api.xiaomimimo.com/v1/chat/completions");
      expect(standardInit?.redirect).toBe("error");
      const standardHeaders = new Headers(standardInit?.headers);
      expect(standardHeaders.get("authorization")).toBe("Bearer sk-mimo-standard-fixture");
      expect(standardHeaders.get("content-type")).toContain("application/json");

      const body = JSON.parse(
        yield* Effect.promise(() => new Response(standardInit?.body).text()),
      ) as {
        model: string;
        asr_options: { language: string };
        messages: Array<{
          role: string;
          content: Array<{
            type: string;
            input_audio: { data: string; format: string };
          }>;
        }>;
      };
      expect(body).toMatchObject({
        model: "mimo-v2.5-asr",
        asr_options: { language: "zh" },
        messages: [
          {
            role: "user",
            content: [{ type: "input_audio", input_audio: { format: "wav" } }],
          },
        ],
      });
      const dataUrl = body.messages[0]!.content[0]!.input_audio.data;
      expect(dataUrl.startsWith("data:audio/wav;base64,")).toBe(true);
      const wav = Buffer.from(dataUrl.slice("data:audio/wav;base64,".length), "base64");
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readInt16LE(44 + 4_000 * 2 + 2)).toBe(16384);

      // Personal Token Plan key (`tp-`) routes to token-plan-cn.xiaomimimo.com; unsupported language falls back to auto.
      yield* service.setKey("mimo", Redacted.make("tp-mimo-personal-fixture"));
      yield* run({ speechLanguage: "ja" });
      const [tpUrl, tpInit] = upstream.mock.calls[1]!;
      expect(String(tpUrl)).toBe("https://token-plan-cn.xiaomimimo.com/v1/chat/completions");
      expect(new Headers(tpInit?.headers).get("authorization")).toBe(
        "Bearer tp-mimo-personal-fixture",
      );
      const tpBody = JSON.parse(
        yield* Effect.promise(() => new Response(tpInit?.body).text()),
      ) as typeof body;
      expect(tpBody.asr_options).toEqual({ language: "auto" });

      // Team Token Plan key (`ttp-`) also routes to token-plan-cn.xiaomimimo.com; English passes `en`.
      yield* service.setKey("mimo", Redacted.make("ttp-mimo-team-fixture"));
      upstream.mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: [{ type: "text", text: "Hello from team plan" }],
              },
            },
          ],
        }),
      );
      expect(yield* run({ speechLanguage: "en" })).toBe("Hello from team plan");
      const [ttpUrl, ttpInit] = upstream.mock.calls[2]!;
      expect(String(ttpUrl)).toBe("https://token-plan-cn.xiaomimimo.com/v1/chat/completions");
      const ttpBody = JSON.parse(
        yield* Effect.promise(() => new Response(ttpInit?.body).text()),
      ) as typeof body;
      expect(ttpBody.asr_options).toEqual({ language: "en" });

      // Error mappings: 401/403 -> rejected-key, 404 -> model-unavailable, 429 -> rate-limit, invalid body -> unavailable.
      upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
      expect(yield* Effect.flip(run())).toMatchObject({ provider: "mimo", reason: "rejected-key" });

      upstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "mimo",
        reason: "model-unavailable",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(yield* Effect.flip(run())).toMatchObject({ provider: "mimo", reason: "rate-limit" });

      upstream.mockResolvedValueOnce(Response.json({ choices: [] }));
      expect(yield* Effect.flip(run())).toMatchObject({ provider: "mimo", reason: "unavailable" });
    }),
);

it.effect(
  "sends Qianwen audio to multimodal generation API and auto-routes Token Plan vs standard keys",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () =>
        Response.json({
          text: "你好，这是 千问 语音识别测试。",
          output: {
            text: "你好，这是 千问 语音识别测试。",
            sentence: { text: "你好，这是 千问 语音识别测试。" },
          },
        }),
      );
      const service = yield* CloudSpeech.CloudSpeech.pipe(
        Effect.provide(
          CloudSpeech.layer.pipe(
            Layer.provide(FetchHttpClient.layer),
            Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
            Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
          ),
        ),
      );
      const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);
      const run = (overrides?: Partial<typeof DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS>) =>
        service
          .transcribe("qianwen", pcm, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            ...overrides,
          })
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "qianwen",
        reason: "missing-key",
      });

      // Token Plan key (`sk-sp-`) routes to token-plan.maas.qianwenaiapi.com.
      yield* service.setKey("qianwen", Redacted.make("sk-sp-qianwen-token-plan"));
      expect((yield* service.configured).qianwen).toBe(true);

      const text = yield* run({
        speechLanguage: "zh",
        speechCustomWords: [{ term: "Qianwen", aliases: ["千问"] }],
        speechHints: ["Token Plan", "77 Code"],
        speechRemoveFillerWords: true,
      });
      expect(text).toBe("你好，这是 Qianwen 语音识别测试。");

      const [tpUrl, tpInit] = upstream.mock.calls[0]!;
      expect(String(tpUrl)).toBe(
        "https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
      );
      expect(tpInit?.redirect).toBe("error");
      expect(new Headers(tpInit?.headers).get("authorization")).toBe(
        "Bearer sk-sp-qianwen-token-plan",
      );
      const tpBody = JSON.parse(yield* Effect.promise(() => new Response(tpInit?.body).text())) as {
        model: string;
        input: {
          messages: Array<{
            role: string;
            content: Array<{ type: string; input_audio: { data: string } }>;
          }>;
        };
        parameters: {
          format: string;
          sample_rate: number;
          language_hints?: string[];
          vocabulary?: Record<string, number>;
        };
      };
      expect(tpBody).toMatchObject({
        model: "qwen-audio-3.0-asr-flash",
        parameters: {
          format: "wav",
          sample_rate: 16_000,
          language_hints: ["zh"],
          vocabulary: {
            "Token Plan": 5,
            "77 Code": 5,
            Qianwen: 5,
          },
        },
      });
      const dataUrl = tpBody.input.messages[0]!.content[0]!.input_audio.data;
      expect(dataUrl.startsWith("data:audio/wav;base64,")).toBe(true);
      const wav = Buffer.from(dataUrl.slice("data:audio/wav;base64,".length), "base64");
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readInt16LE(44 + 4_000 * 2 + 2)).toBe(16384);

      // Standard key (`sk-`) routes to maas.qianwenaiapi.com; `auto` omits language_hints.
      yield* service.setKey("qianwen", Redacted.make("sk-qianwen-standard"));
      upstream.mockResolvedValueOnce(
        Response.json({
          output: {
            choices: [{ message: { content: [{ text: "Hello from standard" }] } }],
          },
        }),
      );
      expect(yield* run({ speechLanguage: "auto" })).toBe("Hello from standard");
      const [stdUrl, stdInit] = upstream.mock.calls[1]!;
      expect(String(stdUrl)).toBe(
        "https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
      );
      const stdBody = JSON.parse(
        yield* Effect.promise(() => new Response(stdInit?.body).text()),
      ) as typeof tpBody;
      expect(stdBody.parameters).toEqual({ format: "wav", sample_rate: 16_000 });

      // Error mappings: 401 -> rejected-key, 404 -> model-unavailable, 429 -> rate-limit, empty -> unavailable.
      upstream.mockResolvedValueOnce(new Response(null, { status: 401 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "qianwen",
        reason: "rejected-key",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 404 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "qianwen",
        reason: "model-unavailable",
      });

      upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "qianwen",
        reason: "rate-limit",
      });

      upstream.mockResolvedValueOnce(Response.json({ unexpected: true }));
      expect(yield* Effect.flip(run())).toMatchObject({
        provider: "qianwen",
        reason: "unavailable",
      });
    }),
);
