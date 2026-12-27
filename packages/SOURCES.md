# Shared package sources

The Pressay workspace consumes the immutable versions recorded in its lockfile.
Release directories contain the original manifests and available source
snapshots. The [mail](mail/code/) and [speech](speech/code/) directories contain
active development sources. The other adjacent `code/` directories contain the
shared package source from the Pressay extraction baseline with updated tooling
dependencies.

| Package                     | Version | Original source commit                     | Usage                           |
| --------------------------- | ------- | ------------------------------------------ | ------------------------------- |
| `@deepflywheel/billing`     | `0.4.0` | `61d401da49bc9a52e5712a3a1b626e2a309c8549` | Pinned by the Pressay workspace |
| `@deepflywheel/dev-account` | `0.2.0` | `26d75bd904ed69884f5dba81fae7f5fb0765ad26` | Pinned by the Pressay workspace |
| `@deepflywheel/devlog`      | `0.2.0` | `933702b6d3519ea6cdadfffd1d06c17008a8847d` | Pinned by the Pressay workspace |
| `@deepflywheel/diagnostics` | `0.2.0` | `88334c77f3fc2e6682570ff9441f87bef949dd6d` | Bundled and pinned by devlog    |
| `@deepflywheel/llm`         | `0.6.0` | `8c60337f793a7bd54c746ba5462ef94ffbfc2d99` | Pinned by the Pressay workspace |
| `@deepflywheel/mail`        | `0.4.0` | `f3192f04e20b9446972be1e20f40f9259df873b0` | Pinned by the Pressay workspace |
| `@deepflywheel/oauth`       | `0.3.0` | `e6f78cf89e322ccf9ef6cd537ff0929b6f5e59de` | Pinned by the Pressay workspace |
| `@deepflywheel/ports`       | `0.1.0` | `bfc870d97ff4222f5489a08e7b59d1b06c776058` | Pinned by the Pressay workspace |
| `@deepflywheel/speech`      | `0.6.0` | `121e295fa0c5d265429fdb6eabbc1ffe511a0e47` | Previous release archive        |
| `@deepflywheel/speech`      | `0.7.0` | `6fcfcc1b3006570ba9f52a197765dd9936b462d1` | Previous release archive        |
| `@deepflywheel/speech`      | `0.8.0` | `8bec909c0dd829d77e72efd087f0ddd6495ab75f` | Pinned by the Pressay workspace |

The original dev-account source commit is absent from the available history.
The included source at `e1935797711256a8cef0f3da62d9f71b0aff40ea` matches the
source SHA-256 in its release manifest.
