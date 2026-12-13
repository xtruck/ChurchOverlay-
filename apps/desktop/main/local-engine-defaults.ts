/**
 * Section 165: the local engine ships inside the installer (Parakeet, under
 * resources/parakeet). These rules decide what a fresh install uses when the
 * operator never touched the offline-backup card. An explicit choice of the
 * operator always wins; only an unset field falls back to these defaults.
 */

export type LocalEngineId = "whisper.cpp" | "faster-whisper" | "parakeet"
export type LocalModelChoice = "base" | "small"

/**
 * Below this much physical memory the bundled engine (about 1 GB while it
 * runs) is not switched on by itself. A PC sold as "8 GB" reports 7.7-7.9 GB,
 * so it stays above; a 4 GB PC stays below and keeps the choice to the operator.
 */
export const BUNDLED_ENGINE_MIN_RAM_BYTES = 6 * 1024 ** 3

export type LocalEngineConfig = {
  readonly localAsrEnabled?: boolean
  readonly localAsrEngine?: LocalEngineId
  readonly localAsrModel?: LocalModelChoice
}

export type LocalEngineEnvironment = {
  /** The installer's own copy of Parakeet is complete and usable. */
  readonly bundledReady: boolean
  readonly totalMemBytes: number
}

export type ResolvedLocalEngine = {
  readonly enabled: boolean
  readonly engine: LocalEngineId
  readonly model: LocalModelChoice
  /** True when the engine is on only because of the bundled default. */
  readonly enabledByDefault: boolean
}

export function resolveLocalEngine(config: LocalEngineConfig, env: LocalEngineEnvironment): ResolvedLocalEngine {
  const roomForBundled = env.bundledReady && env.totalMemBytes >= BUNDLED_ENGINE_MIN_RAM_BYTES
  const enabled = config.localAsrEnabled ?? roomForBundled
  return {
    enabled,
    engine: config.localAsrEngine ?? (env.bundledReady ? "parakeet" : "whisper.cpp"),
    model: config.localAsrModel ?? "base",
    enabledByDefault: config.localAsrEnabled === undefined && enabled,
  }
}
