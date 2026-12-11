import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SettingsSecretValue,
  isSecretReference,
  type SecretReference,
  type ServerSettingsError,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  EnvironmentSpeechTranscriptionResult,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
  google: {
    url: "https://generativelanguage.googleapis.com/v1beta/interactions",
    model: "gemini-transcribe-1",
  },
  mimo: {
    url: "https://api.xiaomimimo.com/v1/chat/completions",
    tokenPlanUrl: "https://token-plan-cn.xiaomimimo.com/v1/chat/completions",
    model: "mimo-v2.5-asr",
  },
  qianwen: {
    url: "https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
    tokenPlanUrl:
      "https://token-plan.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
    model: "qwen-audio-3.0-asr-flash",
  },
};
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});
const GoogleTextPart = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
});
const GoogleInteractionResponse = Schema.Struct({
  output_text: Schema.optionalKey(Schema.String),
  outputs: Schema.optionalKey(Schema.Array(GoogleTextPart)),
  steps: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        type: Schema.optionalKey(Schema.String),
        content: Schema.optionalKey(Schema.Array(GoogleTextPart)),
      }),
    ),
  ),
});
const MimoMessageContentPart = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  text: Schema.optionalKey(Schema.String),
});
const MimoChatCompletionResponse = Schema.Struct({
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        message: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(
              Schema.NullOr(Schema.Union([Schema.String, Schema.Array(MimoMessageContentPart)])),
            ),
          }),
        ),
      }),
    ),
  ),
});
const QianwenTextContainer = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
});
const QianwenAsrResponse = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  sentence: Schema.optionalKey(QianwenTextContainer),
  output: Schema.optionalKey(
    Schema.Struct({
      text: Schema.optionalKey(Schema.String),
      sentence: Schema.optionalKey(QianwenTextContainer),
      choices: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            message: Schema.optionalKey(
              Schema.Struct({
                content: Schema.optionalKey(Schema.Array(QianwenTextContainer)),
              }),
            ),
          }),
        ),
      ),
    }),
  ),
});
// Maps short ISO codes from `cloudSpeechLanguages` to Gemini Transcribe 1 BCP-47 tags.
const GOOGLE_LANGUAGE_CODES: Readonly<Record<string, string>> = {
  ar: "ar-EG",
  bg: "bg-BG",
  ca: "ca-ES",
  cs: "cs-CZ",
  da: "da-DK",
  de: "de-DE",
  el: "el-GR",
  en: "en-US",
  es: "es-419",
  fa: "fa-IR",
  fi: "fi-FI",
  fr: "fr-FR",
  hi: "hi-IN",
  hr: "hr-HR",
  hu: "hu-HU",
  id: "id-ID",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  mk: "mk-MK",
  ms: "ms-MY",
  nl: "nl-NL",
  pl: "pl-PL",
  pt: "pt-BR",
  ro: "ro-RO",
  ru: "ru-RU",
  sk: "sk-SK",
  sv: "sv-SE",
  th: "th-TH",
  tr: "tr-TR",
  uk: "uk-UA",
  vi: "vi-VN",
  zh: "cmn-Hans-CN",
};

function googleLanguageCode(language: string): string | undefined {
  if (language === "auto") return undefined;
  return GOOGLE_LANGUAGE_CODES[language] ?? (language.includes("-") ? language : undefined);
}

function extractGoogleTranscript(
  response: typeof GoogleInteractionResponse.Type,
): string | undefined {
  if (typeof response.output_text === "string") return response.output_text;
  if (response.steps !== undefined) {
    return response.steps
      .filter((step) => step.type === undefined || step.type === "model_output")
      .flatMap((step) => step.content ?? [])
      .filter(
        (part) =>
          (part.type === undefined || part.type === "text") && typeof part.text === "string",
      )
      .map((part) => part.text!)
      .join("");
  }
  if (response.outputs !== undefined) {
    return response.outputs
      .filter(
        (part) =>
          (part.type === undefined || part.type === "text") && typeof part.text === "string",
      )
      .map((part) => part.text!)
      .join("");
  }
  return undefined;
}

function mimoEndpointUrl(apiKey: string): string {
  // Token Plan keys use `tp-` (personal) or `ttp-` (team); standard pay-as-you-go keys use `sk-`.
  return /^(?:tp|ttp)-/i.test(apiKey) ? endpoints.mimo.tokenPlanUrl : endpoints.mimo.url;
}

function mimoLanguage(language: string): "auto" | "zh" | "en" {
  if (language === "zh" || language.startsWith("zh-")) return "zh";
  if (language === "en" || language.startsWith("en-")) return "en";
  return "auto";
}

function extractMimoTranscript(
  response: typeof MimoChatCompletionResponse.Type,
): string | undefined {
  const content = response.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter(
        (part) =>
          (part.type === undefined || part.type === "text") && typeof part.text === "string",
      )
      .map((part) => part.text!)
      .join("");
  }
  return undefined;
}

function qianwenEndpointUrl(apiKey: string): string {
  // Qianwen Token Plan keys use `sk-sp-`; standard pay-as-you-go keys use `maas.qianwenaiapi.com`.
  return /^sk-sp-/i.test(apiKey) ? endpoints.qianwen.tokenPlanUrl : endpoints.qianwen.url;
}

function extractQianwenTranscript(response: typeof QianwenAsrResponse.Type): string | undefined {
  if (typeof response.output?.text === "string") return response.output.text;
  if (typeof response.text === "string") return response.text;
  if (typeof response.output?.sentence?.text === "string") return response.output.sentence.text;
  if (typeof response.sentence?.text === "string") return response.sentence.text;
  const choiceParts = response.output?.choices?.[0]?.message?.content;
  if (Array.isArray(choiceParts)) {
    const joined = choiceParts
      .filter((part) => typeof part.text === "string")
      .map((part) => part.text!)
      .join("");
    if (joined.length > 0) return joined;
  }
  return undefined;
}

// Pad cloud WAV uploads with brief silence so server-side VAD and audio-LLM framing do not clip onset/tail syllables.
const CLOUD_WAV_LEADING_SILENCE_SAMPLES = 4_000;
const CLOUD_WAV_TRAILING_SILENCE_SAMPLES = 1_600;

function wave(samples: Float32Array) {
  const totalSamples =
    CLOUD_WAV_LEADING_SILENCE_SAMPLES + samples.length + CLOUD_WAV_TRAILING_SILENCE_SAMPLES;
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) =>
    new Uint8Array(buffer, at, 4).set(new TextEncoder().encode(value));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  const dataOffset = 44 + CLOUD_WAV_LEADING_SILENCE_SAMPLES * 2;
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    view.setInt16(dataOffset + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

function audioBody(
  provider: "openai" | "xai",
  audio: ArrayBuffer,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
  for (const term of speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  )) {
    if (provider === "openai" && /[<>\r\n]/.test(term)) continue;
    form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
  }
  if (provider === "xai") {
    if (language !== "auto") form.set("format", "true");
    form.set(
      "filler_words",
      String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
    );
    if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
  }
  // xAI ignores options that follow the file part.
  form.set("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: { data: Buffer.from(audio).toString("base64"), format: "wav" },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

function googleBody(audio: ArrayBuffer, language: string, options: SpeechTranscriptionOptions) {
  const languageCode = googleLanguageCode(language);
  const vocabulary = speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  );
  const mode =
    options.speechRemoveFillerWords && !options.speechCorrectionWord ? "smart" : "verbatim";
  return HttpClientRequest.bodyJsonUnsafe({
    model: endpoints.google.model,
    store: false,
    input: [{ type: "audio", data: Buffer.from(audio).toString("base64"), mime_type: "audio/wav" }],
    generation_config: {
      transcription_config: {
        mode,
        ...(languageCode ? { language_codes: [languageCode] } : {}),
        ...(vocabulary.length > 0 ? { custom_vocabulary: vocabulary } : {}),
      },
    },
  });
}

function mimoBody(audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model: endpoints.mimo.model,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "input_audio",
            input_audio: {
              data: `data:audio/wav;base64,${Buffer.from(audio).toString("base64")}`,
              format: "wav",
            },
          },
        ],
      },
    ],
    asr_options: {
      language: mimoLanguage(language),
    },
  });
}

const QIANWEN_HOTWORD_WEIGHT = 5;

function qianwenVocabulary(
  options: SpeechTranscriptionOptions,
): Record<string, number> | undefined {
  const terms = speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  );
  const vocabulary: Record<string, number> = {};
  for (const raw of terms) {
    const term = raw.trim();
    if (term.length > 0 && !(term in vocabulary)) {
      vocabulary[term] = QIANWEN_HOTWORD_WEIGHT;
    }
  }
  return Object.keys(vocabulary).length > 0 ? vocabulary : undefined;
}

function qianwenBody(audio: ArrayBuffer, language: string, options: SpeechTranscriptionOptions) {
  const vocabulary = qianwenVocabulary(options);
  return HttpClientRequest.bodyJsonUnsafe({
    model: endpoints.qianwen.model,
    input: {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "input_audio",
              input_audio: {
                data: `data:audio/wav;base64,${Buffer.from(audio).toString("base64")}`,
              },
            },
          ],
        },
      ],
    },
    parameters: {
      format: "wav",
      sample_rate: 16_000,
      ...(language !== "auto" ? { language_hints: [language] } : {}),
      ...(vocabulary ? { vocabulary } : {}),
    },
  });
}

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly configured: Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = credentials.pipe(
      Effect.map(({ openai, xai, openrouter, google, mimo, qianwen }) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
        google: Boolean(google),
        mimo: Boolean(mimo),
        qianwen: Boolean(qianwen),
      })),
    );
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });
    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source = (yield* credentials)[provider];
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        // A vault that locked since the last recording must not authorize a new upload.
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const unreadable = () => new CloudSpeechError({ provider, reason: "unreadable-key" });
        const key = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unreadable),
        );
        if (!isApiKey(key)) return yield* unreadable();
        const audio = wave(samples);
        const url =
          provider === "mimo"
            ? mimoEndpointUrl(key)
            : provider === "qianwen"
              ? qianwenEndpointUrl(key)
              : endpoints[provider].url;
        const request = HttpClientRequest.post(url).pipe(
          provider === "google"
            ? HttpClientRequest.setHeader("x-goog-api-key", key)
            : HttpClientRequest.bearerToken(Redacted.make(key)),
          provider === "openrouter"
            ? openRouterBody(model!, audio, language)
            : provider === "google"
              ? googleBody(audio, language, options)
              : provider === "mimo"
                ? mimoBody(audio, language)
                : provider === "qianwen"
                  ? qianwenBody(audio, language, options)
                  : audioBody(provider, audio, language, options),
        );
        const unavailable = () => new CloudSpeechError({ provider, reason: "unavailable" });
        // A catalog fetch or vault lookup may have outlived the credential it started with.
        const current = (yield* credentials)[provider];
        if (!current || !sameCredential(source, current))
          return yield* new CloudSpeechError({
            provider,
            reason: current ? "key-changed" : "missing-key",
          });
        const response = yield* execute(request).pipe(Effect.mapError(unavailable));
        if (response.status < 200 || response.status >= 300) {
          const googleRejectedKey =
            provider === "google" && response.status === 400
              ? /API_KEY_INVALID|API key not valid/i.test(
                  yield* response.text.pipe(Effect.orElseSucceed(() => "")),
                )
              : false;
          return yield* new CloudSpeechError({
            provider,
            reason:
              response.status === 429
                ? "rate-limit"
                : googleRejectedKey || [401, 402, 403].includes(response.status)
                  ? "rejected-key"
                  : response.status === 404 &&
                      (provider === "openrouter" || provider === "mimo" || provider === "qianwen")
                    ? "model-unavailable"
                    : "unavailable",
          });
        }
        const text =
          provider === "google"
            ? yield* HttpClientResponse.schemaBodyJson(GoogleInteractionResponse)(response).pipe(
                Effect.mapError(unavailable),
                Effect.flatMap((parsed) => {
                  const extracted = extractGoogleTranscript(parsed);
                  return extracted === undefined
                    ? Effect.fail(unavailable())
                    : Effect.succeed(extracted);
                }),
              )
            : provider === "mimo"
              ? yield* HttpClientResponse.schemaBodyJson(MimoChatCompletionResponse)(response).pipe(
                  Effect.mapError(unavailable),
                  Effect.flatMap((parsed) => {
                    const extracted = extractMimoTranscript(parsed);
                    return extracted === undefined
                      ? Effect.fail(unavailable())
                      : Effect.succeed(extracted);
                  }),
                )
              : provider === "qianwen"
                ? yield* HttpClientResponse.schemaBodyJson(QianwenAsrResponse)(response).pipe(
                    Effect.mapError(unavailable),
                    Effect.flatMap((parsed) => {
                      const extracted = extractQianwenTranscript(parsed);
                      return extracted === undefined
                        ? Effect.fail(unavailable())
                        : Effect.succeed(extracted);
                    }),
                  )
                : (yield* HttpClientResponse.schemaBodyJson(EnvironmentSpeechTranscriptionResult)(
                    response,
                  ).pipe(Effect.mapError(unavailable))).text;
        const corrected = applySpeechAliases(text, options.speechCustomWords);
        return (
          options.speechRemoveFillerWords
            ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
            : corrected
        ).trim();
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );
    return CloudSpeech.of({ configured, models, setKey, transcribe });
  }),
);
