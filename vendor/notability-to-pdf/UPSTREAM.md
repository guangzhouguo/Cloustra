Source: https://github.com/lh/notability-to-pdf
Commit: 909da21d9d041860646312d3ee0ba696531b4318
License: MIT (LICENSE retained).

Vendored only models, parsers, renderers and binary utilities. Butler supplies a
non-interactive entry point (no iCloud access, no note metadata logging), validates
resources inside the extracted bundle, and bounds archive graphs and conversion
resources. The original .note is retained separately; edits affect the derived PDF.

UID description handling excludes strings and collections, so note text cannot
be mistaken for a Foundation UID reference. Python validates references first.
