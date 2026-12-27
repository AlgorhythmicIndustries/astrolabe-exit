# Rebuild reports

Each release is checked by people who rebuild it from source on their own
machines. A report here says: "I built this tag myself and got exactly the
same files as the release."

Astrolabe's own website shows these reports in **Check my copy**, next to
the GitHub build. The more people, on different machines, who rebuild a
release and get the same fingerprints, the less anyone has to trust
Astrolabe or GitHub.

## Add a report

You need git, Docker and about 3 GB of disk.

```bash
git clone https://github.com/AlgorhythmicIndustries/astrolabe-exit
cd astrolabe-exit
scripts/release/rebuild-report.sh v0.1.0 ../rebuild "Your name or organisation"
```

The script rebuilds the tag inside the pinned build environment, downloads
the release's `SHA256SUMS`, compares the two and writes
`../rebuild/rebuild-report.json`. It exits non-zero if any file differs.
While a release is still a draft its files are not public; pass the
release's `SHA256SUMS` as a fourth argument instead.

Then open a pull request that adds the report as
`rebuilds/<tag>/<your-name>.json`. Sign the commit if you can
(`git commit -S`), and say in the pull request where else people can find
you, so they can tell the report is really yours.

**If your rebuild differs, please report that too.** Open an issue with
your `SHA256SUMS`, the report and the output of `docker version`. A
difference means either the build is not yet reproducible on your setup, or
the release was not built from this source. Both matter.

## What a report says and does not say

A matching report shows that the release files were built from the tagged
source, and nothing else was added. It does not show the source is free of
bugs or bad intent; that is what reading the code is for.

Reports by Astrolabe itself are labelled as such. They show the build gives
the same bytes outside GitHub Actions, but they are not independent.
