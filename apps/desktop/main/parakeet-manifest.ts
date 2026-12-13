// Section 161: every artifact of the Parakeet engine, pinned to an exact URL
// and SHA-256. The installer refuses anything else.
//
// Runtime: sherpa-onnx-node 2.0.4 (Apache-2.0, k2-fsa, released Nov 2026) and
// its Windows x64 package (the native addon plus onnxruntime DLLs, ~9 MB).
// Hashes computed from `npm pack` of these exact versions.
//
// Model: NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0, 25 European languages
// including French, punctuation and casing), int8 ONNX export by the
// sherpa-onnx project, Hugging Face revision pinned below. Hashes computed
// from the identical files in the sherpa-onnx GitHub release
// sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2.
//
// To upgrade: pick new versions, recompute every hash, review the diff, and
// re-run the benchmark in ARCHITECTURE.md section 161.

export type PinnedFile = { readonly url: string; readonly sha256: string; readonly size: number }

export const SHERPA_ONNX_VERSION = "2.0.4"

/** npm tarballs, unpacked to <root>/runtime/node_modules/<name>/ (the "package/" prefix is removed). */
export const PARAKEET_RUNTIME: readonly (PinnedFile & { readonly name: string })[] = [
  {
    name: "sherpa-onnx-node",
    url: "https://registry.npmjs.org/sherpa-onnx-node/-/sherpa-onnx-node-2.0.4.tgz",
    sha256: "0e843137db4beaf61519041dbb3e319055e1c5e6f89f89f47fe69f8f3a806c8a",
    size: 15399,
  },
  {
    name: "sherpa-onnx-win-x64",
    url: "https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-2.0.4.tgz",
    sha256: "c06fd841b2b3c62b2c4f31b47a5262c4924d30872c2f4b6ba415f8cc40e44cee",
    size: 9321134,
  },
]

const MODEL_REPO = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/2bda32ec70b097a55adaa07d9a7173915b43cc78"

export const PARAKEET_MODEL: { readonly id: "parakeet-tdt-0.6b-v3-int8"; readonly files: readonly (PinnedFile & { readonly path: string })[] } = {
  id: "parakeet-tdt-0.6b-v3-int8",
  files: [
    { path: "tokens.txt", url: `${MODEL_REPO}/tokens.txt`, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", size: 93939 },
    { path: "joiner.int8.onnx", url: `${MODEL_REPO}/joiner.int8.onnx`, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98", size: 6355277 },
    { path: "decoder.int8.onnx", url: `${MODEL_REPO}/decoder.int8.onnx`, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5", size: 11845274 },
    { path: "encoder.int8.onnx", url: `${MODEL_REPO}/encoder.int8.onnx`, sha256: "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479", size: 652282294 },
  ],
}

/** Approximate total download, for the settings screen. */
export const PARAKEET_DOWNLOAD_MB = Math.round(
  (PARAKEET_RUNTIME.reduce((sum, f) => sum + f.size, 0) + PARAKEET_MODEL.files.reduce((sum, f) => sum + f.size, 0)) / 1_000_000,
)
