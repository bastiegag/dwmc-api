import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const gate = join(process.cwd(), 'scripts/enforce-trivy-gate.mjs')

const validReport = {
    SchemaVersion: 2,
    Metadata: { ImageID: 'sha256:test-image' },
    Results: [
        {
            Target: 'debian 13',
            Packages: [{ ID: 'libc6' }],
            Vulnerabilities: [
                {
                    VulnerabilityID: 'CVE-2026-146838',
                    PkgName: 'libc6',
                    InstalledVersion: '2.41-12+deb13u6',
                    Severity: 'HIGH',
                },
            ],
        },
    ],
}

const isoDaysFromNow = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()

const activeException = {
    id: 'CVE-2026-146838',
    package: 'libc6',
    installedVersion: '2.41-12+deb13u6',
    severity: 'HIGH',
    advisoryUrl: 'https://security-tracker.debian.org/tracker/CVE-2026-146838',
    owner: 'Backend maintainers',
    approvedBy: 'synthetic-maintainer',
    approvedAt: isoDaysFromNow(-10),
    reviewDate: isoDaysFromNow(-9),
    expiresAt: isoDaysFromNow(10),
    justification: 'Synthetic regression fixture',
    environment: 'staging',
}

async function runGate(
    report,
    exceptions,
    environment = 'staging',
    expectedImageId = 'sha256:test-image',
) {
    const directory = await mkdtemp(join(tmpdir(), 'dwmc-trivy-gate-'))
    const reportPath = join(directory, 'report.json')
    const exceptionsPath = join(directory, 'exceptions.json')
    await writeFile(reportPath, JSON.stringify(report))
    await writeFile(exceptionsPath, JSON.stringify(exceptions))

    try {
        return spawnSync(
            process.execPath,
            [gate, reportPath, exceptionsPath, environment, expectedImageId],
            { encoding: 'utf8' },
        )
    } finally {
        await rm(directory, { recursive: true, force: true })
    }
}

describe('enforce-trivy-gate', () => {
    it('accepts a genuine zero-vulnerability report with matching image identity', async () => {
        const result = await runGate(
            {
                ...validReport,
                Results: [{ Target: 'debian 13', Packages: [{ ID: 'libc6' }] }],
            },
            [],
        )
        assert.equal(result.status, 0)
    })

    it('rejects missing, empty, and incomplete scan results', async () => {
        for (const report of [
            {},
            { ...validReport, Results: [] },
            { ...validReport, Results: [{ Target: 'debian 13' }] },
            {
                ...validReport,
                Results: [{ ...validReport.Results[0], Vulnerabilities: [{}] }],
            },
        ]) {
            const result = await runGate(report, [])
            assert.notEqual(result.status, 0)
        }
    })

    it('rejects future approval dates and invalid date sequences', async () => {
        for (const changes of [
            { approvedAt: '2099-01-01T00:00:00Z' },
            { reviewDate: '2099-01-01T00:00:00Z' },
            { reviewDate: '2025-12-31T00:00:00Z' },
        ]) {
            const result = await runGate(validReport, [{ ...activeException, ...changes }])
            assert.notEqual(result.status, 0)
        }
    })

    it('requires exact CVE, package, version, and severity matching', async () => {
        const passing = await runGate(validReport, [activeException])
        assert.equal(passing.status, 0)

        const mismatched = await runGate(validReport, [
            { ...activeException, installedVersion: '2.41-12+deb13u5' },
        ])
        assert.notEqual(mismatched.status, 0)
    })

    it('rejects a report whose image identity differs from the built image', async () => {
        const result = await runGate(validReport, [], 'staging', 'sha256:other-image')
        assert.notEqual(result.status, 0)
    })

    it('allows exceptions only for staging and never for main', async () => {
        const staging = await runGate(validReport, [activeException], 'staging')
        assert.equal(staging.status, 0)

        const main = await runGate(validReport, [activeException], 'main')
        assert.notEqual(main.status, 0)
    })

    it('rejects expired exceptions', async () => {
        const result = await runGate(validReport, [
            { ...activeException, expiresAt: '2025-01-20T00:00:00Z' },
        ])
        assert.notEqual(result.status, 0)
    })
})
