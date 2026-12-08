import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { isLauncherExecutable, makeLocalBinaryProbeCache } from "../localBinaryProbe.ts";

it.layer(Layer.mergeAll(NodeServices.layer))("local binary probe health", (it) => {
  it.effect("detects launcher scripts so health checks keep them unversioned", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-probe-launcher-" });
      const script = path.join(directory, "agy");
      yield* fs.writeFileString(script, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

      expect(
        yield* isLauncherExecutable({
          realExecutablePath: script,
          platform: "linux",
          fs,
          path,
        }),
      ).toBe(true);
      expect(
        yield* isLauncherExecutable({
          realExecutablePath: path.join(directory, "volta-shim"),
          platform: "linux",
          fs,
          path,
        }),
      ).toBe(true);
      expect(
        yield* isLauncherExecutable({
          realExecutablePath: path.join(directory, "missing-agy"),
          platform: "linux",
          fs,
          path,
        }),
      ).toBe(false);
    }),
  );

  it.effect("caches a successful probe until the caller invalidates it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-probe-cache-" });
      const probes = yield* Ref.make(0);
      const cache = makeLocalBinaryProbeCache({
        probePath: path.join(directory, "probe.json"),
        fs,
        path,
      });
      const probe = () =>
        cache.probe({
          executablePath: path.join(directory, "agy"),
          fingerprint: "one",
          persists: false,
          run: Ref.updateAndGet(probes, (count) => count + 1).pipe(
            Effect.map((count) => `1.5.${count}`),
          ),
        });

      expect(yield* probe()).toBe("1.5.1");
      expect(yield* probe()).toBe("1.5.1");
      expect(yield* Ref.get(probes)).toBe(1);

      // Launcher probes expire, so an in-place upgrade is observed without a restart.
      yield* TestClock.adjust("6 minutes");
      expect(yield* probe()).toBe("1.5.2");

      cache.clear();
      expect(yield* probe()).toBe("1.5.3");
      expect(yield* Ref.get(probes)).toBe(3);
    }),
  );

  it.effect("retries a transient probe miss only after the cooldown", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-probe-retry-" });
      const probes = yield* Ref.make(0);
      const cache = makeLocalBinaryProbeCache<string>({
        probePath: path.join(directory, "probe.json"),
        fs,
        path,
        shouldRetry: (value) => value === null,
      });
      const probe = () =>
        cache.probe({
          executablePath: path.join(directory, "agy"),
          fingerprint: "one",
          persists: true,
          run: Ref.updateAndGet(probes, (count) => count + 1).pipe(
            Effect.map((count) => (count === 1 ? null : "1.5.18")),
          ),
        });

      expect(yield* probe()).toBeNull();
      expect(yield* probe()).toBeNull();
      expect(yield* Ref.get(probes)).toBe(1);

      yield* TestClock.adjust("61 seconds");
      expect(yield* probe()).toBe("1.5.18");
      expect(yield* Ref.get(probes)).toBe(2);
    }),
  );
});
