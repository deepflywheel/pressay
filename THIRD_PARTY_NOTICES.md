# Third-party notices

The [MIT License](LICENSE) applies to Pressay and the DeepFlywheel-authored
source included in this repository. This includes the DeepFlywheel package
snapshots and tarballs listed in [Shared package sources](packages/SOURCES.md).
The release manifests record the provenance and checksums of those archives.

| Component or asset           | Location and notice                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HeroUI Discord theme         | [Theme source](theme/discord.css) and [Apache 2.0 license](theme/LICENSE).                                                                                                                          |
| Unicode and ICU data         | [Unicode terms](packages/word-count/LICENSE-Unicode.txt) and [ICU licenses](packages/word-count/LICENSE-ICU.txt) in the word-count package.                                                         |
| Xiph.Org Opus and libopusenc | The desktop codec build fetches pinned source releases. See the [source manifest](apps/desktop/native/recording-codec/sources.json) and the COPYING files included in each upstream source archive. |

App icons in the onboarding examples and website identify the referenced
third-party products. The marks and icons belong to their respective owners
and are excluded from the Pressay MIT license. Their use does not imply
endorsement or affiliation.

The [mobile protocol fixtures](packages/contracts/fixtures/recorded-samples)
mirror the native serializers with illustrative text and fixture identifiers.
The JSON contains no audio recordings. The desktop feedback sounds are
[synthesized in this project](apps/desktop/src/renderer/audio/sounds/manifest.json).

Dependency versions and package sources are resolved through
[pnpm-lock.yaml](pnpm-lock.yaml). See the license and notice files shipped by
dependencies for their terms.
