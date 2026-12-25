# Synthetic portable verification inputs

`sample.pptx` contains one slide with “Portable PowerPoint verification”.
`sample.xlsx` contains one sheet with “Portable Excel verification” in A1 and 42 in A2.
Both were generated for this repository using the dedicated test environment's
python-pptx and openpyxl, with synthetic author metadata and no external links,
macros, personal content, or copied user documents.

The artifact verifier copies these fixtures and the Notability fixture generator
into its temporary external data directory. They are maintainer inputs, not part
of the installed application payload. The installed Python generates the `.note`
fixture there; no system Python or user LibreOffice is required for verification.

The document child probe fixes PATH to `/usr/bin:/bin:/usr/sbin:/sbin` and passes
explicit bundled Python, Office, and Notability executable paths. The separate
portable launcher lifecycle check starts from a clean environment, but
`portable.sh` intentionally adds its normal Homebrew/user executable directories;
that lifecycle check alone is not evidence of strict PATH isolation.
