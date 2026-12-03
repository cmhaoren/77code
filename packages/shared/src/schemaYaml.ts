import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import {
  YAMLParseError,
  parse as parseYamlString,
  parseDocument,
  stringify as stringifyYamlValue,
  type CreateNodeOptions,
  type Document,
  type DocumentOptions,
  type ParseOptions,
  type SchemaOptions,
  type ToJSOptions,
  type ToStringOptions,
} from "yaml";

export type YamlParseOptions = ParseOptions & DocumentOptions & SchemaOptions & ToJSOptions;
export type YamlStringifyOptions = DocumentOptions &
  SchemaOptions &
  ParseOptions &
  CreateNodeOptions &
  ToStringOptions;

// DSH profile layers use custom `!!js` tags; warnings for them are noise, not errors.
const YAML_READ_OPTIONS = { logLevel: "silent" } as const;

/** Reads a YAML document as plain data without logging unknown-tag warnings. */
export function parseYamlSilent<T = unknown>(content: string): T {
  return parseYamlString(content, YAML_READ_OPTIONS) as T;
}

/** Parses a YAML document with its comments and tags so callers can edit and re-serialize it. */
export function parseYamlDocument(content: string): Document.Parsed {
  return parseDocument(content, YAML_READ_OPTIONS);
}

/** Serializes a YAML value, or a parsed document with its comments intact. */
export function stringifyYaml(value: unknown, options?: YamlStringifyOptions): string {
  return stringifyYamlValue(value, options);
}

function formatYamlParseError(error: unknown): string {
  if (!(error instanceof YAMLParseError)) {
    return "Invalid YAML.";
  }

  const position = error.linePos?.[0];
  const location = position === undefined ? "" : `, line=${position.line}, column=${position.col}`;
  return `Invalid YAML (code=${error.code}${location}).`;
}

function parseYaml<E extends string>(options?: YamlParseOptions): SchemaGetter.Getter<unknown, E> {
  return SchemaGetter.transformEffect((input: E) =>
    Effect.try({
      try: () => parseYamlString(input, options) as unknown,
      catch: (error) => new SchemaIssue.InvalidValue({ message: formatYamlParseError(error) }),
    }),
  );
}

function stringifyYamlGetter(options?: YamlStringifyOptions): SchemaGetter.Getter<string, unknown> {
  return SchemaGetter.transformEffect((input: unknown) =>
    Effect.try({
      try: () => stringifyYamlValue(input, options),
      catch: () => new SchemaIssue.InvalidValue({ message: "Failed to stringify YAML." }),
    }),
  );
}

const fromYamlString = new SchemaTransformation.Transformation<unknown, string>(
  parseYaml(),
  stringifyYamlGetter(),
);

export const fromYaml = <S extends Schema.Top>(schema: S) =>
  Schema.String.pipe(Schema.decodeTo(schema, fromYamlString));
