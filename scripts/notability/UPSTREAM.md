FlatBuffers access and cubic decoding adapted from inkterop, MIT:
https://github.com/cable729/inkterop
commit f16eb8d2a425637aab629e6cc90c00a18f17009f
core/src/inkterop/formats/notability/ntb.py

Butler adds bounds checks and rejects unhandled events, assets, transforms,
page references and erased paths rather than silently losing content.
No native NTB writer is included. See INKTEROP-LICENSE.

The scribbles.ntb fixture in tests/fixtures/notability comes from the same
revision's core/tests/fixtures/notability/scribbles.ntb. Per upstream NOTICE,
self-made fixtures are CC0. It contains four generated demonstration strokes.
