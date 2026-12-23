# Production Image Security Scanning

## CI gate

The `Scan final production image` job in
[`.github/workflows/ci.yml`](../.github/workflows/ci.yml) builds the final
multi-stage [`Dockerfile`](../Dockerfile) image, including the Distroless
`runtime` stage, before scanning it. It does not scan only the builder or
production-dependency stages.

Trivy scans the loaded image for operating-system and installed Node.js
dependency vulnerabilities. The scan includes both `HIGH` and `CRITICAL`
findings, including unfixed findings. The complete JSON report is always
retained. The repository's
[`security/trivy-exceptions.json`](../security/trivy-exceptions.json) file is
then checked by [`scripts/enforce-trivy-gate.mjs`](../scripts/enforce-trivy-gate.mjs):
every HIGH or CRITICAL finding must match an exact, active exception or the job
fails. Before evaluating findings, the gate requires a Trivy schema version,
image ID metadata, at least one scan result, and complete target/vulnerability
records; missing or malformed scan output fails closed. The existing
`npm audit --omit=dev --omit=optional` check in the Dockerfile continues to run
independently and is not replaced by Trivy.

Genuine clean Trivy image reports may omit the `Vulnerabilities` property when
a target has a package inventory and zero findings. The gate accepts that
shape as a clean result, but still rejects missing `Results`, empty scan
results, missing targets, and results without package inventory.

The workflow pins `aquasecurity/trivy-action` release `v0.36.0` to commit
`ed142fd0673e97e23eac54620cfb913e5ce36c25`. GitHub reports that release
commit as signed and verified, and the upstream release includes the
configuration used here (`image-ref`, JSON output, `HIGH,CRITICAL` severity,
`ignore-unfixed: false`, and `exit-code: 1`). The previous `v0.33.1` reference
is intentionally not used because the CI environment could not resolve it.

The action's composite dependencies are also pinned by the upstream action:

- `aquasecurity/setup-trivy@3fb12ec12f41e471780db15c232d5dd185dcb514`
  (`v0.2.6`) installs the scanner;
- `actions/cache@27d5ce7f107fe9357f9df03efb73ab90386fccae` (`v5.0.5`) caches
  the vulnerability database.

GitHub reports both dependency commits as signed and verified, and their
upstream checks completed successfully when reviewed on 2026-12-22. The
workflow does not pass credentials to either dependency. Dependabot updates
remain enabled in the upstream Trivy Action repository; any future update
must be reviewed and repinned to a full commit SHA.

The gate receives `staging` for pull requests targeting or pushes to
`staging`, and `main` for the corresponding production branch. Every active
exception must declare `environment: "staging"` and is rejected for `main`; a
staging exception therefore cannot authorize a production release.

The job records the Docker image ID from `docker image inspect` and retains it
with the JSON Trivy report and image inspection metadata. The image ID is the
immutable content identity of the exact locally loaded image that Trivy
scanned; the job does not retag or rebuild the image between build, runtime
assertions, and scan. Reports are retained for 30 days and contain scan
metadata only; no credentials or build arguments are passed to the image
build.

### Local validation on 2026-12-23

The local final-image build produced image ID
`sha256:8bacd20e32587d02514deff3d39752d076c2cb3ac603d255cfe966b08ae65fe4`.
The runtime assertions passed: the image ran as UID 65532 and did not contain
`effect`, `prisma`, `@prisma/config`, or `mysql2`. Trivy 0.69.0 scanned Debian
13.8 and the Node.js dependency manifest. The Node.js target was clean, but
the Debian base reported one **HIGH**, unfixed `CVE-2026-146838` in `libc6`
(`2.41-12+deb13u6`). With the exception list empty, the
`enforce-trivy-gate.mjs` security gate correctly returned exit code 1.

This is a release blocker, not an approved exception. The image must receive
an updated base image or a reviewed exception with an owner and expiry before
release. The JSON report used for this result was local validation output and
is not committed; CI will retain the corresponding report as an artifact.

Before scanning, CI starts the final image's Node runtime and verifies that:

- the process runs as UID `65532` (`nonroot`);
- `effect`, `prisma`, `@prisma/config`, and `mysql2` cannot be resolved;
- the check is performed against the final runtime image rather than an
  intermediate stage.

## Local reproduction

Use a disposable local image tag and do not put secrets in build arguments:

```bash
docker build --pull --iidfile image.iid -t dwmc-api:scan .
docker image inspect dwmc-api:scan --format '{{.Id}}'
docker run --rm dwmc-api:scan -e \
  'for (const name of ["effect", "prisma", "@prisma/config", "mysql2"]) {
     try { require.resolve(name); throw new Error(`${name} is present`) }
     catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error }
   }
   if (process.getuid() !== 65532) throw new Error("image is not non-root")'
```

Run Trivy against that exact local tag, and save a report:

```bash
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD:/work" -w /work \
  aquasec/trivy:0.69.0 image \
  --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed=false \
  --format json --output trivy-report.json --exit-code 1 dwmc-api:scan
```

The command must return nonzero when unapproved HIGH or CRITICAL findings are
present. A nonzero result is a security-gate failure, not a reason to suppress
the finding.

## Safe failure-path validation

Do not test the failure path against a deployed service or by weakening the
production image. Use a disposable, intentionally old public fixture image
instead:

```bash
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:0.69.0 image \
  --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed=false \
  --exit-code 1 alpine:3.10
test "$?" -ne 0
```

This validates Trivy's nonzero exit contract without changing repository
images, pushing an image, or contacting an application deployment. If the
fixture is ever reported clean because its vulnerability database or fixture
contents changed, replace it with another disposable, pinned old fixture and
record the observed result; never change the production gate to make the test
pass.

## Exceptions and remediation

The default policy has no implicit allowlist; the committed exception list
contains only the explicitly approved, temporary staging exception documented
below. A release exception must be reviewed before merge and recorded in the
pull request and the security tracking issue. Adding an entry requires
explicit approval from a repository maintainer through the normal protected
branch pull-request review process. The workflow validates the approval
metadata but cannot grant approval itself; an `approvedBy` value is
attestation metadata, not proof of an actual maintainer review. The record
must include:

1. CVE/GHSA identifier, affected package, severity, and Trivy report link;
2. why the finding is not exploitable or cannot yet be remediated;
3. compensating controls and the owner responsible for remediation;
4. approval timestamp and a specific expiry date no more than 30 days after
   approval; and
5. `environment: "staging"`; and
6. a follow-up issue for the upgrade, base-image refresh, or risk decision.

Exceptions are narrow to the named finding and image context. They must not
be implemented as a global Trivy ignore file, broad severity suppression, or
unbounded `continue-on-error`. An expired exception, malformed exception,
duplicate exception, or unmatched HIGH/CRITICAL finding fails the release
gate. The complete Trivy report still contains an excepted finding.
Issue [#1](https://github.com/bastiegag/dwmc-api/issues/1) remains the tracking
location for the transitive Effect advisory; issue
[#2](https://github.com/bastiegag/dwmc-api/issues/2) tracks broader deployment
hardening.

### Approved temporary CVE-2026-146838 staging exception

The current image has one exact finding: `CVE-2026-146838` in Debian package
`libc6` version `2.41-12+deb13u6`. The exception is active only for staging
after approval by `bastiegag` on 2026-12-22. It is not valid for `main` or any
production release.

Authoritative Debian and glibc advisories describe a buffer overflow when
`wcrtomb` or `wcsrtombs` process CP1255 input while sizing output with
`MB_CUR_MAX`. CP1255 is used only by the `yi_US` locale; CP1258 is not
supported by any locale. Debian marks the current Trixie security package
vulnerable and has no Trixie fix available yet. Upstream identifies a stable
glibc fix for the 2.41 line, but the Distroless Debian 13 image currently
contains the vulnerable package.

The DWMC runtime does not set `LANG` or `LC_ALL`, contains no locale data
directories, and defaults Node's ICU locale to `en-US`. Production source does
not call the affected native conversion functions; its locale-related input
is an application string field, and JavaScript string processing uses Node
and ICU rather than glibc's CP1255 converter. The reachable exposure is
therefore low for the current image, but not zero: native Node or a future
dependency could invoke glibc conversion behavior, and the base image remains
vulnerable.

If a maintainer approves an exception, use these exact values and an expiry
within 30 days of approval:

| Field               | Proposed value                                                                         |
| ------------------- | -------------------------------------------------------------------------------------- |
| CVE/package/version | `CVE-2026-146838` / `libc6` / `2.41-12+deb13u6`                                        |
| Environment         | `staging` only; never `main`                                                           |
| Advisory URL        | [Debian security tracker](https://security-tracker.debian.org/tracker/CVE-2026-146838) |
| Owner               | `bastiegag`                                                                            |
| Approved by         | `bastiegag`                                                                            |
| Review date         | 2026-12-22T22:35:25-05:00                                                              |
| Expiration          | 2027-01-21T22:35:24-05:00                                                              |
| Removal condition   | Remove the exact entry and rebuild/scan when a patched Distroless image is available   |

The upstream references are the
[glibc security advisory](https://sourceware.org/git/?p=glibc.git;a=blob_plain;f=advisories/GLIBC-SA-2026-0036)
and [Debian bug #1157142](https://bugs.debian.org/cgi-bin/bugreport.cgi?bug=1157142).
When the fixed Distroless image becomes available, remove the exception before
or as part of the image update; the full scan must then pass without relying
on the exception.

## Render verification gap

This repository currently has no Render service definition, deployment
workflow, registry push, or hosted staging URL. CI therefore scans the exact
image it builds locally on the GitHub runner, identified by its immutable
Docker image ID, but cannot prove that Render deploys that same image. A
Render configuration that builds from source may independently rebuild the
Dockerfile, and a registry-based deployment would require recording and
comparing the pushed manifest digest.

Before release, configure a reviewed deployment path that either deploys the
CI-produced immutable registry digest or records the Render-built image digest
and compares it with the approved scan artifact. Until that is available, the
scan is a CI artifact gate and not deployed-image verification.
